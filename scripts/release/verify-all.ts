import { readFileSync } from 'node:fs';

import { command, output, readCandidate, verify } from './core';
import { required } from './stores';

const candidate = readCandidate();
const sha = required('RELEASE_SOURCE_SHA');
for (const platform of candidate.platforms) {
    const directory = `release-artifacts/${platform}`;
    const manifest = verify(directory, platform, sha);
    if (
        readFileSync(`${directory}/candidate.json`, 'utf8') !==
        readFileSync('release/candidate.json', 'utf8')
    )
        throw new Error('Artifact does not use the reviewed release manifest.');
    if (platform === 'ios') {
        command([
            'python3',
            'scripts/release/verify-ipa.py',
            `${directory}/OnTrack.ipa`,
            manifest.version,
            manifest.buildNumber,
        ]);
    }
    if (platform === 'android') {
        const bundle = JSON.parse(
            readFileSync(`${directory}/release-manifest.json`, 'utf8')
        );
        if (
            bundle.commit !== sha ||
            bundle.versionName !== manifest.version ||
            String(bundle.versionCode) !== manifest.buildNumber ||
            bundle.sha256 !== manifest.files['app-release.aab'] ||
            bundle.webBuild?.showcase !== false
        )
            throw new Error('Android bundle provenance mismatch.');
    }
    if (
        platform === 'worker' &&
        (!manifest.files['bundle/index.js'] ||
            !manifest.files['assets/index.html'])
    )
        throw new Error('Worker or web assets are missing.');
}
for (const platform of ['ios', 'android'])
    output(
        platform,
        String(candidate.platforms.includes(platform as 'ios' | 'android'))
    );
