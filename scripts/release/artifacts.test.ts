import {
    appendFileSync,
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';

for (const command of ['android-publish', 'android-candidate', 'ios-release']) {
    test(`${command} ignores standalone upload overrides`, () => {
        const root = mkdtempSync(join(tmpdir(), 'ontrack-artifacts-'));
        const scripts = join(root, 'scripts');
        const stub = (name: string, body: string) =>
            writeFileSync(join(scripts, name), '#!/bin/bash\n' + body, {
                mode: 0o755,
            });
        try {
            mkdirSync(scripts);
            const file = `${command}.sh`;
            copyFileSync(join('scripts', file), join(scripts, file));
            writeFileSync(
                join(root, '.env'),
                'IOS_IPA_PATH=file.ipa\nANDROID_AAB_PATH=file.aab\nIOS_ARCHIVE_PATH=custom archive'
            );
            for (const platform of ['ios', 'android']) {
                const common = platform + '-common.sh';
                copyFileSync(join('scripts', common), join(scripts, common));
                appendFileSync(
                    join(scripts, common),
                    '\n' +
                        platform +
                        '_resolve_release_versions() { :; }\nandroid_gradle() { echo bundle; }\n'
                );
            }
            stub('ios-archive.sh', 'echo archive');
            stub(
                'ios-upload.sh',
                'source scripts/ios-common.sh\necho "upload ${IOS_IPA_PATH:-$IOS_ARCHIVE_PATH}"'
            );
            stub('android-check.sh', ':');
            stub('android-store-check.py', '');
            stub('android-bundle.sh', 'echo bundle');
            const inspect =
                'source scripts/android-common.sh\necho "${ANDROID_AAB_PATH:-built.aab}"';
            stub('android-upload.sh', inspect);
            stub('android-verify-bundle.sh', inspect);

            for (const overrides of [
                {},
                { IOS_IPA_PATH: 'old.ipa', ANDROID_AAB_PATH: 'old.aab' },
            ]) {
                const result = Bun.spawnSync(['bash', join(scripts, file)], {
                    cwd: root,
                    env: {
                        PATH: process.env.PATH,
                        ...overrides,
                    },
                });
                expect(result.exitCode).toBe(0);
                const lines = result.stdout.toString().trim().split('\n');
                expect(lines.slice(0, 2)).toEqual(
                    command === 'ios-release'
                        ? ['archive', 'upload custom archive']
                        : ['bundle', 'built.aab']
                );
            }
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
}
