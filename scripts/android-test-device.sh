#!/usr/bin/env bash
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/android-common.sh"

android_require_command adb
case "${1:-}" in
    '') ANDROID_SHOWCASE_MODE=1 "$ANDROID_ROOT_DIR/scripts/android-sync.sh" ;;
    --prepared) [[ "${CI:-}" == true ]] || android_die "Prepared mode requires CI." ;;
    *) android_die "Usage: $0 [--prepared]" ;;
esac

if ! adb devices | awk 'NR > 1 && $2 == "device" { found = 1 } END { exit !found }'; then
    android_die "No unlocked Android device or running emulator is available."
fi

if [[ "${1:-}" == --prepared ]]; then
    sdk="$(timeout 15s adb shell getprop ro.build.version.sdk | tr -d '\r')"
    # sys.boot_completed can precede delivery of BOOT_COMPLETED to system apps.
    case "$sdk" in
        24) ;; # The broadcast barrier is unavailable on Nougat.
        36)
            # Keep Google services from syncing during the offline showcase tests.
            timeout 15s adb shell svc wifi disable
            timeout 15s adb shell svc data disable
            timeout 180s adb shell am wait-for-broadcast-barrier --flush-broadcast-loopers
            ;;
        *) android_die "Unexpected CI emulator API: $sdk" ;;
    esac
fi

android_gradle --max-workers=1 :app:connectedDebugAndroidTest

echo "Android instrumented tests passed."
