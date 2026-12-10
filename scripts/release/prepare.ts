import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { assertVersion, command, config, type Candidate } from './core';

export function releaseNotes(
    commits: string[],
    locale: string,
    fragments: Record<string, Record<string, string>>
) {
    return commits
        .filter((line) =>
            /^(feat|fix)(\((?!ci\b|release\b)[^)]*\))?!?:/.test(line)
        )
        .map((line) => {
            const number = line.match(/\(#(\d+)\)$/)?.[1];
            return `- ${(number && fragments[number]?.[locale]) || (locale === 'en-US' ? line : `TODO: translate ${line}`)}`;
        })
        .join('\n');
}
if (import.meta.main) {
    const tags = command([
        'git',
        'tag',
        '--list',
        'release/v*',
        '--sort=-version:refname',
    ])
        .split('\n')
        .filter(Boolean);
    const tag = tags[0];
    const previousVersion = tag
        ? tag.slice('release/v'.length)
        : config.bootstrap.version;
    const previousSha = tag
        ? command(['git', 'rev-parse', `${tag}^{commit}`])
        : config.bootstrap.sourceSha;
    command(['git', 'merge-base', '--is-ancestor', previousSha, 'HEAD']);
    const version = assertVersion(
        process.argv[2] ||
            previousVersion.replace(/\d+$/, (n) => String(Number(n) + 1))
    );
    const previousParts = assertVersion(previousVersion).split('.').map(Number);
    const nextParts = version.split('.').map(Number);
    const difference = nextParts.findIndex((n, i) => n !== previousParts[i]);
    if (difference < 0 || nextParts[difference] < previousParts[difference]) {
        throw new Error('Release version must increase.');
    }
    const platforms = process.argv[3] || 'ios';
    if (!['ios', 'android', 'both'].includes(platforms))
        throw new Error('Choose ios, android or both.');
    const commits = command([
        'git',
        'log',
        '--first-parent',
        '--format=%s',
        `${previousSha}..HEAD`,
    ])
        .split('\n')
        .filter(Boolean);
    const fragments: Record<string, Record<string, string>> = {};
    for (const line of commits) {
        const id = line.match(/\(#(\d+)\)$/)?.[1];
        if (id && existsSync(`release/changes/${id}.json`))
            fragments[id] = JSON.parse(
                readFileSync(`release/changes/${id}.json`, 'utf8')
            );
    }
    const candidate: Candidate = {
        schemaVersion: 1,
        version,
        previousVersion,
        previousSha,
        changesThroughSha: command(['git', 'rev-parse', 'HEAD']),
        platforms:
            platforms === 'both'
                ? ['worker', 'ios', 'android']
                : ['worker', platforms as 'ios' | 'android'],
    };
    mkdirSync('release/notes', { recursive: true });
    writeFileSync(
        'release/candidate.json',
        JSON.stringify(candidate, null, 4) + '\n'
    );
    for (const locale of config.locales) {
        const text = releaseNotes(commits, locale, fragments);
        writeFileSync(
            `release/notes/${locale}.txt`,
            (text || `TODO: write ${locale} release notes`) + '\n'
        );
    }
    writeFileSync(
        'release/changes.md',
        `Changes since ${previousVersion} (${previousSha})\n\n${commits.map((c) => `- ${c}`).join('\n')}\n`
    );
    const project = 'apps/ios/OnTrack.xcodeproj/project.pbxproj';
    if (candidate.platforms.includes('ios'))
        writeFileSync(
            project,
            readFileSync(project, 'utf8').replace(
                /MARKETING_VERSION = [^;]+;/g,
                `MARKETING_VERSION = ${version};`
            )
        );
    console.log(
        `Prepared ${version}; review release/notes before merging the release PR.`
    );
}
