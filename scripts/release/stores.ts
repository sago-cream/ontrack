import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { config, nextNumber } from './core';

export interface Resource {
    id: string;
    type: string;
    attributes: Record<string, unknown>;
    relationships?: Record<
        string,
        {
            data?:
                | { id: string; type: string }
                | { id: string; type: string }[]
                | null;
        }
    >;
}
type Document = {
    data: Resource | Resource[];
    links?: { next?: string };
    included?: Resource[];
};
type Fetch = typeof fetch;
export function required(name: string) {
    const value = process.env[name];
    if (!value)
        throw new Error(`Missing ${name}. Configure the release environment.`);
    return value;
}
export function jwt(
    claims: Record<string, unknown>,
    key: string,
    algorithm: 'ES256' | 'RS256',
    kid?: string
) {
    const encode = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString('base64url');
    const data = `${encode({ alg: algorithm, ...(kid ? { kid } : {}), typ: 'JWT' })}.${encode(claims)}`;
    const signature = sign('sha256', Buffer.from(data), {
        key: createPrivateKey(key),
        dsaEncoding: 'ieee-p1363',
    });
    return `${data}.${signature.toString('base64url')}`;
}
export class Apple {
    constructor(
        private token: () => string,
        private transport: Fetch = fetch
    ) {}
    async request(
        path: string,
        method = 'GET',
        body?: unknown
    ): Promise<Document> {
        const url = new URL(path, 'https://api.appstoreconnect.apple.com');
        if (
            url.origin !== 'https://api.appstoreconnect.apple.com' ||
            !url.pathname.startsWith('/v1/')
        )
            throw new Error('Unexpected Apple API URL.');
        const response = await this.transport(url, {
            method,
            headers: {
                'Authorization': `Bearer ${this.token()}`,
                'Content-Type': 'application/json',
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(30000),
            redirect: 'error',
        });
        if (!response.ok)
            throw new Error(
                `App Store Connect ${method} failed (HTTP ${response.status}). Check app permissions, agreements and required metadata.`
            );
        return response.status === 204 ? { data: [] } : response.json();
    }
    async list(path: string): Promise<Resource[]> {
        const result: Resource[] = [];
        const visited = new Set<string>();
        while (path) {
            if (visited.has(path)) throw new Error('Apple pagination loop.');
            visited.add(path);
            const page = await this.request(path);
            if (!Array.isArray(page.data))
                throw new Error('Expected an Apple resource list.');
            result.push(...page.data);
            path = page.links?.next || '';
        }
        return result;
    }
    async create(
        type: string,
        attributes: Record<string, unknown>,
        relationships: Record<string, unknown>
    ) {
        return (
            await this.request(`/v1/${type}`, 'POST', {
                data: {
                    type,
                    ...(Object.keys(attributes).length ? { attributes } : {}),
                    relationships,
                },
            })
        ).data as Resource;
    }
    async update(resource: Resource, attributes: Record<string, unknown>) {
        return this.request(`/v1/${resource.type}/${resource.id}`, 'PATCH', {
            data: { type: resource.type, id: resource.id, attributes },
        });
    }
}
export function apple() {
    const key = readFileSync(required('ASC_KEY_PATH'), 'utf8');
    const issuer = required('ASC_ISSUER_ID'),
        kid = required('ASC_KEY_ID');
    return new Apple(() => {
        const now = Math.floor(Date.now() / 1000);
        return jwt(
            {
                iss: issuer,
                iat: now - 10,
                exp: now + 600,
                aud: 'appstoreconnect-v1',
            },
            key,
            'ES256',
            kid
        );
    });
}
export const relation = (type: string, id: string) => ({ data: { type, id } });
export async function iosBuildNumber(api: Apple, run: string, attempt: string) {
    // An archive can survive a failed upload, so store state alone cannot reserve its number.
    if (!/^[1-9]\d*$/.test(run) || !/^[1-9]\d?$/.test(attempt))
        throw new Error('Invalid candidate run or archive attempt.');
    const reserved = Number(run) * 100 + Number(attempt);
    const builds = await api.list(
        `/v1/builds?filter[app]=${config.iosAppId}&limit=200`
    );
    const minimum = nextNumber(
        builds.map((b) => String(b.attributes.version)),
        config.minimumIosBuild
    );
    if (reserved < Number(minimum) || reserved > 2100000000)
        throw new Error(
            'Reserved iOS build number is unavailable. Start a new candidate or review the numbering range.'
        );
    return String(reserved);
}
export async function findBuild(api: Apple, version: string, number: string) {
    const builds = await api.list(
        `/v1/builds?filter[app]=${config.iosAppId}&filter[version]=${number}&include=preReleaseVersion&limit=200`
    );
    for (const build of builds) {
        const pre = (
            await api.request(`/v1/builds/${build.id}/preReleaseVersion`)
        ).data as Resource;
        if (pre.attributes.version === version) return build;
    }
    return undefined;
}
export async function waitForBuild(
    api: Apple,
    version: string,
    number: string,
    timeoutMs = 1200000
) {
    const deadline = Date.now() + timeoutMs;
    do {
        const build = await findBuild(api, version, number);
        if (build?.attributes.processingState === 'VALID') return build;
        if (
            build &&
            ['FAILED', 'INVALID'].includes(
                String(build.attributes.processingState)
            )
        )
            throw new Error(
                'Apple rejected build processing. Inspect the delivery in App Store Connect.'
            );
        console.log('Waiting for Apple build processing…');
        await Bun.sleep(15000);
    } while (Date.now() < deadline);
    throw new Error(
        'Apple processing timed out. Resume from the archived candidate; do not rebuild.'
    );
}
const appleLocale = (locale: string) =>
    locale === 'zh-TW' ? 'zh-Hant' : locale;

export async function testflight(
    api: Apple,
    build: Resource,
    notes: Record<string, string>,
    groupId: string
) {
    const localizations = await api.list(
        `/v1/builds/${build.id}/betaBuildLocalizations`
    );
    for (const [noteLocale, whatsNew] of Object.entries(notes)) {
        const locale = appleLocale(noteLocale);
        const existing = localizations.find(
            (l) => l.attributes.locale === locale
        );
        if (existing) await api.update(existing, { whatsNew });
        else
            await api.create(
                'betaBuildLocalizations',
                { locale, whatsNew },
                { build: relation('builds', build.id) }
            );
    }
    const group = (
        await api.request(`/v1/betaGroups/${encodeURIComponent(groupId)}`)
    ).data as Resource;
    if (group.attributes.isInternalGroup !== true)
        throw new Error(
            'Candidate distribution requires an internal TestFlight group.'
        );
    const existing = await api.list(`/v1/betaGroups/${group.id}/builds`);
    if (!existing.some((b) => b.id === build.id)) {
        try {
            await api.request(
                `/v1/betaGroups/${group.id}/relationships/builds`,
                'POST',
                { data: [{ type: 'builds', id: build.id }] }
            );
        } catch (error) {
            // Automatic distribution can assign the build after our first read.
            const assigned = await api
                .list(`/v1/betaGroups/${group.id}/builds`)
                .catch(() => []);
            if (!assigned.some((b) => b.id === build.id)) throw error;
        }
    }
}
export async function submitApple(
    api: Apple,
    build: Resource,
    version: string,
    notes: Record<string, string>
) {
    const versions = await api.list(
        `/v1/apps/${config.iosAppId}/appStoreVersions?filter[platform]=IOS&filter[versionString]=${version}`
    );
    let release = versions[0];
    const attached = !release
        ? null
        : ((
              await api.request(
                  `/v1/appStoreVersions/${release.id}/relationships/build`
              )
          ).data as Resource | null);
    const editable =
        !release ||
        [
            'PREPARE_FOR_SUBMISSION',
            'DEVELOPER_REJECTED',
            'REJECTED',
            'METADATA_REJECTED',
        ].includes(String(release.attributes.appStoreState));
    const localizedNotes = Object.fromEntries(
        Object.entries(notes).map(([locale, text]) => [
            appleLocale(locale),
            text,
        ])
    );
    if (!editable) {
        if (
            attached?.id === build.id &&
            [
                'WAITING_FOR_REVIEW',
                'IN_REVIEW',
                'PENDING_APPLE_RELEASE',
                'READY_FOR_SALE',
                'READY_FOR_DISTRIBUTION',
            ].includes(String(release.attributes.appStoreState))
        ) {
            const submitted = await api.list(
                `/v1/appStoreVersions/${release.id}/appStoreVersionLocalizations`
            );
            if (
                !submitted.length ||
                submitted.some(({ attributes }) => {
                    const text = localizedNotes[String(attributes.locale)];
                    return !text || attributes.whatsNew !== text;
                })
            )
                throw new Error(
                    'Submitted App Store notes differ from the reviewed publication.'
                );
            return;
        }
        throw new Error(
            'This App Store version is not editable or uses a different build.'
        );
    }
    if (attached && attached.id !== build.id) {
        const current = (await api.request(`/v1/builds/${attached.id}`))
            .data as Resource;
        const previous = String(current.attributes.version);
        const proposed = String(build.attributes.version);
        if (
            !/^\d+$/.test(previous) ||
            !/^\d+$/.test(proposed) ||
            Number(previous) >= Number(proposed)
        )
            throw new Error('Cannot safely replace the attached build.');
    }
    const submissions = await api.list(
        `/v1/reviewSubmissions?filter[app]=${config.iosAppId}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`
    );
    let submission: Resource | undefined;
    let needsItem = true;
    for (const draft of submissions) {
        const items = await api.list(
            `/v1/reviewSubmissions/${draft.id}/items?include=appStoreVersion`
        );
        const forVersion = items.filter(
            (i) =>
                (
                    i.relationships?.appStoreVersion?.data as
                        | { id: string }
                        | undefined
                )?.id === release?.id && !!release
        );
        if (items.length && (forVersion.length !== 1 || items.length !== 1))
            throw new Error(
                'Existing review submission contains other items. Resolve it in App Store Connect.'
            );
        if (!submission || forVersion.length) {
            submission = draft;
            needsItem = forVersion.length === 0;
        }
    }
    if (!release)
        release = await api.create(
            'appStoreVersions',
            {
                platform: 'IOS',
                versionString: version,
                releaseType: 'AFTER_APPROVAL',
            },
            { app: relation('apps', config.iosAppId) }
        );
    const localizations = await api.list(
        `/v1/appStoreVersions/${release.id}/appStoreVersionLocalizations`
    );
    if (!localizations.length)
        throw new Error('Complete the App Store listing before submitting.');
    for (const existing of localizations) {
        const locale = String(existing.attributes.locale);
        if (!localizedNotes[locale])
            throw new Error(
                `Reviewed release notes for App Store locale ${locale} are missing.`
            );
    }
    for (const existing of localizations) {
        const whatsNew = localizedNotes[String(existing.attributes.locale)];
        await api.update(existing, { whatsNew });
    }
    await api.request(
        `/v1/appStoreVersions/${release.id}/relationships/build`,
        'PATCH',
        relation('builds', build.id)
    );
    await api.update(release, { releaseType: 'AFTER_APPROVAL' });
    if (!submission) {
        submission = await api.create(
            'reviewSubmissions',
            { platform: 'IOS' },
            { app: relation('apps', config.iosAppId) }
        );
    }
    if (needsItem) {
        await api.create(
            'reviewSubmissionItems',
            {},
            {
                reviewSubmission: relation('reviewSubmissions', submission.id),
                appStoreVersion: relation('appStoreVersions', release.id),
            }
        );
    }
    await api.update(submission, { submitted: true });
}
export class Play {
    constructor(
        private token: string,
        private transport: Fetch = fetch
    ) {}
    async upload(editId: string, file: Blob) {
        if (!/^[A-Za-z0-9_-]+$/.test(editId))
            throw new Error('Invalid Play edit.');
        const response = await this.transport(
            `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${config.bundleId}/edits/${editId}/bundles?uploadType=media`,
            {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.token}`,
                    'Content-Type': 'application/octet-stream',
                },
                body: file,
                signal: AbortSignal.timeout(300000),
                redirect: 'error',
            }
        );
        if (!response.ok)
            throw new Error(
                `Play bundle upload failed (HTTP ${response.status}). Retry the distribution job with the archived AAB.`
            );
        return response.json() as Promise<{
            versionCode: number;
            sha256: string;
        }>;
    }
    async request(
        path: string,
        method = 'GET',
        body?: unknown
    ): Promise<Record<string, unknown>> {
        if (!path.startsWith('/edits'))
            throw new Error('Unexpected Play API path.');
        const response = await this.transport(
            `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${config.bundleId}${path}`,
            {
                method,
                headers: {
                    'Authorization': `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(30000),
                redirect: 'error',
            }
        );
        if (!response.ok)
            throw new Error(
                `Google Play ${method} failed (HTTP ${response.status}). Check app access and first-upload setup.`
            );
        return response.status === 204 ? {} : response.json();
    }
}

