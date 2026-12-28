import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'bun:test';

import { seal, verify } from './core';
import { retryNumber } from './ios-upload';

function duplicate(number: string) {
    return {
        code: -19232,
        userInfo: {
            'previousBundleVersion': number,
            'iris-code': 'ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE',
            'NSUnderlyingError':
                'Error Domain=IrisAPI Code=-19241 UserInfo={status=409, source={\n pointer = "/data/attributes/cfBundleVersion";\n}, code=ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE, title=Duplicate}',
        },
    };
}
const failure = (...errors: unknown[]) =>
    JSON.stringify({ 'product-errors': errors });
const rejection = failure(duplicate('44'));

test('only an isolated duplicate of the attempted CFBundleVersion permits +1', () => {
    expect(retryNumber(1, rejection, '', '44', true)).toBe('45');
    const withMeta = rejection.replace(
        'title=Duplicate',
        'title=Duplicate, meta={previousBundleVersion = 44;}'
    );
    expect(retryNumber(1, withMeta, '', '44', true)).toBe('45');
    expect(retryNumber(0, rejection, '', '44', true)).toBeUndefined();
    for (const response of [
        rejection.replace(
            'title=Duplicate',
            'previousBundleVersion=43, title=Duplicate'
        ),
        'timeout',
        '{}',
        failure({ code: 503 }),
        failure(duplicate('44'), { code: 503 }),
        failure(duplicate('43')),
        rejection.replace(
            '"previousBundleVersion"',
            '"NSMultipleUnderlyingErrors":["timeout"],"previousBundleVersion"'
        ),
        rejection.replace(
            '"iris-code":"ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE"',
            '"iris-code":"TRANSIENT"'
        ),
        rejection.replace('cfBundleVersion', 'cfBundleShortVersionString'),
        rejection.replace('DUPLICATE', 'INVALID'),
        rejection.replace('-19232', '-1'),
        rejection.replace('409', '503'),
        rejection.replace('status=409', 'status=503, status=409'),
        rejection.replace('code=ENTITY', 'code=OTHER, code=ENTITY'),
        rejection.replace('pointer =', 'pointer = other; pointer ='),
        rejection.replace(
            'title=Duplicate',
            'title=Duplicate} Error Domain=Network Code=-1 UserInfo={timeout'
        ),
        rejection.replace(
            'title=Duplicate',
            'title=Duplicate, meta={previousBundleVersion = 43;}'
        ),
    ]) {
        expect(() => retryNumber(1, response, '', '44', true)).toThrow();
    }
    expect(() => retryNumber(1, rejection, 'timeout', '44', true)).toThrow();
    expect(() => retryNumber(1, rejection, '', '44', false)).toThrow();
    expect(() =>
        retryNumber(1, failure(duplicate('2100000000')), '', '2100000000', true)
    ).toThrow('limit');
});

test('sealed replacement controls the second upload and cannot request a third', () => {
    const root = mkdtempSync(join(tmpdir(), 'ios-upload-'));
    const sha = 'a'.repeat(40);
    const dir = join(root, 'ios');
    try {
        mkdirSync(join(root, 'scripts'));
        cpSync('release', join(root, 'release'), { recursive: true });
        cpSync('release/notes', join(dir, 'notes'), { recursive: true });
        const candidate = JSON.parse(
            readFileSync('release/candidate.json', 'utf8')
        );
        candidate.platforms = ['worker', 'ios'];
        writeFileSync(join(dir, 'candidate.json'), JSON.stringify(candidate));
        writeFileSync(
            join(root, 'scripts/ios-upload.sh'),
            'cat "$IOS_IPA_PATH" >> calls\necho "$RESPONSE"\nexit "$STATUS"\n'
        );
        const build = (n: string) => {
            writeFileSync(join(dir, 'OnTrack.ipa'), n + '\n');
            writeFileSync(join(dir, 'dSYMs.zip'), n);
            return seal(dir, 'ios', sha, n);
        };
        const run = (response: string, status = '1') =>
            Bun.spawnSync(
                [
                    process.execPath,
                    resolve('scripts/release/cli.ts'),
                    'upload-ios',
                    'ios',
                    dir,
                ],
                {
                    cwd: root,
                    env: {
                        PATH: process.env.PATH,
                        RELEASE_SOURCE_SHA: sha,
                        ORIGINAL_IOS_BUILD: '44',
                        ALLOW_DUPLICATE_REBUILD: 'true',
                        RESPONSE: response,
                        STATUS: status,
                    },
                    stdout: 'pipe',
                    stderr: 'pipe',
                }
            );
        const first = build('44');
        const result = run(rejection);
        expect(result.exitCode).toBe(0);
        expect(result.stdout.toString().trim()).toBe('retry=45');
        const second = build('45');
        expect(verify(dir, 'ios', sha)).toEqual(second);
        expect(second.files['dSYMs.zip']).not.toEqual(first.files['dSYMs.zip']);
        expect(run(failure(duplicate('45'))).exitCode).not.toBe(0);
        expect(readFileSync(join(root, 'calls'), 'utf8')).toBe('44\n45\n');
        const success = run('{}', '0');
        expect(success.exitCode).toBe(0);
        expect(success.stdout.toString()).toBe('');
        writeFileSync(join(dir, 'OnTrack.ipa'), 'tampered');
        expect(run('{}', '0').exitCode).not.toBe(0);
        expect(readFileSync(join(root, 'calls'), 'utf8')).toBe('44\n45\n45\n');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
