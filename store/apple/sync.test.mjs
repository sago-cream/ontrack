import assert from 'node:assert/strict';
import test from 'node:test';

import { display, plan, readListing, run, upload } from './sync.mjs';

const shot = (id, state = 'COMPLETE') => ({
    id,
    attributes: { sourceFileChecksum: id, assetDeliveryState: { state } },
});
test('reuse, reorder and retire only unmatched images', () => {
    const next = plan(
        [shot('a'), shot('b'), shot('c')],
        [{ md5: 'c' }, { md5: 'd' }, { md5: 'a' }]
    );
    assert.deepEqual(
        next.ordered.map((s) => s.id),
        ['c', undefined, 'a']
    );
    assert.deepEqual(next.obsolete, ['b']);
    assert.equal(next.additions, 1);
});
test('protect a full set or a processing upload', () => {
    assert.throws(
        () =>
            plan(
                Array.from({ length: 10 }, (_, i) => shot(String(i))),
                [{ md5: 'x' }]
            ),
        /slots/
    );
    assert.throws(() => plan([shot('p', 'AWAITING_UPLOAD')], []), /pending/);
});
test('no alpha or truncated files', () => {
    const bytes = Buffer.alloc(26);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
    bytes[25] = 6;
    assert.throws(() => display(bytes), /RGB/);
    bytes[25] = 2;
    assert.throws(() => display(bytes), /Truncated/);
});
test('multipart upload sends only signed headers, in order, and waits for completion', async () => {
    const ops = [1, 0].map((offset) => ({
        url: 'https://example.org/upload',
        offset,
        length: 1,
        method: 'PUT',
        requestHeaders: [{ name: 'x-upload', value: '1' }],
    }));
    const sent = [],
        methods = [];
    const api = async (path, method = 'GET', body) => {
        methods.push(method);
        if (method === 'POST')
            return {
                data: { id: 'new', attributes: { uploadOperations: ops } },
            };
        if (method === 'PATCH')
            assert.deepEqual(body.data.attributes, {
                uploaded: true,
                sourceFileChecksum: 'digest',
            });
        return { data: shot('new') };
    };
    const send = async (url, options) => {
        assert.deepEqual(options.headers, { 'x-upload': '1' });
        sent.push(...options.body);
        return { ok: true };
    };
    const image = {
        bytes: Buffer.from([12, 34]),
        name: '01.png',
        md5: 'digest',
    };
    assert.equal(await upload(api, 'set', image, send), 'new');
    assert.deepEqual(sent, [12, 34]);
    assert.deepEqual(methods, ['POST', 'PATCH', 'GET']);
    methods.length = 0;
    await assert.rejects(
        upload(api, 'set', image, async () => ({ ok: false, status: 503 })),
        /503/
    );
    assert.deepEqual(methods, ['POST', 'DELETE']);
});
const config = {
    bundleId: 'test.app',
    locales: { 'en-US': { description: 'store/apple/README.md' } },
};
function fake(state, edits) {
    return async (url, method = 'GET', body) => {
        if (method !== 'GET') {
            edits.push([url, method, body]);
            return {};
        }
        if (url.startsWith('/v1/apps?'))
            return {
                data: [{ id: '1', attributes: { bundleId: 'test.app' } }],
            };
        if (url.includes('appStoreVersions?'))
            return {
                data: [
                    {
                        id: '2',
                        attributes: {
                            versionString: '1.0',
                            platform: 'IOS',
                            appVersionState: state,
                        },
                    },
                ],
            };
        if (url.endsWith('Localizations'))
            return { data: [{ id: '3', attributes: { locale: 'en-US' } }] };
        if (url.endsWith('ScreenshotSets')) return { data: [] };
        throw Error(url);
    };
}
test('check is read only and apply patches just description', async () => {
    const edits = [];
    const client = fake('PREPARE_FOR_SUBMISSION', edits);
    await run(config, 'check', '1.0', client);
    assert.equal(edits.length, 0);
    await run(config, 'apply', '1.0', client);
    assert.equal(edits.length, 1);
    assert.equal(edits[0][0], '/v1/appStoreVersionLocalizations/3');
    assert.deepEqual(Object.keys(edits[0][2].data.attributes), ['description']);
});
test('reject other apps, versions and published builds before writes', async () => {
    const edits = [];
    const client = fake('READY_FOR_DISTRIBUTION', edits);
    for (const [c, v] of [
        [{ ...config, bundleId: 'wrong' }, '1.0'],
        [config, '1.0'],
        [config, '1.1'],
    ])
        await assert.rejects(run(c, 'apply', v, client));
    assert.deepEqual(edits, []);
});
test('read-only product check follows territory pagination and stops before draft creation', async () => {
    const calls = [];
    const inspect = async (url, method = 'GET') => {
        assert.equal(method, 'GET');
        calls.push(url);
        if (url.endsWith('inAppPurchasesV2'))
            return {
                data: [
                    {
                        id: 'iap',
                        attributes: { productId: 'pack', state: 'APPROVED' },
                    },
                ],
            };
        if (url.endsWith('inAppPurchaseAvailability'))
            return {
                data: {
                    id: 'regions',
                    attributes: { availableInNewTerritories: true },
                },
            };
        if (url.endsWith('availableTerritories'))
            return { data: [], links: { next: '/v1/next' } };
        if (url === '/v1/next') return { data: [{ id: 'TWN' }] };
        if (url.includes('appStoreVersions?')) return { data: [] };
        return fake('PREPARE_FOR_SUBMISSION', [])(url);
    };
    await run({ ...config, product: 'pack' }, 'check', '1.0', inspect);
    assert(calls.includes('/v1/next'));
});
test('only apply creates opted-in localizations on editable drafts and retries reuse them', async () => {
    const edits = [];
    const fallback = fake('PREPARE_FOR_SUBMISSION', edits);
    const listing = JSON.parse(
        (await import('node:fs')).readFileSync('store/apple/listing.json')
    );
    const input = listing.locales['en-US'];
    const opts = {
        ...config,
        locales: { 'en-US': { ...input, screenshots: [] } },
    };
    const info = [],
        versions = [];
    let state = 'READY_FOR_DISTRIBUTION';
    const call = async (url, method = 'GET', body) => {
        if (url.endsWith('/appInfos'))
            return {
                data: [{ id: 'info', attributes: { state } }],
            };
        if (url.endsWith('Localizations')) {
            const rows = url.endsWith('/appInfoLocalizations')
                ? info
                : versions;
            if (method === 'GET') return { data: rows };
            assert.equal(method, 'POST');
            edits.push(body.data);
            rows.push({ ...body.data, id: 'new' });
            return { data: rows[0] };
        }
        return fallback(url, method, body);
    };
    await assert.rejects(run(opts, 'apply', '1.0', call), /editable app info/);
    state = 'PREPARE_FOR_SUBMISSION';
    await run(opts, 'check', '1.0', call);
    assert.deepEqual(edits, []);
    await run(opts, 'apply', '1.0', call);
    await run(opts, 'apply', '1.0', call);
    assert.equal(edits.length, 2);
    assert.equal(edits[0].relationships.appInfo.data.id, 'info');
    assert.equal(edits[1].relationships.appStoreVersion.data.id, '2');
    assert.equal(
        edits[1].attributes.supportUrl,
        input.createIfMissing.supportUrl
    );
    assert.equal(edits[1].attributes.locale, 'en-US');
});
test('complete a partial Apple-created version locale without replacing populated fields', async () => {
    const edits = [];
    const fallback = fake('PREPARE_FOR_SUBMISSION', edits);
    const createIfMissing = {
        name: 'OnTrack',
        privacyPolicyUrl: 'https://example.org/privacy',
        supportUrl: 'https://example.org/support',
        keywords: 'train,station',
    };
    const opts = {
        ...config,
        locales: { 'en-US': { ...config.locales['en-US'], createIfMissing } },
    };
    const attrs = { locale: 'en-US', keywords: null, supportUrl: '  ' };
    const call = async (url, method = 'GET', body) => {
        if (url.endsWith('/appInfos'))
            return {
                data: [
                    {
                        id: 'info',
                        attributes: { state: 'PREPARE_FOR_SUBMISSION' },
                    },
                ],
            };
        if (url.endsWith('Localizations'))
            return { data: [{ id: '3', attributes: attrs }] };
        if (method === 'PATCH') Object.assign(attrs, body.data.attributes);
        return fallback(url, method, body);
    };
    await run(opts, 'check', '1.0', call);
    assert.equal(edits.length, 0);
    await run(opts, 'apply', '1.0', call);
    assert.equal(attrs.keywords, createIfMissing.keywords);
    assert.equal(attrs.supportUrl, createIfMissing.supportUrl);
    attrs.keywords = 'custom';
    attrs.supportUrl = 'https://example.org/custom';
    await run(opts, 'apply', '1.0', call);
    assert.equal(edits.length, 1);
});

