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
        const edits = projectDiff()
            .split('\n')
            .filter((line) => /^[+-]/.test(line))
            .slice(2);
        if (
            edits.length &&
            edits.every((line) =>
                /^[+-]\s*MARKETING_VERSION = \d+\.\d+\.\d+;$/.test(line)
            )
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
