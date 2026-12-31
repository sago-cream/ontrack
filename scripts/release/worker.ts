import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { command, verify } from './core';
import { smoke } from './smoke';
import { required } from './stores';
import { checkedMain, validateTarget, workerAction } from './worker-cd';

interface Binding {
    name: string;
    type: string;
    [key: string]: unknown;
}
const canonical = (value: Record<string, unknown>) =>
    JSON.stringify(
        Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    );
export function bindingsPreserved(before: Binding[], after: Binding[]) {
    return before.every((b) =>
        after.some(
            (a) =>
                a.name === b.name &&
                a.type === b.type &&
                (['plain_text', 'json', 'secret_text'].includes(b.type) ||
                    canonical(a) === canonical(b))
        )
    );
}
export async function deploymentTransaction(
    run: (operation: 'dry-run' | 'deploy' | 'rollback') => void | Promise<void>,
    check: () => Promise<void>
) {
    await run('dry-run');
    try {
        await run('deploy');
        await check();
    } catch (error) {
        await run('rollback');
        throw error;
    }
}
interface Deployment {
    versions: { version_id: string; percentage: number }[];
}
export function assertWorkerOrder(
    bindings: Binding[],
    sourceSha: string,
    compare: (current: string, candidate: string) => string
) {
    const active = bindings.find((b) => b.name === 'RELEASE_SHA');
    const current = active?.text;
    if (
        active?.type !== 'plain_text' ||
        typeof current !== 'string' ||
        !/^[0-9a-f]{40}$/.test(current) ||
        !/^[0-9a-f]{40}$/.test(sourceSha)
    )
        throw new Error('Cannot verify the active Worker revision.');
    if (current !== sourceSha && compare(current, sourceSha) !== 'ahead')
        throw new Error(
            'Worker candidate must descend from the active revision.'
        );
}

