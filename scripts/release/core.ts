import { createHash } from 'node:crypto';
import {
    existsSync,
    lstatSync,
    readdirSync,
    readFileSync,
    writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';

export type Platform = 'ios' | 'android' | 'worker';
export const config = JSON.parse(
    readFileSync('release/config.json', 'utf8')
) as {
    bootstrap: { version: string; sourceSha: string };
    iosAppId: string;
    bundleId: string;
    origin: string;
    locales: string[];
    minimumIosBuild: number;
    minimumAndroidVersionCode: number;
};
export interface Candidate {
    schemaVersion: 1;
    version: string;
    previousVersion: string;
    previousSha: string;
    changesThroughSha: string;
    platforms: Platform[];
}
export interface Manifest {
    schemaVersion: 1;
    platform: Platform;
    sourceSha: string;
    version: string;
    buildNumber: string;
    files: Record<string, string>;
}
export function command(args: string[]): string {
    const r = Bun.spawnSync(args, { stdout: 'pipe', stderr: 'pipe' });
    if (r.exitCode !== 0)
        throw new Error(`${args[0]} ${args[1]} failed (exit ${r.exitCode}).`);
    return r.stdout.toString().trim();
}
export function assertVersion(version: string) {
    if (!/^\d+\.\d+\.\d+$/.test(version))
        throw new Error('Version must be X.Y.Z.');
    return version;
}
export function nextNumber(
    values: string[],
    minimum: number,
    maximum = 2100000000
) {
    if (
        values.some((v) => !/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)))
    ) {
        throw new Error(
            'Store uses noninteger build numbers; migrate them before automatic allocation.'
        );
    }
    const next = Math.max(minimum, ...values.map(Number)) + 1;
    if (!Number.isSafeInteger(next) || next > maximum)
        throw new Error('Build number limit reached.');
    return String(next);
}
export function readCandidate(path = 'release/candidate.json'): Candidate {
    if (!existsSync(path))
        throw new Error(
            'Merge the Release preparation PR before building a candidate.'
        );
    const c: Candidate = JSON.parse(readFileSync(path, 'utf8'));
    assertVersion(c.version);
    if (
        c.schemaVersion !== 1 ||
        !/^[a-f0-9]{40}$/.test(c.previousSha) ||
        !/^[a-f0-9]{40}$/.test(c.changesThroughSha) ||
        !Array.isArray(c.platforms) ||
        !c.platforms.includes('worker') ||
        c.platforms.some((p) => !['ios', 'android', 'worker'].includes(p))
    ) {
        throw new Error('Invalid release candidate.');
    }
    return c;
}
export function readNotes(directory = 'release/notes') {
    return Object.fromEntries(
        config.locales.map((locale) => {
            const text = readFileSync(
                join(directory, `${locale}.txt`),
                'utf8'
            ).trim();
            if (!text || text.includes('TODO:') || text.length > 500) {
                throw new Error(
                    `Review ${locale} release notes (1–500 characters, no TODO).`
                );
            }
            return [locale, text];
        })
    );
}
export function publicationNotes(
    artifactDirectory: string,
    releaseDirectory = 'release'
) {
    if (
        readFileSync(join(releaseDirectory, 'candidate.json'), 'utf8') !==
        readFileSync(join(artifactDirectory, 'candidate.json'), 'utf8')
    )
        throw new Error(
            'Publication metadata uses a different release candidate.'
        );
    return readNotes(join(releaseDirectory, 'notes'));
}
export function inventory(
    directory: string,
    root = directory
): Record<string, string> {
    const result: Record<string, string> = {};
    for (const name of readdirSync(directory).sort()) {
        const file = join(directory, name);
        const key = relative(root, file).split('\\').join('/');
        const stat = lstatSync(file);
        if (stat.isSymbolicLink())
            throw new Error('Release artifacts cannot contain symlinks.');
        if (stat.isDirectory()) Object.assign(result, inventory(file, root));
        else if (stat.isFile() && key !== 'manifest.json') {
            result[key] = createHash('sha256')
                .update(readFileSync(file))
                .digest('hex');
        }
    }
    return result;
}
export function seal(
    directory: string,
    platform: Platform,
    sourceSha: string,
    buildNumber: string
) {
    const candidate = readCandidate(join(directory, 'candidate.json'));
    readNotes(join(directory, 'notes'));
    if (
        !candidate.platforms.includes(platform) ||
        !/^[a-f0-9]{40}$/.test(sourceSha) ||
        !/^\d+$/.test(buildNumber)
    ) {
        throw new Error('Invalid release provenance.');
    }
    const files = inventory(directory);
    if (Object.keys(files).length < 4)
        throw new Error('Release artifact is incomplete.');
    const manifest: Manifest = {
        schemaVersion: 1,
        platform,
        sourceSha,
        version: candidate.version,
        buildNumber,
        files,
    };
    writeFileSync(
        join(directory, 'manifest.json'),
        JSON.stringify(manifest, null, 4) + '\n'
    );
    return manifest;
}
export function verify(
    directory: string,
    platform: Platform,
    sourceSha: string
): Manifest {
    const m: Manifest = JSON.parse(
        readFileSync(join(directory, 'manifest.json'), 'utf8')
    );
    if (
        m.schemaVersion !== 1 ||
        m.platform !== platform ||
        m.sourceSha !== sourceSha ||
        !/^[a-f0-9]{40}$/.test(sourceSha) ||
        !/^\d+$/.test(m.buildNumber)
    )
        throw new Error('Artifact provenance mismatch.');
    const candidate = readCandidate(join(directory, 'candidate.json'));
    if (
        m.version !== candidate.version ||
        !candidate.platforms.includes(platform)
    )
        throw new Error('Artifact version mismatch.');
    readNotes(join(directory, 'notes'));
    const files = inventory(directory);
    if (
        JSON.stringify(Object.entries(files).sort()) !==
        JSON.stringify(Object.entries(m.files).sort())
    ) {
        throw new Error(
            'Artifact contents differ from their sealed checksums.'
        );
    }
    return m;
}
export function output(name: string, value: string) {
    if (/[\r\n]/.test(value)) throw new Error('Invalid workflow output.');
    if (process.env.GITHUB_OUTPUT)
        writeFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`, {
            flag: 'a',
        });
    else console.log(`${name}=${value}`);
}

// The app and widget each pin their version in Debug and Release.
export function projectWithVersion(project: string, version: string) {
    const expected = new Set(
        [config.bundleId, config.bundleId + '.widget'].flatMap((id) =>
            ['Debug', 'Release'].map((name) => id + ':' + name)
        )
    );
    const assignment = /^(\s*MARKETING_VERSION\s*=\s*)(\d+\.\d+\.\d+)(\s*;)/gm;
    for (const [, settings, name] of project.matchAll(
        /buildSettings\s*=\s*\{([^{}]*)\};\s*name\s*=\s*(Debug|Release);/g
    )) {
        const id = settings.match(
            /PRODUCT_BUNDLE_IDENTIFIER\s*=\s*([^;\s]+);/
        )?.[1];
        if (id && settings.match(assignment)?.length === 1)
            expected.delete(id + ':' + name);
    }
    if (expected.size || project.match(/\bMARKETING_VERSION\b/g)?.length !== 4)
        throw new Error(
            'Missing or duplicate Xcode marketing version assignment.'
        );
    if (
        new Set(Array.from(project.matchAll(assignment), (m) => m[2])).size !==
        1
    )
        throw new Error('Inconsistent Xcode marketing versions.');
    return project.replace(
        assignment,
        (_, prefix, _old, suffix) => prefix + version + suffix
    );
}
