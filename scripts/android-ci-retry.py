#!/usr/bin/env python3
"""Retry one emulator disconnect, preserving failures that contain app assertions."""
from pathlib import Path
import os
import shutil
import sys
import xml.etree.ElementTree as ET


def disconnected_without_assertions(directory):
    reports = list(Path(directory).rglob('TEST*.xml'))
    if not reports:
        return False
    failures = []
    offline = False
    try:
        for report in reports:
            root = ET.parse(report).getroot()
            failures.extend(root.findall('.//failure'))
            failures.extend(root.findall('.//error'))
            text = '\n'.join(root.itertext())
            offline |= "device 'emulator-" in text and "not found" in text
    except ET.ParseError:
        return False
    return bool(offline and failures and all(
        not (f.text or '').strip() and not f.get('message') and not f.get('type')
        for f in failures
    ))


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    results = root / 'apps/android/app/build/outputs/androidTest-results'
    if not disconnected_without_assertions(results):
        sys.exit('Device tests failed without an isolated emulator disconnect; no retry.')
    snapshot = root / 'build/android-device-first-attempt'
    for name, source in [('results', results), ('reports', root / 'apps/android/app/build/reports/androidTests')]:
        if source.exists():
            shutil.copytree(source, snapshot / name, dirs_exist_ok=True)
    with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
        output.write('retry=true\n')
    print('Emulator disconnected without an app assertion; retrying the complete suite once.')