export async function deployWorker(
    directory: string,
    sourceSha: string,
    expectedActive?: string
) {
    verify(directory, 'worker', sourceSha);
    const cfg = JSON.parse(required('WORKER_PRODUCTION_CONFIG'));
    if (
        !cfg.account_id ||
        !cfg.name ||
        !cfg.d1_databases?.some(
            (d: { binding: string }) => d.binding === 'DB'
        ) ||
        !cfg.routes?.length
    )
        throw new Error(
            'Production config must be complete, strict JSON with the existing routes and D1 binding.'
        );
    if (expectedActive !== undefined) validateTarget(cfg);
    const token = required('CLOUDFLARE_API_TOKEN');
    const api = async <T>(path: string): Promise<T> => {
        let response: Response;
        try {
            response = await fetch(
                `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfg.account_id)}/workers/scripts/${encodeURIComponent(cfg.name)}${path}`,
                {
                    headers: { Authorization: `Bearer ${token}` },
                    signal: AbortSignal.timeout(30000),
                    redirect: 'error',
                }
            );
        } catch {
            throw new Error('Cloudflare inspection connection failed.');
        }
        const data = (await response.json()) as { success: boolean; result: T };
        if (!response.ok || !data.success)
            throw new Error(
                `Cloudflare inspection failed (HTTP ${response.status}).`
            );
        return data.result;
    };
    const before = await api<{ deployments: Deployment[] }>('/deployments');
    const versions = before.deployments[0]?.versions;
    if (!versions || versions.length !== 1 || versions[0].percentage !== 100)
        throw new Error(
            'Automatic deployment requires one active Worker version for rollback.'
        );
    const rollback = versions[0].version_id;
    const priorBindings = (await api<{ bindings: Binding[] }>('/settings'))
        .bindings;
    assertWorkerOrder(priorBindings, sourceSha, (current, candidate) =>
        command([
            'gh',
            'api',
            `repos/${required('GITHUB_REPOSITORY')}/compare/${current}...${candidate}`,
            '--jq',
            '.status',
        ])
    );
    if (expectedActive !== undefined) {
        checkedMain(sourceSha);
        if (
            workerAction(priorBindings, sourceSha, expectedActive) === 'verify'
        ) {
            console.log('Source already active. Verifying without deployment.');
            return smoke(sourceSha);
        }
    }
    const priorSecrets = await api<{ name: string }[]>('/secrets');
    for (const binding of priorBindings) {
        if (['plain_text', 'json', 'secret_text'].includes(binding.type))
            continue;
        if (binding.type === 'assets' && cfg.assets?.binding === binding.name)
            continue;
        if (
            binding.type === 'd1' &&
            cfg.d1_databases.some(
                (db: { binding: string; database_id: string }) =>
                    db.binding === binding.name && db.database_id === binding.id
            )
        )
            continue;
        throw new Error(
            'Production config does not preserve the existing resource bindings. Update the private config/adapter before deploying.'
        );
    }
    const temp = mkdtempSync(join(tmpdir(), 'ontrack-deploy-'));
    const configPath = join(temp, 'production.json');
    const logPath = join(temp, 'wrangler.log');
    cfg.main = resolve(directory, 'bundle/index.js');
    cfg.assets = { ...cfg.assets, directory: resolve(directory, 'assets') };
    cfg.keep_vars = true;
    cfg.vars = { ...cfg.vars, RELEASE_SHA: sourceSha };
    // Relative migration paths must still refer to the repository, not the temporary config.
    for (const db of cfg.d1_databases)
        db.migrations_dir = resolve(
            'apps/worker',
            db.migrations_dir || 'd1/migrations'
        );
    delete cfg.$schema;
    writeFileSync(configPath, JSON.stringify(cfg), { mode: 0o600 });
    const run = (args: string[]) => {
        const r = Bun.spawnSync(
            ['bunx', 'wrangler', ...args, '--config', configPath],
            { stdout: 'pipe', stderr: 'pipe' }
        );
        writeFileSync(logPath, Buffer.concat([r.stdout, r.stderr]), {
            mode: 0o600,
        });
        if (r.exitCode !== 0)
            throw new Error(
                'Wrangler failed; credentials and infrastructure details are omitted from the release log.'
            );
    };
    const record = { sourceSha, rollbackVersion: rollback, status: 'prepared' };
    const recordPath = process.env.GITHUB_STEP_SUMMARY;
    if (recordPath)
        writeFileSync(
            recordPath,
            `Worker rollback version: \`${rollback}\`\n\n`,
            { flag: 'a' }
        );
    console.log(`Recorded rollback version ${rollback}.`);
    try {
        await deploymentTransaction(
            async (operation) => {
                if (operation === 'dry-run') {
                    run(['deploy', '--dry-run', '--no-bundle']);
                    if (expectedActive !== undefined) {
                        checkedMain(sourceSha);
                        const settings = await api<{ bindings: Binding[] }>(
                            '/settings'
                        );
                        if (
                            workerAction(
                                settings.bindings,
                                sourceSha,
                                expectedActive
                            ) !== 'deploy'
                        )
                            throw new Error('Worker changed during dry run.');
                    }
                    const active = (
                        await api<{ deployments: Deployment[] }>('/deployments')
                    ).deployments[0]?.versions;
                    if (
                        active?.length !== 1 ||
                        active[0].version_id !== rollback ||
                        active[0].percentage !== 100
                    )
                        throw new Error(
                            'Worker changed during verification. Recheck the active revision.'
                        );
                }
                if (operation === 'deploy')
                    run(['deploy', '--no-bundle', '--message', sourceSha]);
                if (operation === 'rollback') {
                    run(['rollback', rollback, '--yes']);
                    const restored = await api<{ deployments: Deployment[] }>(
                        '/deployments'
                    );
                    if (
                        restored.deployments[0]?.versions?.length !== 1 ||
                        restored.deployments[0].versions[0].version_id !==
                            rollback
                    )
                        throw new Error(
                            `Rollback verification failed. Restore version ${rollback} manually.`
                        );
                    record.status = 'rolled-back';
                    console.log(`Restored Worker version ${rollback}.`);
                }
            },
            async () => {
                const afterBindings = (
                    await api<{ bindings: Binding[] }>('/settings')
                ).bindings;
                const afterSecrets = await api<{ name: string }[]>('/secrets');
                if (
                    !bindingsPreserved(priorBindings, afterBindings) ||
                    priorSecrets.some(
                        (s) => !afterSecrets.some((a) => a.name === s.name)
                    )
                )
                    throw new Error(
                        'Worker bindings or secrets changed unexpectedly.'
                    );
                await smoke(sourceSha);
            }
        );
        record.status = 'verified';
        console.log(`Worker ${sourceSha} deployed and verified.`);
    } finally {
        if (recordPath)
            writeFileSync(
                recordPath,
                `Worker result: ${record.status}; source \`${sourceSha}\`.\n`,
                { flag: 'a' }
            );
        rmSync(temp, { recursive: true, force: true });
    }
}
