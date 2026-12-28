import { generateKeyPairSync, verify as verifySignature } from 'node:crypto';
import {
    mkdirSync,
    mkdtempSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

import {
    config,
    nextNumber,
    publicationNotes,
    readNotes,
    seal,
    verify,
} from './core';
import { releaseNotes } from './prepare';
import { boardable, smoke } from './smoke';
import {
    androidBuildNumber,
    Apple,
    iosBuildNumber,
    jwt,
    Play,
    promotePlay,
    submitApple,
    testflight,
    uploadPlay,
    type Resource,
} from './stores';
import { bindingsPreserved, deploymentTransaction } from './worker';

const sha = 'a'.repeat(40);
const temporary: string[] = [];
afterEach(() => {
    for (const directory of temporary.splice(0))
        rmSync(directory, { recursive: true, force: true });
});
function fixture() {
    const directory = mkdtempSync(join(tmpdir(), 'ontrack-release-test-'));
    temporary.push(directory);
    mkdirSync(join(directory, 'notes'));
    writeFileSync(
        join(directory, 'candidate.json'),
        JSON.stringify({
            schemaVersion: 1,
            version: '0.5.3',
            previousVersion: '0.5.2',
            previousSha: sha,
            changesThroughSha: sha,
            platforms: ['worker'],
        })
    );
    for (const locale of config.locales)
        writeFileSync(
            join(directory, 'notes', `${locale}.txt`),
            'Reviewed release note.'
        );
    writeFileSync(join(directory, 'worker.js'), 'export default {}');
    return directory;
}
function response(data: unknown, status = 200) {
    return Response.json(data, { status });
}
function fake(
    fn: (
        url: URL,
        method: string,
        body: Record<string, unknown> | undefined
    ) => Response | Promise<Response>
): typeof fetch {
    return ((input: string | URL | Request, init?: RequestInit) =>
        Promise.resolve(
            fn(
                new URL(String(input)),
                init?.method || 'GET',
                typeof init?.body === 'string'
                    ? JSON.parse(init.body)
                    : undefined
            )
        )) as typeof fetch;
}
describe('release provenance', () => {
    test('checksums, extra files, source SHA and symlinks cannot silently change', () => {
        const directory = fixture();
        seal(directory, 'worker', sha, '0');
        expect(verify(directory, 'worker', sha).version).toBe('0.5.3');
        expect(() => verify(directory, 'worker', 'b'.repeat(40))).toThrow(
            'provenance'
        );
        writeFileSync(join(directory, 'worker.js'), 'tampered');
        expect(() => verify(directory, 'worker', sha)).toThrow('checksums');
        writeFileSync(join(directory, 'worker.js'), 'export default {}');
        writeFileSync(join(directory, 'extra'), 'extra');
        expect(() => verify(directory, 'worker', sha)).toThrow('checksums');
        rmSync(join(directory, 'extra'));
        symlinkSync('worker.js', join(directory, 'link'));
        expect(() => verify(directory, 'worker', sha)).toThrow('symlinks');
    });
    test('notes must be localized, reviewed and fit both stores', () => {
        const directory = fixture();
        writeFileSync(join(directory, 'notes/zh-TW.txt'), 'TODO: translate');
        expect(() => readNotes(join(directory, 'notes'))).toThrow('Review');
        writeFileSync(join(directory, 'notes/zh-TW.txt'), 'a'.repeat(501));
        expect(() => readNotes(join(directory, 'notes'))).toThrow('Review');
    });
    test('final publication notes can change without modifying sealed binaries or their inventories', () => {
        const artifact = fixture();
        const metadata = fixture();
        seal(artifact, 'worker', sha, '0');
        writeFileSync(join(metadata, 'notes/zh-TW.txt'), '- 新增停駛資訊顯示');
        expect(publicationNotes(artifact, metadata)['zh-TW']).toBe(
            '- 新增停駛資訊顯示'
        );
        expect(readNotes(join(artifact, 'notes'))['zh-TW']).toBe(
            'Reviewed release note.'
        );
        expect(verify(artifact, 'worker', sha).sourceSha).toBe(sha);
        writeFileSync(join(metadata, 'notes/zh-TW.txt'), 'TODO: review');
        expect(() => publicationNotes(artifact, metadata)).toThrow('Review');
    });
    test('publication cannot use notes from a different release candidate', () => {
        const artifact = fixture();
        const metadata = fixture();
        writeFileSync(
            join(metadata, 'candidate.json'),
            JSON.stringify({ version: '0.5.4' })
        );
        expect(() => publicationNotes(artifact, metadata)).toThrow(
            'different release candidate'
        );
    });
    test('translated fragments are used; unknown translations block delivery', () => {
        const commits = [
            'feat(trains): show cancellations (#58)',
            'fix(ci): configure SDK (#60)',
            'chore: rename a command (#57)',
        ];
        expect(
            releaseNotes(commits, 'zh-TW', {
                '58': { 'zh-TW': '顯示停駛資訊' },
            })
        ).toBe('- 顯示停駛資訊');
        expect(releaseNotes(commits, 'zh-TW', {})).toContain('TODO:');
    });
});
describe('store authentication and allocation', () => {
    test.each(['ES256', 'RS256'] as const)(
        '%s JWT signatures are accepted by the corresponding public key',
        (algorithm) => {
            const keys =
                algorithm === 'ES256'
                    ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
                    : generateKeyPairSync('rsa', { modulusLength: 2048 });
            const token = jwt(
                { exp: 100 },
                keys.privateKey
                    .export({ type: 'pkcs8', format: 'pem' })
                    .toString(),
                algorithm,
                'TEST'
            );
            const [header, payload, signature] = token.split('.');
            expect(
                verifySignature(
                    'sha256',
                    Buffer.from(`${header}.${payload}`),
                    { key: keys.publicKey, dsaEncoding: 'ieee-p1363' },
                    Buffer.from(signature, 'base64url')
                )
            ).toBe(true);
        }
    );
    test('allocation cannot reuse uploaded numbers, truncate pagination or ignore Play tracks', async () => {
        const api = new Apple(
            () => 'fixture',
            fake((url) =>
                response({
                    data: [
                        {
                            type: 'builds',
                            id: 'x',
                            attributes: {
                                version: url.searchParams.has('page')
                                    ? '143'
                                    : '7',
                            },
                        },
                    ],
                    links: url.searchParams.has('page')
                        ? {}
                        : { next: '/v1/builds?page=2' },
                })
            )
        );
        // A failed upload leaves the store unchanged. Both the next candidate
        // and a rebuilt archive must still receive different numbers.
        await expect(iosBuildNumber(api, '1', '1')).rejects.toThrow(
            'new candidate'
        );
        expect(await iosBuildNumber(api, '2', '1')).toBe('201');
        expect(await iosBuildNumber(api, '3', '1')).toBe('301');
        expect(await iosBuildNumber(api, '2', '2')).toBe('202');
        await expect(iosBuildNumber(api, '1', '100')).rejects.toThrow(
            'attempt'
        );
        const calls: string[] = [];
        const google = new Play(
            'fixture',
            fake((url, method) => {
                calls.push(`${method} ${url.pathname}`);
                if (method === 'POST') return response({ id: 'edit' });
                if (url.pathname.endsWith('/bundles'))
                    return response({ bundles: [{ versionCode: 21 }] });
                if (url.pathname.endsWith('/tracks'))
                    return response({
                        tracks: [{ releases: [{ versionCodes: ['30'] }] }],
                    });
                return response({});
            })
        );
        expect(await androidBuildNumber(google)).toBe('31');
        expect(calls.at(-1)).toContain('DELETE');
        expect(() => nextNumber(['1.2'], 5)).toThrow('noninteger');
        expect(() => nextNumber(['2100000000'], 1)).toThrow('limit');
    });
    test('pagination cannot send an Apple token to another host', async () => {
        const api = new Apple(
            () => 'fixture',
            fake(() =>
                response({
                    data: [],
                    links: { next: 'https://example.com/v1/builds' },
                })
            )
        );
        await expect(api.list('/v1/builds')).rejects.toThrow(
            'Unexpected Apple API URL'
        );
    });
});
describe('store delivery uses the tested build', () => {
    test.each([{ locales: ['zh-Hant'] }, { locales: ['en-US', 'zh-Hant'] }])(
        'App Review uses the exact build and notes for existing listing locales %j',
        async ({ locales }) => {
            const writes: {
                path: string;
                body: Record<string, unknown> | undefined;
            }[] = [];
            const api = new Apple(
                () => 'fixture',
                fake((url, method, body) => {
                    if (method !== 'GET')
                        writes.push({ path: url.pathname, body });
                    if (url.pathname.endsWith('/relationships/build'))
                        return response({ data: null });
                    if (url.pathname.endsWith('/appStoreVersions'))
                        return response({
                            data: [
                                {
                                    id: 'release',
                                    type: 'appStoreVersions',
                                    attributes: {
                                        appStoreState: 'PREPARE_FOR_SUBMISSION',
                                    },
                                },
                            ],
                        });
                    if (url.pathname.endsWith('/appStoreVersionLocalizations'))
                        return response({
                            data: locales.map((locale) => ({
                                id: locale,
                                type: 'appStoreVersionLocalizations',
                                attributes: { locale },
                            })),
                        });
                    if (
                        url.pathname === '/v1/reviewSubmissions' &&
                        method === 'POST'
                    )
                        return response({
                            data: {
                                id: 'review',
                                type: 'reviewSubmissions',
                                attributes: {},
                            },
                        });
                    return response({ data: [] });
                })
            );
            const build = {
                id: 'tested-build',
                type: 'builds',
                attributes: {},
            } as Resource;
            await submitApple(api, build, '0.5.3', {
                'en-US': 'New behavior',
                'zh-TW': '新功能',
            });
            expect(
                writes.find((w) => w.path.endsWith('/relationships/build'))
                    ?.body
            ).toEqual({ data: { type: 'builds', id: 'tested-build' } });
            expect(writes.at(-1)?.body).toEqual({
                data: {
                    type: 'reviewSubmissions',
                    id: 'review',
                    attributes: { submitted: true },
                },
            });
            expect(JSON.stringify(writes)).toContain('新功能');
            expect(
                writes.filter((w) =>
                    w.path.includes('/appStoreVersionLocalizations/')
                )
            ).toHaveLength(locales.length);
            expect(JSON.stringify(writes)).not.toContain('zh-TW');
        }
    );
    test('App Review stops before writes when an existing listing has no reviewed translation', async () => {
        const writes: string[] = [];
        const api = new Apple(
            () => 'fixture',
            fake((url, method) => {
                if (method !== 'GET') writes.push(url.pathname);
                if (url.pathname.endsWith('/appStoreVersions'))
                    return response({
                        data: [
                            {
                                id: 'release',
                                type: 'appStoreVersions',
                                attributes: {
                                    appStoreState: 'PREPARE_FOR_SUBMISSION',
                                },
                            },
                        ],
                    });
                if (url.pathname.endsWith('/relationships/build'))
                    return response({ data: null });
                if (url.pathname.endsWith('/appStoreVersionLocalizations'))
                    return response({
                        data: [
                            {
                                id: 'french',
                                type: 'appStoreVersionLocalizations',
                                attributes: { locale: 'fr-FR' },
                            },
                        ],
                    });
                return response({ data: [] });
            })
        );
        await expect(
            submitApple(
                api,
                { id: 'tested', type: 'builds', attributes: {} },
                '0.5.3',
                { 'en-US': 'Reviewed', 'zh-TW': '已審閱' }
            )
        ).rejects.toThrow('fr-FR');
        expect(writes).toEqual([]);
    });
    test('TestFlight receives Apple locale codes and the exact tested build', async () => {
        const writes: {
            path: string;
            body: Record<string, unknown> | undefined;
        }[] = [];
        const api = new Apple(
            () => 'fixture',
            fake((url, method, body) => {
                if (method !== 'GET') writes.push({ path: url.pathname, body });
                if (url.pathname === '/v1/betaGroups/internal')
                    return response({
                        data: {
                            id: 'internal',
                            type: 'betaGroups',
                            attributes: { isInternalGroup: true },
                        },
                    });
                return response({ data: [] });
            })
        );
        await testflight(
            api,
            { id: 'tested', type: 'builds', attributes: {} },
            { 'en-US': 'Reviewed', 'zh-TW': '已審閱' },
            'internal'
        );
        const notes = writes.filter(
            (w) => w.path === '/v1/betaBuildLocalizations'
        );
        expect(notes).toHaveLength(2);
        expect(JSON.stringify(notes)).toContain('zh-Hant');
        expect(JSON.stringify(notes)).not.toContain('zh-TW');
        expect(writes.at(-1)?.body).toEqual({
            data: [{ type: 'builds', id: 'tested' }],
        });
    });
    test.each([true, false])(
        'TestFlight assignment failure succeeds only when the exact build became assigned (%s)',
        async (assigned) => {
            let reads = 0;
            let writes = 0;
            const api = new Apple(
                () => 'fixture',
                fake((url, method) => {
                    if (url.pathname === '/v1/betaGroups/internal')
                        return response({
                            data: {
                                id: 'internal',
                                type: 'betaGroups',
                                attributes: { isInternalGroup: true },
                            },
                        });
                    if (url.pathname === '/v1/betaGroups/internal/builds') {
                        reads++;
                        return response({
                            data:
                                reads === 1
                                    ? []
                                    : [
                                          {
                                              id: assigned ? 'tested' : 'other',
                                              type: 'builds',
                                              attributes: {},
                                          },
                                      ],
                        });
                    }
                    if (method === 'POST') {
                        writes++;
                        return response({ errors: [] }, 422);
                    }
                    return response({ data: [] });
                })
            );
            const result = testflight(
                api,
                { id: 'tested', type: 'builds', attributes: {} },
                {},
                'internal'
            );
            if (assigned) await result;
            else await expect(result).rejects.toThrow('HTTP 422');
            expect(reads).toBe(2);
            expect(writes).toBe(1);
        }
    );
    test('Play promotion retains the exact version and refuses a newer production release', async () => {
        let newer = false;
        const writes: Record<string, unknown>[] = [];
        const api = new Play(
            'fixture',
            fake((url, method, body) => {
                if (method === 'POST' && url.pathname.endsWith('/edits'))
                    return response({ id: 'edit' });
                if (method === 'PUT' && body) writes.push(body);
                if (url.pathname.endsWith('/internal'))
                    return response({
                        releases: [
                            { versionCodes: ['42'], status: 'completed' },
                        ],
                    });
                if (method === 'GET' && url.pathname.endsWith('/production'))
                    return response({
                        releases: [
                            {
                                versionCodes: [newer ? '43' : '40'],
                                status: 'completed',
                            },
                        ],
                    });
                return response({});
            })
        );
        await promotePlay(api, '42', { 'en-US': 'Reviewed' });
        expect(writes[0]).toEqual({
            track: 'production',
            releases: [
                {
                    status: 'completed',
                    versionCodes: ['42'],
                    releaseNotes: [{ language: 'en-US', text: 'Reviewed' }],
                },
            ],
        });
        newer = true;
        await expect(promotePlay(api, '42', {})).rejects.toThrow('newer');
    });
    test('submitted Apple and completed Play builds require the same reviewed notes on retry', async () => {
        const writes: string[] = [];
        const apple = new Apple(
            () => 'fixture',
            fake((url, method) => {
                if (method !== 'GET') writes.push(method);
                if (url.pathname.endsWith('/appStoreVersions'))
                    return response({
                        data: [
                            {
                                id: 'store',
                                attributes: { appStoreState: 'IN_REVIEW' },
                            },
                        ],
                    });
                if (url.pathname.endsWith('/relationships/build'))
                    return response({ data: { id: 'tested' } });
                return response({
                    data: [
                        { attributes: { locale: 'zh-Hant', whatsNew: '原文' } },
                    ],
                });
            })
        );
        const play = new Play(
            'fixture',
            fake((url, method) => {
                if (method === 'PUT' || url.pathname.endsWith(':commit'))
                    writes.push(method);
                if (url.pathname.endsWith('/edits'))
                    return response({ id: 'edit' });
                return response({
                    releases: [
                        {
                            versionCodes: ['42'],
                            status: 'completed',
                            releaseNotes: [{ language: 'zh-TW', text: '原文' }],
                        },
                    ],
                });
            })
        );
        const submit = (text: string) =>
            submitApple(
                apple,
                { id: 'tested', type: 'builds', attributes: {} },
                '0.5.3',
                { 'zh-TW': text }
            );
        const promote = (text: string) =>
            promotePlay(play, '42', { 'zh-TW': text });
        for (const publish of [submit, promote]) {
            await publish('原文');
            await expect(publish('修改')).rejects.toThrow('notes');
        }
        expect(writes).toEqual([]);
    });
    test.each(['newer build', 'unrelated draft'])(
        'App Review refuses %s before editing a listing',
        async (reason) => {
            const writes: string[] = [];
            const api = new Apple(
                () => 'fixture',
                fake((url, method) => {
                    if (method !== 'GET') writes.push(url.pathname);
                    const path = url.pathname;
                    if (path.endsWith('/appStoreVersions'))
                        return response({
                            data: [
                                {
                                    id: 'listing',
                                    attributes: {
                                        appStoreState: 'PREPARE_FOR_SUBMISSION',
                                    },
                                },
                            ],
                        });
                    if (path.endsWith('/relationships/build'))
                        return response({
                            data:
                                reason === 'newer build'
                                    ? { id: 'other' }
                                    : null,
                        });
                    if (path.endsWith('/builds/other'))
                        return response({
                            data: { attributes: { version: '43' } },
                        });
                    if (path.endsWith('/appStoreVersionLocalizations'))
                        return response({
                            data: [
                                { id: 'en', attributes: { locale: 'en-US' } },
                            ],
                        });
                    if (path.endsWith('/reviewSubmissions'))
                        return response({ data: [{ id: 'draft' }] });
                    if (path.endsWith('/items'))
                        return response({ data: [{ id: 'other' }] });
                    return response({ data: [] });
                })
            );
            await expect(
                submitApple(
                    api,
                    {
                        id: 'tested',
                        type: 'builds',
                        attributes: { version: '42' },
                    },
                    '0.5.3',
                    { 'en-US': 'Reviewed' }
                )
            ).rejects.toThrow(
                reason === 'newer build' ? 'attached build' : 'other items'
            );
            expect(writes).toEqual([]);
        }
    );
    test.each(['newer release', 'wrong upload code'])(
        'Play refuses %s before track writes',
        async (reason) => {
            const writes: string[] = [];
            const api = new Play(
                'fixture',
                fake((url, method) => {
                    if (method === 'PUT' || url.pathname.endsWith(':commit'))
                        writes.push(url.pathname);
                    if (url.pathname.endsWith('/edits'))
                        return response({ id: 'edit' });
                    if (url.pathname.endsWith('/internal'))
                        return response({
                            releases:
                                reason === 'newer release'
                                    ? [
                                          {
                                              versionCodes: ['43'],
                                              status: 'completed',
                                          },
                                      ]
                                    : [],
                        });
                    if (url.pathname.includes('/upload/'))
                        return response({ versionCode: 43, sha256: 'correct' });
                    return response({
                        bundles:
                            reason === 'newer release'
                                ? [{ versionCode: 42, sha256: 'correct' }]
                                : [],
                    });
                })
            );
            await expect(
                uploadPlay(api, '42', 'correct', new Blob(['aab']), {})
            ).rejects.toThrow(reason === 'newer release' ? 'newer' : 'differs');
            expect(writes).toEqual([]);
        }
    );
    test('a previously uploaded AAB is reused and mismatching bytes are rejected', async () => {
        let hash = 'correct';
        let uploads = 0;
        const api = new Play(
            'fixture',
            fake((url, method) => {
                if (url.pathname.includes('/upload/')) {
                    uploads++;
                    return response({});
                }
                if (method === 'POST' && url.pathname.endsWith('/edits'))
                    return response({ id: 'edit' });
                if (url.pathname.endsWith('/bundles'))
                    return response({
                        bundles: [{ versionCode: 42, sha256: hash }],
                    });
                if (url.pathname.endsWith('/internal'))
                    return response({
                        releases: [
                            { versionCodes: ['42'], status: 'completed' },
                        ],
                    });
                return response({});
            })
        );
        await uploadPlay(api, '42', 'correct', new Blob(['existing']), {});
        expect(uploads).toBe(0);
        hash = 'different';
        await expect(
            uploadPlay(api, '42', 'correct', new Blob(), {})
        ).rejects.toThrow('differs');
    });
});
describe('production verification and rollback', () => {
    test('warming is retried and unknown live status still counts as boardable', async () => {
        let warming = true;
        let sleeps = 0;
        const transport = fake((url) => {
            if (url.pathname === '/api/version')
                return response({ sourceSha: sha });
            if (url.pathname === '/api/stations')
                return new Response('[{"id":"1210"}]', {
                    headers: {
                        'Access-Control-Allow-Origin': 'https://localhost',
                    },
                });
            if (url.pathname === '/') return new Response('OnTrack');
            if (warming) {
                warming = false;
                return response({}, 202);
            }
            return response({
                trains: [
                    {
                        trainType: '區間',
                        status: 'unknown',
                        departureTime: '09:00',
                        arrivalTime: '10:00',
                    },
                ],
            });
        });
        await smoke(sha, 'https://fixture.invalid', transport, async () => {
            sleeps++;
        });
        expect(sleeps).toBe(1);
        expect(
            boardable({
                status: 'unknown',
                departureTime: '09:00',
                arrivalTime: '10:00',
            })
        ).toBe(true);
    });
    for (const [failure, expected] of Object.entries({
        'dry-run': ['dry-run'],
        'deploy': ['dry-run', 'deploy', 'rollback'],
        'smoke': ['dry-run', 'deploy', 'smoke', 'rollback'],
    })) {
        test(`handles ${failure} failure at the correct rollback boundary`, async () => {
            const calls: string[] = [];
            const record = (step: string) => {
                calls.push(step);
                if (step === failure) throw new Error(`failed ${step}`);
            };
            await expect(
                deploymentTransaction(record, async () => record('smoke'))
            ).rejects.toThrow(`failed ${failure}`);
            expect(calls).toEqual(expected);
        });
    }
    test('changing the D1 identifier or removing a secret is detected', () => {
        const before = [
            { name: 'DB', type: 'd1', id: 'fixture-db' },
            { name: 'TDX_CLIENT_SECRET', type: 'secret_text' },
        ];
        expect(
            bindingsPreserved(before, [
                ...before,
                { name: 'RELEASE_SHA', type: 'plain_text' },
            ])
        ).toBe(true);
        expect(
            bindingsPreserved(before, [
                { ...before[0], id: 'other' },
                before[1],
            ])
        ).toBe(false);
        expect(bindingsPreserved(before, [before[0]])).toBe(false);
    });
    test('HTTP errors omit provider bodies and token material', async () => {
        const api = new Apple(
            () => 'secret-fixture',
            fake(() => response({ secret: 'private-provider-detail' }, 403))
        );
        const request = api.list('/v1/builds');
        await expect(request).rejects.toThrow('HTTP 403');
        await expect(request).rejects.not.toThrow('private-provider-detail');
        await expect(request).rejects.not.toThrow('secret-fixture');
    });
});
