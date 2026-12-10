#!/usr/bin/env python3
"""Check versions in the actual app and widget of the sealed IPA."""
import plistlib
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as ipa:
    for path, bundle in [
        ('Payload/OnTrack.app/Info.plist', 'dev.hsichen.ontrack'),
        ('Payload/OnTrack.app/PlugIns/OnTrackWidget.appex/Info.plist', 'dev.hsichen.ontrack.widget'),
    ]:
        info = plistlib.loads(ipa.read(path))
        if (info['CFBundleIdentifier'] != bundle
                or info['CFBundleShortVersionString'] != sys.argv[2]
                or info['CFBundleVersion'] != sys.argv[3]):
            raise SystemExit('App/widget identity or version differs from the sealed candidate.')
print('IPA app and widget versions match the sealed candidate.')
