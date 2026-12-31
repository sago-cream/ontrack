import { appendFileSync, renameSync } from 'node:fs';

import { command, config, output, verify } from './core';
import { smoke } from './smoke';

interface Run {
    id: number;
    event: string;
    path: string;
    head_sha: string;
    head_branch: string;
    conclusion: string;
    head_repository: { full_name: string } | null;
}

export function trustedRun(
    run: Run,
    sha: string,
    repo: string,
    workflow: string,
    events: string[]
) {
    return (
        run.head_sha === sha &&
        run.head_branch === 'main' &&
        run.head_repository?.full_name === repo &&
        run.path === `.github/workflows/${workflow}.yml` &&
        events.includes(run.event) &&
        run.conclusion === 'success'
    );
}

export function checkedMain(sha: string) {
    const repo = process.env.GITHUB_REPOSITORY!;
    const latest = command([
        'gh',
        'api',
        `repos/${repo}/commits/main`,
        '--jq',
        '.sha',
    ]);
    if (
        latest !== sha ||
        process.env.GITHUB_SHA !== sha ||
        process.env.GITHUB_REF !== 'refs/heads/main'
    )
        throw new Error('Worker CD requires the current main revision.');
    if (!runs(sha).some((r) => trustedRun(r, sha, repo, 'checks', ['push'])))
        throw new Error('Main App checks have not passed for this revision.');
}

function runs(sha: string): Run[] {
    return JSON.parse(
        command([
            'gh',
            'api',
            `repos/${process.env.GITHUB_REPOSITORY}/actions/runs?branch=main&head_sha=${sha}&per_page=100`,
        ])
    ).workflow_runs;
}

export function archive(run: Run, sha: string, repo: string) {
    if (
        trustedRun(run, sha, repo, 'release-candidate', [
            'push',
            'workflow_dispatch',
        ])
    )
        return `ontrack-worker-${run.id}`;
    if (
        trustedRun(run, sha, repo, 'worker-cd', [
            'workflow_run',
            'workflow_dispatch',
        ])
    )
        return `worker-cd-${run.id}-*`;
}

// A later push can supersede the checks for a Worker change. Compare the
// complete pending range even if the newest commit only changed documentation.
export function pendingWorkerChanges(
    active: string,
    sha: string,
    run = command
) {
    run(['git', 'merge-base', '--is-ancestor', active, sha]);
    return Boolean(
        run([
            'git',
            'diff',
            '--name-only',
            active,
            sha,
            '--',
            'apps/worker/src',
        ])
    );
}

async function plan() {
    const sha = command(['git', 'rev-parse', 'HEAD']);
    checkedMain(sha);
    const response = await fetch(config.origin + '/api/version', {
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
    });
    const active = ((await response.json()) as { sourceSha: string }).sourceSha;
    if (!response.ok || !/^[a-f0-9]{40}$/.test(active))
        throw new Error('Unknown production revision.');
    if (active === sha) return smoke(sha);
    if (!pendingWorkerChanges(active, sha)) {
        console.log('No pending Worker changes.');
        return;
    }
    for (const run of runs(active)) {
        const pattern = archive(run, active, process.env.GITHUB_REPOSITORY!);
        if (!pattern) continue;
        const artifacts: { name: string; expired: boolean }[] = JSON.parse(
            command([
                'gh',
                'api',
                `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${run.id}/artifacts`,
            ])
        ).artifacts;
        const artifact = artifacts.find(
            (a) =>
                !a.expired &&
                (a.name === pattern ||
                    (pattern.endsWith('*') &&
                        a.name.startsWith(pattern.slice(0, -1))))
        );
        if (!artifact) continue;
        command([
            'gh',
            'run',
            'download',
            String(run.id),
            '-n',
            artifact.name,
            '-D',
            'active-worker',
        ]);
        verify('active-worker', 'worker', active);
        renameSync('active-worker/assets', 'apps/web/out');
        const summary = process.env.GITHUB_STEP_SUMMARY;
        if (summary)
            appendFileSync(
                summary,
                `Worker source: \`${sha}\`\n\nActive source: \`${active}\` (assets from run ${run.id})\n`
            );
        output('active', active);
        return;
    }
    throw new Error('No sealed Worker archive for the active main revision.');
}
if (import.meta.main) await plan();

export function validateTarget(cfg: {
    name: string;
    routes: { pattern: string; custom_domain?: boolean }[];
    assets?: { binding: string };
}) {
    if (
        config.origin !== 'https://ontrack.hsichen.dev' ||
        cfg.name !== 'ontrack-dev' ||
        cfg.assets?.binding !== 'ASSETS' ||
        cfg.routes.length !== 1 ||
        cfg.routes[0].pattern !== 'ontrack.hsichen.dev' ||
        cfg.routes[0].custom_domain !== true
    )
        throw new Error(
            'Unexpected production Worker, domain or assets target.'
        );
}

export function workerAction(
    bindings: { name: string; type: string; text?: unknown }[],
    source: string,
    expected: string
) {
    const active = bindings.find(
        (b) => b.name === 'RELEASE_SHA' && b.type === 'plain_text'
    )?.text;
    if (typeof active !== 'string' || !/^[a-f0-9]{40}$/.test(active))
        throw new Error('Missing active Worker revision.');
    if (active === source) return 'verify';
    if (active !== expected)
        throw new Error(
            'Production changed after packaging. Dispatch Worker CD again on main.'
        );
    return 'deploy';
}