export async function uploadPlay(
    api: Play,
    number: string,
    hash: string,
    file: Blob,
    notes: Record<string, string>
) {
    const edit = await api.request('/edits', 'POST', {});
    const path = `/edits/${edit.id}`;
    let committed = false;
    try {
        const track = await api.request(`${path}/tracks/internal`);
        const releases = (track.releases ?? []) as {
            versionCodes?: string[];
            status?: string;
        }[];
        if (
            releases.some((r) =>
                r.versionCodes?.some((code) => Number(code) > Number(number))
            )
        )
            throw new Error('A newer internal release prevents distribution.');
        const list = await api.request(`${path}/bundles`);
        let bundle = (
            list.bundles as
                | { versionCode: number; sha256: string }[]
                | undefined
        )?.find((b) => String(b.versionCode) === number);
        if (!bundle) bundle = await api.upload(String(edit.id), file);
        if (String(bundle.versionCode) !== number || bundle.sha256 !== hash)
            throw new Error('Play bundle differs from the sealed candidate.');
        if (
            releases.some(
                (r) =>
                    r.versionCodes?.includes(number) && r.status === 'completed'
            )
        )
            return;
        await api.request(`${path}/tracks/internal`, 'PUT', {
            track: 'internal',
            releases: [
                {
                    status: 'completed',
                    versionCodes: [number],
                    releaseNotes: Object.entries(notes).map(
                        ([language, text]) => ({ language, text })
                    ),
                },
            ],
        });
        await api.request(`${path}:validate`, 'POST');
        await api.request(`${path}:commit`, 'POST');
        committed = true;
    } finally {
        if (!committed) await api.request(path, 'DELETE');
    }
}
export async function play() {
    const credentials = JSON.parse(
        readFileSync(required('PLAY_SERVICE_ACCOUNT_JSON'), 'utf8')
    );
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt(
        {
            iss: credentials.client_email,
            scope: 'https://www.googleapis.com/auth/androidpublisher',
            aud: 'https://oauth2.googleapis.com/token',
            iat: now - 10,
            exp: now + 600,
        },
        credentials.private_key,
        'RS256'
    );
    const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
        }),
        signal: AbortSignal.timeout(30000),
        redirect: 'error',
    });
    if (!response.ok)
        throw new Error(
            `Google authorization failed (HTTP ${response.status}).`
        );
    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token)
        throw new Error('Google did not return an access token.');
    return new Play(data.access_token);
}
export async function androidBuildNumber(api: Play) {
    const edit = await api.request('/edits', 'POST', {});
    const path = `/edits/${edit.id}`;
    try {
        const bundles = await api.request(`${path}/bundles`),
            apks = await api.request(`${path}/apks`),
            tracks = await api.request(`${path}/tracks`);
        const versions = [
            ...((bundles.bundles || []) as { versionCode: number }[]),
            ...((apks.apks || []) as { versionCode: number }[]),
        ].map((b) => String(b.versionCode));
        for (const track of (tracks.tracks || []) as {
            releases?: { versionCodes?: string[] }[];
        }[]) {
            for (const release of track.releases || [])
                versions.push(...(release.versionCodes || []));
        }
        return nextNumber(versions, config.minimumAndroidVersionCode);
    } finally {
        await api.request(path, 'DELETE');
    }
}

