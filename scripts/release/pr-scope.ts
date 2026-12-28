import { execFileSync } from 'node:child_process';

const manifest = 'release/candidate.json';
const project = 'apps/ios/OnTrack.xcodeproj/project.pbxproj';
const allowed = new Set([
    manifest,
    'release/changes.md',
    'release/notes/en-US.txt',
    'release/notes/zh-TW.txt',
]);

export function checkScope(paths: string[], projectDiff: () => string) {
    if (!paths.includes(manifest)) return;
    const mixed = paths.filter((path) => !allowed.has(path));
    if (mixed.includes(project)) {
        const hunks = projectDiff()
            .split(/^@@.*$/m)
            .slice(1);
        const version =
            /^[ \t]*MARKETING_VERSION[ \t]*=[ \t]*(\d+\.\d+\.\d+);$/;
        const replacements = hunks.map((hunk) => {
            const edits = hunk.split('\n').filter((line) => /^[+-]/.test(line));
            if (
                edits.length !== 2 ||
                !edits[0].startsWith('-') ||
                !edits[1].startsWith('+') ||
                !version.test(edits[0].slice(1))
            )
                return null;
            return edits[1].slice(1).match(version)?.[1];
        });
        if (
            replacements.length === 4 &&
            replacements[0] &&
            new Set(replacements).size === 1
        ) {
            mixed.splice(mixed.indexOf(project), 1);
        }
    }
    if (mixed.length)
        throw new Error(
            'Merge implementation changes first, then prepare the release in a separate PR. Move these files out of the candidate PR: ' +
                mixed.join(', ')
        );
}

if (import.meta.main) {
    const [base, head] = process.argv.slice(2);
    if (!base || !head) throw new Error('Expected base and head revisions');
    const diff = (flag: string, ...paths: string[]) =>
        execFileSync(
            'git',
            ['diff', '--no-renames', flag, base + '...' + head, '--', ...paths],
            { encoding: 'utf8' }
        );
    checkScope(diff('--name-only').trim().split('\n'), () =>
        diff('--unified=0', project)
    );
}
