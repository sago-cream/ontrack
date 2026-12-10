#!/usr/bin/env bash
set -euo pipefail

# Only the hosted runner uses this temporary keychain. Local release scripts keep their signing setup.
: "${RUNNER_TEMP:?Run this helper on the release runner.}"
signing_dir="$RUNNER_TEMP/ontrack-signing"
keychain="$signing_dir/signing.keychain-db"
if [[ "${1:-}" == cleanup ]]; then
    if [[ -f "$signing_dir/search-list" ]]; then
        python3 - "$signing_dir/search-list" <<'PY'
import json, subprocess, sys
subprocess.run(['security','list-keychains','-d','user','-s',*json.load(open(sys.argv[1]))], check=True)
PY
    fi
    security delete-keychain "$keychain" >/dev/null 2>&1 || true
    python3 - "$signing_dir" <<'PY'
from pathlib import Path
import json, sys
p=Path(sys.argv[1])/'installed-profiles.json'
for name in json.loads(p.read_text()) if p.exists() else []:
    Path(name).unlink(missing_ok=True)
PY
    rm -rf "$signing_dir"
    exit
fi
: "${IOS_CERTIFICATE_BASE64:?Missing IOS_CERTIFICATE_BASE64.}"
: "${IOS_CERTIFICATE_PASSWORD:?Missing IOS_CERTIFICATE_PASSWORD.}"
: "${IOS_PROFILES_BASE64:?Missing IOS_PROFILES_BASE64.}"
: "${ASC_PRIVATE_KEY:?Missing ASC_PRIVATE_KEY.}"
: "${ASC_KEY_ID:?Missing ASC_KEY_ID.}"
: "${APPLE_TEAM_ID:?Missing APPLE_TEAM_ID.}"
mkdir -m 700 -p "$signing_dir"
python3 - "$signing_dir" <<'PY'
import base64, datetime, io, json, os, pathlib, plistlib, shlex, subprocess, sys, zipfile
p=pathlib.Path(sys.argv[1]); env=os.environ
def write(name, data):
    f=p/name; f.write_bytes(data); f.chmod(0o600); return f
write('certificate.p12',base64.b64decode(''.join(env['IOS_CERTIFICATE_BASE64'].split()),validate=True))
key=write('AuthKey_'+env['ASC_KEY_ID']+'.p8', env['ASC_PRIVATE_KEY'].encode())
search=shlex.split(subprocess.check_output(['security','list-keychains','-d','user'],text=True))
write('search-list',json.dumps(search).encode())
profiles=zipfile.ZipFile(io.BytesIO(base64.b64decode(''.join(env['IOS_PROFILES_BASE64'].split()),validate=True)))
installed=[]
with open(env['GITHUB_ENV'],'a') as out:
    out.write('ASC_KEY_PATH='+str(key)+'\n')
    out.write('API_PRIVATE_KEYS_DIR='+str(p)+'\n')
    out.write('IOS_SIGNING_STYLE=manual\nIOS_ALLOW_PROVISIONING_UPDATES=0\n')
    for name,bundle,variable in [('app','dev.hsichen.ontrack','IOS_APP_PROFILE'),('widget','dev.hsichen.ontrack.widget','IOS_WIDGET_PROFILE')]:
        raw=profiles.read(name+'.mobileprovision'); file=write(name+'.mobileprovision',raw)
        data=plistlib.loads(subprocess.check_output(['security','cms','-D','-i',str(file)]))
        if data.get('TeamIdentifier') != [env['APPLE_TEAM_ID']] or data['Entitlements'].get('application-identifier') != env['APPLE_TEAM_ID']+'.'+bundle or data['ExpirationDate'] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None) or data['Entitlements'].get('get-task-allow') or data['Entitlements'].get('com.apple.security.application-groups') != ['group.dev.hsichen.ontrack'] or 'ProvisionedDevices' in data or data.get('ProvisionsAllDevices'):
            raise SystemExit('Use current App Store profiles for the app and widget, from the configured team.')
        target=pathlib.Path.home()/'Library/MobileDevice/Provisioning Profiles'/(data['UUID']+'.mobileprovision')
        target.parent.mkdir(parents=True,exist_ok=True)
        if target.exists(): raise SystemExit('Refusing to overwrite an existing provisioning profile.')
        target.write_bytes(raw); installed.append(str(target))
        write('installed-profiles.json',json.dumps(installed).encode())
        if any(c in data['Name'] for c in '\r\n'): raise SystemExit('Invalid profile name.')
        out.write(variable+'='+data['Name']+'\n')
PY
keychain_password="$(openssl rand -hex 24)"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$signing_dir/certificate.p12" -P "$IOS_CERTIFICATE_PASSWORD" -A -t cert -f pkcs12 -k "$keychain" >/dev/null
security set-key-partition-list -S apple-tool:,apple: -k "$keychain_password" "$keychain" >/dev/null
python3 - "$signing_dir/search-list" "$keychain" <<'PY'
import json, subprocess, sys
subprocess.run(['security','list-keychains','-d','user','-s',sys.argv[2],*json.load(open(sys.argv[1]))],check=True)
PY
