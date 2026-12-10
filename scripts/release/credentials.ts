import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { required } from './stores';

const directory = join(required('RUNNER_TEMP'), 'ontrack-release-credentials');
mkdirSync(directory, { recursive: true, mode: 0o700 });
const envFile = required('GITHUB_ENV');
function save(name: string, content: string | Buffer, variable: string) {
    const path = join(directory, name);
    writeFileSync(path, content, { mode: 0o600 });
    writeFileSync(envFile, `${variable}=${path}\n`, { flag: 'a' });
}
switch (process.argv[2]) {
    case 'apple': {
        const kid = required('ASC_KEY_ID');
        if (!/^[A-Z0-9]+$/.test(kid)) throw new Error('Invalid Apple key ID.');
        required('ASC_ISSUER_ID');
        save(`AuthKey_${kid}.p8`, required('ASC_PRIVATE_KEY'), 'ASC_KEY_PATH');
        break;
    }
    case 'android': {
        required('ANDROID_KEYSTORE_PASSWORD');
        required('ANDROID_KEY_ALIAS');
        required('ANDROID_KEY_PASSWORD');
        const raw = required('ANDROID_KEYSTORE_BASE64').replace(/\s/g, '');
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))
            throw new Error('Invalid keystore encoding.');
        save('upload.jks', Buffer.from(raw, 'base64'), 'ANDROID_KEYSTORE_PATH');
        save(
            'play.json',
            required('PLAY_SERVICE_ACCOUNT'),
            'PLAY_SERVICE_ACCOUNT_JSON'
        );
        required('PLAY_BILLING_PUBLIC_KEY');
        break;
    }
    case 'play':
        save(
            'play.json',
            required('PLAY_SERVICE_ACCOUNT'),
            'PLAY_SERVICE_ACCOUNT_JSON'
        );
        break;
    default:
        throw new Error('Choose apple, android or play credentials.');
}
