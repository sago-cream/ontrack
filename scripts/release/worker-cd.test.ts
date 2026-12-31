import { execFileSync } from 'node:child_process';
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';

import { deploymentTransaction } from './worker';
import {
    archive,
    pendingWorkerChanges,
    trustedRun,
    validateTarget,
    workerAction,
} from './worker-cd';

const repo = 'owner/ontrack';
const active = 'a'.repeat(40),
    next = 'b'.repeat(40);
const run = {
    id: 123,
    head_repository: { full_name: repo },
    head_branch: 'main',
    head_sha: active,
    path: '.github/workflows/worker-cd.yml',
    event: 'workflow_run',
    conclusion: 'success',
};
test('only successful same-repository main archives for the live SHA supply assets', () => {
    expect(archive(run, active, repo)).toBe('worker-cd-123-*');
    expect(
        archive(
            {
                ...run,
                path: '.github/workflows/release-candidate.yml',
                event: 'push',
            },
            active,
            repo
        )
    ).toBe('ontrack-worker-123');
    for (const change of [
        { head_repository: null },
        { head_repository: { full_name: 'fork/ontrack' } },
        { head_branch: 'test' },
        { head_sha: next },
        { event: 'pull_request' },
        { path: '.github/workflows/checks.yml' },
        { conclusion: 'cancelled' },
    ])
        expect(archive({ ...run, ...change }, active, repo)).toBeUndefined();
});
test('manual dispatch still requires successful main push checks', () => {
    const checks = {
        ...run,
        path: '.github/workflows/checks.yml',
        event: 'push',
    };
    const accepted = (r: typeof checks) =>
        trustedRun(r, active, repo, 'checks', ['push']);
    expect(accepted(checks)).toBe(true);
    for (const change of [
        { event: 'workflow_dispatch' },
        { head_sha: next },
        { conclusion: 'failure' },
    ])
        expect(accepted({ ...checks, ...change })).toBe(false);
});
test('worker-only deployment requires the production domain and assets binding', () => {
    const cfg = {
        name: 'ontrack-dev',
        assets: { binding: 'ASSETS' },
        routes: [{ pattern: 'ontrack.hsichen.dev', custom_domain: true }],
    };
    validateTarget(cfg);
    for (const change of [
        { name: 'other' },
        { assets: undefined },
        { routes: [...cfg.routes, ...cfg.routes] },
        { routes: [{ pattern: 'example.com', custom_domain: true }] },
    ])
        expect(() => validateTarget({ ...cfg, ...change })).toThrow('target');
});
test('duplicate runs verify only and changed live revisions stop before writes', async () => {
    const bindings = (text: string) => [
        { name: 'RELEASE_SHA', type: 'plain_text', text },
    ];
    expect(workerAction(bindings(next), next, active)).toBe('verify');
    expect(workerAction(bindings(active), next, active)).toBe('deploy');
    expect(() => workerAction([], next, active)).toThrow('Missing');
    const operations: string[] = [];
    await expect(
        deploymentTransaction(
            (op) => {
                operations.push(op);
                if (op === 'dry-run')
                    workerAction(bindings('c'.repeat(40)), next, active);
            },
            async () => {}
        )
    ).rejects.toThrow('changed');
    expect(operations).toEqual(['dry-run']);
});
test('CD shares production serialization without publication or mobile permissions', () => {
    const workflow = (name: string) =>
        readFileSync(`.github/workflows/${name}.yml`, 'utf8');
    const cd = workflow('worker-cd');
    for (const file of [cd, workflow('release-publish')]) {
        expect(file).toContain('group: ontrack-release');
        expect(file).toContain('cancel-in-progress: false');
        expect(file).toContain('environment: Production');
    }
    expect(cd).toContain('artifact-ids: ${{ needs.package.outputs.artifact }}');
    expect(cd).not.toMatch(
        /: write|submit-ios|promote-android|testflight|ASC_|PLAY_SERVICE/
    );
});

test('a docs push picks up a superseded Worker change only while it is pending', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ontrack-worker-cd-'));
    const run = ([program, ...args]: string[]) =>
        execFileSync(program, args, { cwd, encoding: 'utf8' }).trim();
    const commit = (path: string, content: string) => {
        writeFileSync(join(cwd, path), content);
        run(['git', 'add', path]);
        run([
            'git',
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=test@example.org',
            'commit',
            '--no-gpg-sign',
            '-qm',
            content,
        ]);
        return run(['git', 'rev-parse', 'HEAD']);
    };
    try {
        run(['git', 'init', '-q']);
        mkdirSync(join(cwd, 'apps/worker/src'), { recursive: true });
        const original = commit('apps/worker/src/index.ts', 'original');
        const worker = commit('apps/worker/src/index.ts', 'changed');
        const docs = commit('README.md', 'docs');
        expect(pendingWorkerChanges(original, docs, run)).toBe(true);
        expect(pendingWorkerChanges(worker, docs, run)).toBe(false);
        const reverted = commit('apps/worker/src/index.ts', 'original');
        expect(pendingWorkerChanges(original, reverted, run)).toBe(false);
        expect(() => pendingWorkerChanges(docs, worker, run)).toThrow();
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
});
