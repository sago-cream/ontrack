import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { seal } from './core';

test('preparation workflow accepts an omitted version and rejects a reused version', () => {
    const root = mkdtempSync(join(tmpdir(), 'ontrack-prepare-test-'));
    const script = resolve('scripts/release/prepare.ts');
    const check = resolve('scripts/release/cli.ts');
    const run = (args: string[], env: Record<string, string> = {}) => {
        const result = Bun.spawnSync(args, {
            cwd: root,
            env: {
                ...process.env,
                PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH || ''}`,
                GITHUB_OUTPUT: '',
                GITHUB_ENV: '',
                RELEASE_SOURCE_SHA: '',
                ...env,
            },
            stdout: 'pipe',
            stderr: 'pipe',
        });
        if (result.exitCode !== 0)
            throw new Error(
                result.stderr.toString() ||
                    `Command failed: ${args[0]} (${result.signalCode ?? result.exitCode})`
            );
        return result.stdout.toString().trim();
    };
    try {
        mkdirSync(join(root, 'scripts/release'), { recursive: true });
        for (const name of ['prepare.ts', 'core.ts']) {
            cpSync(
                `scripts/release/${name}`,
                join(root, 'scripts/release', name)
            );
        }
        const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
        writeFileSync(
            join(root, 'package.json'),
            JSON.stringify({
                scripts: {
                    'release:prepare': packageJson.scripts['release:prepare'],
                },
            })
        );
        mkdirSync(join(root, 'release/changes'), { recursive: true });
        mkdirSync(join(root, 'apps/ios/OnTrack.xcodeproj'), {
            recursive: true,
        });
        const project = join(
            root,
            'apps/ios/OnTrack.xcodeproj/project.pbxproj'
        );
        const initial = readFileSync(
            'apps/ios/OnTrack.xcodeproj/project.pbxproj',
            'utf8'
        ).replace(
            /MARKETING_VERSION\s*=\s*[^;]+;/g,
            'MARKETING_VERSION=0.5.2;'
        );
        writeFileSync(project, initial);
        run(['git', 'init', '--initial-branch=main']);
        run(['git', 'config', 'user.name', 'Release Fixture']);
        run(['git', 'config', 'user.email', 'fixture@example.invalid']);
        run(['git', 'add', '.']);
        run([
            'git',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-m',
            'chore: initial fixture',
        ]);
        const baseline = run(['git', 'rev-parse', 'HEAD']);
        const config = JSON.parse(readFileSync('release/config.json', 'utf8'));
        config.bootstrap.sourceSha = baseline;
        writeFileSync(
            join(root, 'release/config.json'),
            JSON.stringify(config)
        );
        cpSync(
            'release/changes/58.json',
            join(root, 'release/changes/58.json')
        );
        run(['git', 'add', '.']);
        run([
            'git',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-m',
            'feat(trains): show cancellations (#58)',
        ]);
        const invocation = readFileSync(
            '.github/workflows/release-prepare.yml',
            'utf8'
        )
            .split('\n')
            .find(
                (line) =>
                    line.trim().startsWith('bun ') &&
                    line.includes('"$RELEASE_VERSION" "$RELEASE_PLATFORMS"')
            )
            ?.trim();
        expect(invocation).toBeDefined();
        run(['bash', '-e', '-c', invocation!], {
            RELEASE_VERSION: '',
            RELEASE_PLATFORMS: 'ios',
        });
        const candidate = JSON.parse(
            readFileSync(join(root, 'release/candidate.json'), 'utf8')
        );
        expect(candidate).toMatchObject({
            version: '0.5.3',
            previousVersion: '0.5.2',
            previousSha: baseline,
            platforms: ['worker', 'ios'],
        });
        const prepared = readFileSync(project, 'utf8');
        expect(
            prepared.match(/MARKETING_VERSION\s*=\s*0\.5\.3;/g)
        ).toHaveLength(4);
        expect(
            readFileSync(join(root, 'release/notes/zh-TW.txt'), 'utf8')
        ).toContain('停駛');
        expect(run([process.execPath, check, 'check'])).toContain(
            'version=0.5.3'
        );
        for (const broken of [
            prepared.replace(/MARKETING_VERSION[^;]+;/, ''),
            prepared.replace(/MARKETING_VERSION[^;]+;/g, ''),
            prepared.replace(
                /MARKETING_VERSION[^;]+;/,
                'MARKETING_VERSION=0.5.2;'
            ),
            prepared.replace(
                /MARKETING_VERSION[^;]+;/,
                'MARKETING_VERSION=0.5.3;\nMARKETING_VERSION=0.5.3;'
            ),
        ]) {
            writeFileSync(project, broken);
            expect(() => run([process.execPath, check, 'check'])).toThrow(
                'marketing version'
            );
        }
        writeFileSync(project, prepared);
        expect(() => run([process.execPath, script, '0.5.2'])).toThrow(
            'Release version must increase.'
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 20_000);

test('iOS export preserves allocated versions and safely escapes manual profile names', () => {
    const root = mkdtempSync(join(tmpdir(), 'ontrack-export-test-'));
    try {
        const file = join(root, 'ExportOptions.plist');
        const script = resolve('scripts/ios-common.sh');
        const result = Bun.spawnSync(
            [
                'bash',
                '-c',
                'source "$1"; ios_write_export_options_plist "$2"',
                'fixture',
                script,
                file,
            ],
            {
                env: {
                    ...process.env,
                    IOS_ENV_FILE: join(root, 'absent'),
                    IOS_EXPORT_METHOD_VALUE: 'app-store-connect',
                    IOS_EXPORT_DESTINATION_VALUE: 'export',
                    IOS_SIGNING_STYLE_VALUE: 'manual',
                    IOS_STRIP_SWIFT_SYMBOLS_VALUE: 'true',
                    IOS_UPLOAD_SYMBOLS_VALUE: 'true',
                    IOS_APP_PROFILE: 'App & Profile',
                    IOS_WIDGET_PROFILE: 'Widget & Profile',
                },
                stdout: 'pipe',
                stderr: 'pipe',
            }
        );
        expect(result.exitCode).toBe(0);
        const parse = Bun.spawnSync(
            [
                'python3',
                '-c',
                'import json,plistlib,sys;print(json.dumps(plistlib.load(open(sys.argv[1],"rb"))))',
                file,
            ],
            { stdout: 'pipe' }
        );
        const data = JSON.parse(parse.stdout.toString());
        expect(data.manageAppVersionAndBuildNumber).toBe(false);
        expect(data.provisioningProfiles['dev.hsichen.ontrack']).toBe(
            'App & Profile'
        );
        expect(data.provisioningProfiles['dev.hsichen.ontrack.widget']).toBe(
            'Widget & Profile'
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('actual IPA app/widget versions are checked before publication', () => {
    const root = mkdtempSync(join(tmpdir(), 'ontrack-ipa-test-'));
    try {
        const file = join(root, 'fixture.ipa');
        const create = (wrongBundle: string) =>
            Bun.spawnSync([
                'python3',
                '-c',
                `import plistlib,sys,zipfile
with zipfile.ZipFile(sys.argv[1],'w') as z:
 for path,bundle in [('Payload/OnTrack.app/Info.plist','dev.hsichen.ontrack'),('Payload/OnTrack.app/PlugIns/OnTrackWidget.appex/Info.plist','dev.hsichen.ontrack.widget')]:
  z.writestr(path,plistlib.dumps(dict(CFBundleIdentifier=bundle,CFBundleShortVersionString='0.5.4' if bundle==sys.argv[2] else '0.5.3',CFBundleVersion='6')))
`,
                file,
                wrongBundle,
            ]);
        expect(create('').exitCode).toBe(0);
        const args = [
            'python3',
            'scripts/release/verify-ipa.py',
            file,
            '0.5.3',
        ];
        expect(
            Bun.spawnSync([...args, '6'], { stdout: 'pipe', stderr: 'pipe' })
                .exitCode
        ).toBe(0);
        const mismatch = Bun.spawnSync([...args, '7'], {
            stdout: 'pipe',
            stderr: 'pipe',
        });
        for (const bundle of [
            'dev.hsichen.ontrack',
            'dev.hsichen.ontrack.widget',
        ]) {
            expect(create(bundle).exitCode).toBe(0);
            const changed = Bun.spawnSync([...args, '6'], {
                stdout: 'pipe',
                stderr: 'pipe',
            });
            expect(changed.exitCode).toBe(1);
            expect(changed.stderr.toString()).toContain(
                'differs from the sealed candidate'
            );
        }
        expect(mismatch.exitCode).toBe(1);
        expect(mismatch.stderr.toString()).toContain(
            'differs from the sealed candidate'
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 20_000);

test('publication rejects Android metadata inconsistent with an otherwise intact sealed bundle', () => {
    const root = mkdtempSync(join(tmpdir(), 'ontrack-verify-all-'));
    try {
        const source = 'a'.repeat(40);
        const release = join(root, 'release');
        const worker = join(root, 'release-artifacts/worker');
        const android = join(root, 'release-artifacts/android');
        mkdirSync(join(release, 'notes'), { recursive: true });
        cpSync('release/config.json', join(release, 'config.json'));
        for (const locale of ['zh-TW', 'en-US'])
            writeFileSync(join(release, 'notes', locale + '.txt'), 'Reviewed');
        writeFileSync(
            join(release, 'candidate.json'),
            JSON.stringify({
                schemaVersion: 1,
                version: '1.2.3',
                platforms: ['worker', 'android'],
                previousSha: source,
                changesThroughSha: source,
            })
        );
        for (const dir of [worker, android])
            cpSync(release, dir, { recursive: true });
        for (const path of ['bundle/index.js', 'assets/index.html']) {
            mkdirSync(dirname(join(worker, path)), { recursive: true });
            writeFileSync(join(worker, path), 'fixture');
        }
        seal(worker, 'worker', source, '0');
        writeFileSync(join(android, 'app-release.aab'), 'bundle');
        const run = (versionName: string) => {
            writeFileSync(
                join(android, 'release-manifest.json'),
                JSON.stringify({
                    versionName,
                    versionCode: 17,
                    commit: source,
                    webBuild: { showcase: false },
                    sha256: createHash('sha256').update('bundle').digest('hex'),
                })
            );
            seal(android, 'android', source, '17');
            return Bun.spawnSync(
                [process.execPath, resolve('scripts/release/verify-all.ts')],
                {
                    cwd: root,
                    env: { RELEASE_SOURCE_SHA: source },
                    stdout: 'pipe',
                    stderr: 'pipe',
                }
            );
        };
        expect(run('1.2.3').exitCode).toBe(0);
        const mismatch = run('1.2.4');
        expect(mismatch.exitCode).toBe(1);
        expect(mismatch.stderr.toString()).toContain(
            'Android bundle provenance mismatch'
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