export async function promotePlay(
    api: Play,
    number: string,
    notes: Record<string, string>
) {
    if (!/^\d+$/.test(number)) throw new Error('Invalid Android version code.');
    const edit = await api.request('/edits', 'POST', {});
    const path = `/edits/${edit.id}`;
    let committed = false;
    try {
        type Release = {
            versionCodes?: string[];
            status?: string;
            releaseNotes?: { language: string; text: string }[];
        };
        const source = await api.request(`${path}/tracks/internal`);
        const release = (source.releases as Release[] | undefined)?.find(
            (r) => r.versionCodes?.includes(number) && r.status === 'completed'
        );
        if (!release)
            throw new Error(
                'The tested version is not available in Play internal testing.'
            );
        const target = await api.request(`${path}/tracks/production`);
        const releases = (target.releases || []) as Release[];
        const completed = releases.find(
            (r) => r.versionCodes?.includes(number) && r.status === 'completed'
        );
        if (completed) {
            const published = completed.releaseNotes ?? [];
            if (
                published.length !== Object.keys(notes).length ||
                Object.entries(notes).some(
                    ([language, text]) =>
                        !published.some(
                            (item) =>
                                item.language === language && item.text === text
                        )
                )
            )
                throw new Error(
                    'Published Play notes differ from the reviewed publication.'
                );
            return;
        }
        if (
            releases.some(
                (r) =>
                    r.status === 'inProgress' ||
                    r.versionCodes?.some((v) => Number(v) > Number(number))
            )
        )
            throw new Error(
                'An active rollout or newer production version prevents promotion.'
            );
        await api.request(`${path}/tracks/production`, 'PUT', {
            track: 'production',
            releases: [
                {
                    status: 'completed',
                    versionCodes: [number],
                    releaseNotes: Object.entries(notes).map(
                        ([language, text]) => ({ language, text })
                    ),
                },
            ],
        });
        await api.request(`${path}:validate`, 'POST');
        await api.request(`${path}:commit`, 'POST');
        committed = true;
    } finally {
        if (!committed) await api.request(path, 'DELETE');
    }
}