test('smaller iPhone artwork only refreshes populated overrides', async () => {
    const edits = [];
    const fallback = fake('PREPARE_FOR_SUBMISSION', edits);
    const opts = {
        ...config,
        locales: {
            'en-US': {
                existingScreenshotSets: [1170, 1206, 1284].map(
                    (width) =>
                        'assets/screenshots/0.6.0/store/en-US/iPhone-' + width
                ),
            },
        },
    };
    const types = ['APP_IPHONE_58', 'APP_IPHONE_61', 'APP_IPHONE_65'];
    const listing = readListing(opts)[0];
    assert.deepEqual([...listing.overrides], types);
    const original = listing.sets.get(types[0]).map((image) => shot(image.md5));
    let photos = [...original].reverse();
    const call = async (url, method = 'GET', body) => {
        if (url.endsWith('/appScreenshotSets'))
            return {
                data: types
                    .slice(0, 2)
                    .map((type) => ({
                        id: type,
                        attributes: { screenshotDisplayType: type },
                    })),
            };
        if (url.endsWith('/appScreenshots')) {
            if (url.includes('APP_IPHONE_61')) {
                assert.equal(method, 'GET');
                return { data: [] };
            }
            assert(url.includes('APP_IPHONE_58'));
            if (method === 'PATCH') {
                edits.push(url);
                photos = body.data.map((row) => shot(row.id));
            }
            return { data: photos };
        }
        return fallback(url, method, body);
    };
    await run(opts, 'check', '1.0', call);
    assert.deepEqual(edits, []);
    await run(opts, 'apply', '1.0', call);
    assert.deepEqual(photos, original);
    assert.deepEqual(edits, [
        '/v1/appScreenshotSets/APP_IPHONE_58/relationships/appScreenshots',
    ]);
});
