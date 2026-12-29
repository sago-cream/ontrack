import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const host = 'https://api.appstoreconnect.apple.com';
const hash = (bytes) => createHash('md5').update(bytes).digest('hex');
const ref = (type, id) => ({ data: { type, id } });
const requestBody = (type, attributes, relationships, id) => ({
    data: { type, id, attributes, relationships },
});
function auth() {
    const {
        ASC_KEY_ID: kid,
        ASC_ISSUER_ID: iss,
        ASC_PRIVATE_KEY: key,
    } = process.env;
    assert(
        kid && iss && key,
        'Missing ASC_KEY_ID, ASC_ISSUER_ID or ASC_PRIVATE_KEY'
    );
    const encode = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const iat = Math.floor(Date.now() / 1000);
    const body =
        encode({ alg: 'ES256', typ: 'JWT', kid }) +
        '.' +
        encode({ iss, iat, exp: iat + 600, aud: 'appstoreconnect-v1' });
    return (
        body +
        '.' +
        sign('sha256', Buffer.from(body), {
            key: key.replaceAll('\\n', '\n'),
            dsaEncoding: 'ieee-p1363',
        }).toString('base64url')
    );
}
async function api(path, method = 'GET', body) {
    const url = new URL(path, host);
    assert(url.origin === host && /^\/v[12]\//.test(url.pathname));
    const res = await fetch(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(45000),
        headers: {
            'Authorization': 'Bearer ' + auth(),
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });
    if (!res.ok) {
        const details = await res.json().catch(() => ({}));
        throw Error(
            [
                method,
                url.pathname,
                res.status,
                details.errors?.[0]?.code,
                details.errors?.[0]?.detail,
            ].join(' ')
        );
    }
    return res.status === 204 ? {} : res.json();
}
async function list(path, call) {
    const all = [];
    while (path) {
        const page = await call(path);
        all.push(...page.data);
        path = page.links?.next;
    }
    return all;
}
export function display(bytes) {
    assert(
        bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
            bytes[25] === 2,
        'Expected RGB PNG without alpha'
    );
    for (let pos = 8; ; ) {
        assert(pos + 12 <= bytes.length, 'Truncated PNG');
        const chunk = bytes.toString('ascii', pos + 4, pos + 8);
        assert(chunk !== 'tRNS', 'Transparent PNG');
        pos += 12 + bytes.readUInt32BE(pos);
        if (chunk === 'IEND') {
            assert.equal(pos, bytes.length);
            break;
        }
    }
    const dimensions = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
        .sort((a, b) => a - b)
        .join('x');
    const type = {
        '1320x2868': 'APP_IPHONE_67',
        '1290x2796': 'APP_IPHONE_67',
        '1170x2532': 'APP_IPHONE_58',
        '1206x2622': 'APP_IPHONE_61',
        '1284x2778': 'APP_IPHONE_65',
        '1242x2688': 'APP_IPHONE_65',
        '2064x2752': 'APP_IPAD_PRO_3GEN_129',
        '2048x2732': 'APP_IPAD_PRO_3GEN_129',
    }[dimensions];
    assert(type, 'Unsupported screenshot size ' + dimensions);
    return type;
}
function safe(path) {
    const p = realpathSync(path);
    assert(
        p.startsWith(process.cwd() + sep) && !p.includes(sep + '.git' + sep),
        'Use repository files only'
    );
    return p;
}
export function readListing(config) {
    return Object.entries(config.locales).map(([locale, input]) => {
        assert(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(locale));
        const description = input.description
            ? readFileSync(safe(input.description), 'utf8').trim()
            : undefined;
        if (input.description)
            assert(
                description.length && description.length <= 4000,
                'Invalid description'
            );
        const sets = new Map();
        const overrides = new Set();
        const optional = input.existingScreenshotSets ?? [];
        for (const dir of [...(input.screenshots ?? []), ...optional]) {
            const files = readdirSync(safe(dir))
                .filter((n) => n.endsWith('.png'))
                .sort();
            assert(
                files.length > 0 && files.length <= 10,
                'Expected 1–10 screenshots in ' + dir
            );
            const images = files.map((name) => {
                const bytes = readFileSync(safe(dir + '/' + name));
                return { bytes, name, md5: hash(bytes), type: display(bytes) };
            });
            const type = images[0].type;
            assert(
                !sets.has(type) &&
                    images.every((f) => f.type === type) &&
                    new Set(images.map((f) => f.md5)).size === images.length,
                'Duplicate display, mixed sizes or duplicate images'
            );
            sets.set(type, images);
            if (optional.includes(dir)) overrides.add(type);
        }
        assert(description || sets.size, 'Empty localization');
        console.log(
            locale,
            description ? 'description' : '',
            ...[...sets].map(([k, v]) => k + ' × ' + v.length)
        );
        const create = input.createIfMissing;
        if (create) {
            assert(
                description && create.name?.trim() && create.name.length <= 30
            );
            assert(
                create.keywords?.trim() &&
                    Buffer.byteLength(create.keywords) <= 100
            );
            for (const url of [create.privacyPolicyUrl, create.supportUrl])
                assert.equal(new URL(url).protocol, 'https:');
        }
        return { locale, description, sets, create, overrides };
    });
}
export async function upload(call, setId, image, send = fetch) {
    const { data: slot } = await call(
        '/v1/appScreenshots',
        'POST',
        requestBody(
            'appScreenshots',
            { fileName: image.name, fileSize: image.bytes.length },
            { appScreenshotSet: ref('appScreenshotSets', setId) }
        )
    );
    const path = '/v1/appScreenshots/' + slot.id;
    try {
        let position = 0;
        for (const op of [...slot.attributes.uploadOperations].sort(
            (a, b) => a.offset - b.offset
        )) {
            assert(
                op.method === 'PUT' &&
                    new URL(op.url).protocol === 'https:' &&
                    op.offset === position &&
                    op.length > 0
            );
            position += op.length;
            assert(position <= image.bytes.length);
            const result = await send(op.url, {
                method: 'PUT',
                redirect: 'error',
                headers: Object.fromEntries(
                    op.requestHeaders.map((h) => [h.name, h.value])
                ),
                body: image.bytes.subarray(op.offset, position),
                signal: AbortSignal.timeout(90000),
            });
            assert(result.ok, 'Apple asset upload failed ' + result.status);
        }
        assert.equal(position, image.bytes.length);
        await call(
            path,
            'PATCH',
            requestBody(
                'appScreenshots',
                { uploaded: true, sourceFileChecksum: image.md5 },
                undefined,
                slot.id
            )
        );
    } catch (error) {
        await call(path, 'DELETE').catch(() => {});
        throw error;
    }
    for (let i = 0; i < 50; i++) {
        const { data } = await call(path);
        const state = data.attributes.assetDeliveryState?.state;
        if (state === 'COMPLETE') return slot.id;
        if (state === 'FAILED') {
            await call(path, 'DELETE');
            throw Error('Apple rejected ' + image.name);
        }
        await wait(3000);
    }
    throw Error(
        'Apple is still processing ' + image.name + '. Check before retrying.'
    );
}
export function plan(existing, images) {
    assert(
        existing.every(
            (s) => s.attributes.assetDeliveryState?.state === 'COMPLETE'
        ),
        'Resolve pending or failed Apple assets first'
    );
    const remaining = new Map(
        existing.map((s) => [
            s.id,
            s.attributes.sourceFileChecksum?.toLowerCase(),
        ])
    );
    const ordered = images.map((image) => {
        const id = [...remaining].find(
            ([, checksum]) => checksum === image.md5
        )?.[0];
        if (id) remaining.delete(id);
        return { image, id };
    });
    const additions = ordered.filter((x) => !x.id).length;
    assert(
        existing.length + additions <= 10,
        'Not enough free screenshot slots to stage replacements safely. Existing screenshots preserved.'
    );
    return { ordered, obsolete: [...remaining.keys()], additions };
}
async function audit(call, appId, product) {
    const purchases = await list(
        '/v1/apps/' + appId + '/inAppPurchasesV2',
        call
    );
    const item = purchases.find((p) => p.attributes.productId === product);
    assert(item, 'Product not found');
    console.log(
        product,
        item.attributes.state,
        item.attributes.inAppPurchaseType
    );
    const { data } = await call(
        '/v2/inAppPurchases/' + item.id + '/inAppPurchaseAvailability'
    );
    const regions = await list(
        '/v1/inAppPurchaseAvailabilities/' + data.id + '/availableTerritories',
        call
    );
    console.log(
        'Available territories',
        regions.length,
        'Taiwan',
        regions.some((t) => t.id === 'TWN'),
        'new territories',
        data.attributes.availableInNewTerritories
    );
}
async function ensureAppLocale(call, appId, locale, create, apply) {
    const infos = await list('/v1/apps/' + appId + '/appInfos', call);
    const editable = infos.filter(
        ({ attributes }) =>
            (attributes.state ?? attributes.appStoreState) ===
            'PREPARE_FOR_SUBMISSION'
    );
    assert.equal(editable.length, 1, 'Expected one editable app info draft');
    const info = editable[0];
    const path = '/v1/appInfos/' + info.id + '/appInfoLocalizations';
    const existing = await list(path, call);
    if (existing.some((l) => l.attributes.locale === locale)) return;
    console.log('Missing app info localization', locale);
    if (apply)
        await call(
            '/v1/appInfoLocalizations',
            'POST',
            requestBody(
                'appInfoLocalizations',
                {
                    locale,
                    name: create.name,
                    privacyPolicyUrl: create.privacyPolicyUrl,
                },
                { appInfo: ref('appInfos', info.id) }
            )
        );
}

export async function run(config, mode, version, call = api) {
    assert(['validate', 'check', 'apply'].includes(mode));
    const locales = readListing(config);
    if (mode === 'validate') return;
    assert(
        /^\d+\.\d+(\.\d+)?$/.test(version),
        'Specify the exact iOS marketing version'
    );
    const apps = await list(
        '/v1/apps?filter[bundleId]=' + encodeURIComponent(config.bundleId),
        call
    );
    assert(
        apps.length === 1 && apps[0].attributes.bundleId === config.bundleId,
        'Unexpected Apple app'
    );
    const appId = apps[0].id;
    if (config.appId) assert.equal(appId, config.appId);
    if (config.product) await audit(call, appId, config.product);
    const apply = mode === 'apply';
    assert(locales.length, 'Add reviewed listing content before syncing');
    const releases = await list(
        '/v1/apps/' +
            appId +
            '/appStoreVersions?filter[platform]=IOS&filter[versionString]=' +
            version,
        call
    );
    assert(releases.length <= 1);
    let draft = releases[0];
    if (!draft) {
        console.log('No draft yet for', version);
        if (!apply) return;
        draft = (
            await call(
                '/v1/appStoreVersions',
                'POST',
                requestBody(
                    'appStoreVersions',
                    {
                        platform: 'IOS',
                        versionString: version,
                        releaseType: 'AFTER_APPROVAL',
                    },
                    { app: ref('apps', appId) }
                )
            )
        ).data;
    }
    assert(
        draft.attributes.versionString === version &&
            draft.attributes.platform === 'IOS' &&
            (draft.attributes.appVersionState ??
                draft.attributes.appStoreState) === 'PREPARE_FOR_SUBMISSION',
        'Only an editable matching draft is supported'
    );
    for (const { locale, create } of locales) {
        if (create) await ensureAppLocale(call, appId, locale, create, apply);
    }
    const translations = await list(
        '/v1/appStoreVersions/' + draft.id + '/appStoreVersionLocalizations',
        call
    );
    const tasks = [];
    for (const { locale, description, sets, create, overrides } of locales) {
        let entry = translations.find((l) => l.attributes.locale === locale);
        if (!entry && create) {
            console.log('Missing version localization', locale);
            if (!apply) continue;
            entry = (
                await call(
                    '/v1/appStoreVersionLocalizations',
                    'POST',
                    requestBody(
                        'appStoreVersionLocalizations',
                        {
                            locale,
                            description,
                            supportUrl: create.supportUrl,
                            keywords: create.keywords,
                        },
                        { appStoreVersion: ref('appStoreVersions', draft.id) }
                    )
                )
            ).data;
            assert.equal(entry.attributes.locale, locale);
        }
        if (!entry) {
            console.log('Skipped missing Apple localization', locale);
            continue;
        }
        const base = '/v1/appStoreVersionLocalizations/' + entry.id;
        const remote = await list(base + '/appScreenshotSets', call);
        const changes = [];
        for (const [type, images] of sets) {
            const set = remote.find(
                (s) => s.attributes.screenshotDisplayType === type
            );
            const existing = set
                ? await list(
                      '/v1/appScreenshotSets/' + set.id + '/appScreenshots',
                      call
                  )
                : [];
            if (overrides.has(type) && !existing.length) {
                console.log(locale, type, 'use Apple scaling');
                continue;
            }
            const change = plan(existing, images);
            console.log(
                locale,
                type,
                'upload',
                change.additions,
                'remove after processing',
                change.obsolete.length
            );
            changes.push({ type, set, existing, ...change });
        }
        const patch = {};
        if (description && description !== entry.attributes.description)
            patch.description = description;
        console.log(locale, 'description changed', Boolean(patch.description));
        // Apple can create an empty version localization when app info is added.
        if (create) {
            for (const key of ['supportUrl', 'keywords']) {
                if (entry.attributes[key]?.trim()) continue;
                console.log(locale, 'missing', key);
                patch[key] = create[key];
            }
        }
        tasks.push({ base, entry, patch, changes });
    }
    if (!apply) return;
    assert(tasks.length, 'No matching localizations');
    for (const { entry, changes } of tasks) {
        for (const change of changes) {
            const { type, ordered } = change;
            const set =
                change.set ??
                (
                    await call(
                        '/v1/appScreenshotSets',
                        'POST',
                        requestBody(
                            'appScreenshotSets',
                            { screenshotDisplayType: type },
                            {
                                appStoreVersionLocalization: ref(
                                    'appStoreVersionLocalizations',
                                    entry.id
                                ),
                            }
                        )
                    )
                ).data;
            change.path = '/v1/appScreenshotSets/' + set.id;
            for (const slot of ordered)
                slot.id ??= await upload(call, set.id, slot.image);
        }
    }
    for (const { entry, base, changes, patch } of tasks) {
        for (const {
            path,
            ordered,
            existing,
            obsolete,
            additions,
        } of changes) {
            const ids = ordered.map((o) => o.id);
            if (
                !additions &&
                !obsolete.length &&
                existing.every((s, i) => s.id === ids[i])
            )
                continue;
            const ready = await list(path + '/appScreenshots', call);
            assert(
                ready.length === ids.length + obsolete.length &&
                    ready.every(
                        (s) =>
                            s.attributes.assetDeliveryState?.state ===
                                'COMPLETE' &&
                            [...ids, ...obsolete].includes(s.id)
                    ),
                'Draft changed during upload'
            );
            for (const id of obsolete)
                await call('/v1/appScreenshots/' + id, 'DELETE');
            await call(path + '/relationships/appScreenshots', 'PATCH', {
                data: ids.map((id) => ref('appScreenshots', id).data),
            });
            assert.deepEqual(
                (await list(path + '/appScreenshots', call)).map((s) => s.id),
                ids
            );
        }
        if (Object.keys(patch).length)
            await call(
                base,
                'PATCH',
                requestBody(
                    'appStoreVersionLocalizations',
                    patch,
                    undefined,
                    entry.id
                )
            );
    }
}
if (import.meta.main) {
    const config = JSON.parse(readFileSync('store/apple/listing.json', 'utf8'));
    const mode = process.argv[2] || 'validate';
    const version = process.env.VERSION;
    if (mode === 'apply')
        assert(
            process.env.CONFIRM === config.bundleId + '@' + version,
            'Confirm bundle@version'
        );
    await run(config, mode, version);
}
