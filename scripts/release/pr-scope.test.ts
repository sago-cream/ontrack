import { expect, test } from 'bun:test';

import { checkScope } from './pr-scope';

const manifest = 'release/candidate.json';
const project = 'apps/ios/OnTrack.xcodeproj/project.pbxproj';
const bump =
    '--- a/project\n+++ b/project\n@@ -1 +1 @@\n-    MARKETING_VERSION = 0.5.3;\n+    MARKETING_VERSION = 0.6.0;';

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
