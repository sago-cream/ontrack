import { command, readCandidate } from './core';

const repo =
    process.env.GITHUB_REPOSITORY ||
    command([
        'gh',
        'repo',
        'view',
        '--json',
        'nameWithOwner',
        '--jq',
        '.nameWithOwner',
    ]);
let platforms = ['worker', 'ios'];
try {
    platforms = readCandidate().platforms;
} catch {
    /* Before the first preparation, iOS is the default. */
}
const requirements: Record<string, { secrets: string[]; variables: string[] }> =
    {
        Production: {
            secrets: ['CLOUDFLARE_API_TOKEN', 'WORKER_PRODUCTION_CONFIG'],
            variables: [],
        },
    };
if (platforms.includes('ios')) {
    requirements['app-store'] = {
        secrets: [
            'APPLE_TEAM_ID',
            'ASC_KEY_ID',
            'ASC_ISSUER_ID',
            'ASC_PRIVATE_KEY',
            'IOS_CERTIFICATE_BASE64',
            'IOS_CERTIFICATE_PASSWORD',
            'IOS_PROFILES_BASE64',
        ],
        variables: ['TESTFLIGHT_INTERNAL_GROUP_ID'],
    };
    requirements.Production.secrets.push(
        'ASC_KEY_ID',
        'ASC_ISSUER_ID',
        'ASC_PRIVATE_KEY'
    );
}
if (platforms.includes('android')) {
    requirements['google-play'] = {
        secrets: [
            'ANDROID_KEYSTORE_BASE64',
            'ANDROID_KEYSTORE_PASSWORD',
            'ANDROID_KEY_ALIAS',
            'ANDROID_KEY_PASSWORD',
            'PLAY_SERVICE_ACCOUNT_JSON',
        ],
        variables: ['PLAY_BILLING_PUBLIC_KEY'],
    };
    requirements.Production.secrets.push('PLAY_SERVICE_ACCOUNT_JSON');
}
let missing = false;
for (const [environment, requirement] of Object.entries(requirements)) {
    for (const [kind, names] of [
        ['secrets', requirement.secrets],
        ['variables', requirement.variables],
    ] as const) {
        let present: string[] = [];
        try {
            const result = JSON.parse(
                command([
                    'gh',
                    'api',
                    `repos/${repo}/environments/${environment}/${kind}`,
                ])
            );
            present = (result[kind] || []).map((v: { name: string }) => v.name);
        } catch {
            /* A missing environment is reported as missing configuration. */
        }
        const absent = names.filter((n) => !present.includes(n));
        if (absent.length) {
            missing = true;
            console.log(
                `${environment}: missing ${kind}: ${absent.join(', ')}`
            );
        }
    }
}
const production = JSON.parse(
    command(['gh', 'api', `repos/${repo}/environments/Production`])
);
if (
    !production.protection_rules?.some(
        (r: { type: string }) => r.type === 'required_reviewers'
    )
) {
    missing = true;
    console.log(
        'Production: configure a required reviewer for the publication approval.'
    );
}
console.log(
    missing
        ? 'Account setup is incomplete; no credential values were read.'
        : 'Release secret names and Production approval are configured. Run a candidate to verify account access.'
);
if (missing) process.exitCode = 1;
