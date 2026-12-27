import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class EmulatorSetupTest(unittest.TestCase):
    def test_both_attempts_use_supported_graphics_and_run_instrumentation(self):
        workflow = (ROOT / '.github/workflows/android-verify.yml').read_text()
        attempts = workflow.split('reactivecircus/android-emulator-runner@v2')
        self.assertEqual(len(attempts), 3)
        self.assertIn('api: [24, 36]', attempts[0])
        self.assertIn('ANDROID_SHOWCASE_MODE=1 scripts/android-sync.sh', attempts[0])
        self.assertIn(':app:assembleDebugAndroidTest', attempts[0])
        runner = (ROOT / 'scripts/android-test-device.sh').read_text()
        self.assertIn(':app:connectedDebugAndroidTest', runner)
        for attempt in attempts[1:]:
            self.assertIn('target: default\n', attempt)
            self.assertIn('-gpu swiftshader ', attempt)
            self.assertIn('android-prepare-ci-webview.sh', attempt)
            self.assertIn('scripts/android-test-device.sh --prepared', attempt)

    def test_prepared_runner_waits_for_boot_and_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            runner = root / 'android-test-device.sh'
            shutil.copy(ROOT / 'scripts' / runner.name, runner)
            (root / 'android-common.sh').write_text("""
android_require_command() { :; }
adb() { echo 'List of devices attached'; echo 'emulator-5554 device'; }
android_gradle() { echo "gradle $*"; }
timeout() {
    shift
    case "$*" in
        'adb shell getprop ro.build.version.sdk') echo "$SDK" ;;
        'adb shell svc wifi disable') echo wifi-off ;;
        'adb shell svc data disable') echo data-off ;;
        'adb shell am wait-for-broadcast-barrier --flush-broadcast-loopers')
            echo barrier
            return "$BARRIER_STATUS" ;;
        *) return 99 ;;
    esac
}
""")

            def run(sdk, status):
                env = dict(PATH=os.environ['PATH'], CI='true', SDK=sdk, BARRIER_STATUS=status)
                return subprocess.run(['bash', runner, '--prepared'], env=env,
                                      capture_output=True, text=True)

            ready = run('36', '0')
            self.assertEqual(ready.returncode, 0, ready.stderr)
            self.assertEqual(ready.stdout.splitlines()[:3], ['wifi-off', 'data-off', 'barrier'])
            self.assertLess(ready.stdout.index('barrier'), ready.stdout.index('gradle'))
            stalled = run('36', '124')
            self.assertEqual(stalled.returncode, 124)
            self.assertNotIn('gradle', stalled.stdout)
            legacy = run('24', '124')
            self.assertEqual(legacy.returncode, 0, legacy.stderr)
            self.assertIn(':app:connectedDebugAndroidTest', legacy.stdout)
            self.assertNotIn('barrier', legacy.stdout)
            self.assertNotIn('-off', legacy.stdout)

    def run_setup(self, **overrides):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            setup = root / 'android-prepare-ci-webview.sh'
            shutil.copy(ROOT / 'scripts' / setup.name, setup)
            (root / 'android-common.sh').write_text("""
ANDROID_PROJECT_DIR=$PWD
ANDROID_HOME=$PWD
android_die() { echo "$*" >&2; exit 1; }
android_select_java() { :; }
android_select_sdk() { :; }
python3() { cat >/dev/null; }
timeout() {
    shift
    case "$*" in
        'adb shell getprop ro.kernel.qemu') echo 1 ;;
        'adb shell getprop ro.build.version.sdk') echo 24 ;;
        'adb shell getprop ro.product.cpu.abi') echo x86_64 ;;
        'adb install --no-streaming -r '*webview-emulator.apk) return "$INSTALL" ;;
        'adb install '*) return 124 ;;
        'adb shell cmd webviewupdate set-webview-implementation com.android.webview') echo "$PROVIDER" ;;
        'adb shell dumpsys package com.android.webview') echo "versionName=$VERSION" ;;
        *) return 99 ;;
    esac
}
""")
            signer = root / 'build-tools/36.0.0/apksigner'
            signer.parent.mkdir(parents=True)
            signer.write_text('#!/bin/sh\nexit 0\n')
            signer.chmod(0o755)
            env = dict(PATH=os.environ['PATH'], CI='true', INSTALL='0',
                       PROVIDER='Success', VERSION='119.0.6045.141')
            return subprocess.run(['bash', setup], cwd=root, env={**env, **overrides},
                                  capture_output=True, text=True)

    def test_staged_webview_install_and_validation(self):
        result = self.run_setup()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('CI WebView active', result.stdout)
        self.assertEqual(self.run_setup(INSTALL='124').returncode, 124)
        self.assertNotEqual(self.run_setup(PROVIDER='Failed').returncode, 0)
        self.assertNotEqual(self.run_setup(VERSION='80').returncode, 0)
