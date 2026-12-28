import { expect, test } from 'bun:test';

import { checkScope } from './pr-scope';

const manifest = 'release/candidate.json';
const project = 'apps/ios/OnTrack.xcodeproj/project.pbxproj';
const hunks = [1, 10, 20, 30].map(
    (line) =>
        `@@ -${line} +${line} @@\n-    MARKETING_VERSION = 0.5.3;\n+    MARKETING_VERSION = 0.6.0;`
);
const bump = '--- a/project\n+++ b/project\n' + hunks.join('\n');

test('require a consistent bump for all four target configurations', () => {
    for (const invalid of [hunks[0], bump.replace('0.6.0', '0.7.0')]) {
        expect(() => checkScope([manifest, project], () => invalid)).toThrow(
            'project.pbxproj'
        );
    }
});

test('normal work and isolated release preparation pass', () => {
    checkScope(['apps/web/src/shareMessage.ts', project], () => '');
    checkScope(
        [manifest, 'release/notes/zh-TW.txt', 'release/changes.md'],
        () => ''
    );
    checkScope([manifest, project, 'release/notes/en-US.txt'], () => bump);
});

test('candidate PRs reject app changes including unrelated project edits', () => {
    expect(() =>
        checkScope([manifest, 'apps/ios/OnTrack/Models.swift'], () => '')
    ).toThrow('Models.swift');
    expect(() =>
        checkScope([manifest, project], () => bump + '\n+    OTHER = YES;')
    ).toThrow('project.pbxproj');
});

test('release scope rejects added or removed version assignments', () => {
    for (const sign of ['+', '-']) {
        expect(() =>
            checkScope(
                [manifest, project],
                () => bump + '\n' + sign + '    MARKETING_VERSION = 0.6.0;'
            )
        ).toThrow('project.pbxproj');
    }
});

test('a deletion cannot be balanced by an insertion in another hunk', () => {
    const moved = bump.replace(
        '\n+    MARKETING_VERSION',
        '\n@@ -6,0 +6 @@\n+    MARKETING_VERSION'
    );
    expect(() => checkScope([manifest, project], () => moved)).toThrow(
        'project.pbxproj'
    );
});
