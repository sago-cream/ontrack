import { command } from './core';
interface RecordEntry {
    tag_name: string;
    draft: boolean;
    prerelease: boolean;
    target_commitish: string;
    body: string;
}

export function releaseRecorded(
    tag: string,
    source: string,
    body: string,
    tagExists: boolean,
    run = command
) {
    // List includes drafts with the publication token. Failed lookups must not trigger writes.
    const pages: RecordEntry[][] = JSON.parse(
        run([
            'gh',
            'api',
            '--paginate',
            '--slurp',
            'repos/{owner}/{repo}/releases?per_page=100',
        ])
    );
    if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray))
        throw new Error('Invalid release listing.');
    const matches = pages.flat().filter((r) => r.tag_name === tag);
    if (!matches.length) return false;
    const [release] = matches;
    const normalize = (text: string) => text.replaceAll('\r\n', '\n').trimEnd();
    if (
        matches.length !== 1 ||
        !tagExists ||
        release.draft !== false ||
        release.prerelease !== false ||
        release.target_commitish !== source ||
        normalize(release.body) !== normalize(body)
    )
        throw new Error(
            'Existing GitHub Release differs from the reviewed publication.'
        );
    return true;
}
