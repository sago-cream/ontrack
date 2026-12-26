#!/usr/bin/env bash
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ios-common.sh"

TEST_BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$TEST_BUILD_DIR"' EXIT

# Compile shared models once for all three suites.
xcrun swiftc -whole-module-optimization \
    "$IOS_ROOT_DIR/apps/ios/OnTrack/Models.swift" \
    "$IOS_ROOT_DIR/apps/ios/OnTrack/APIClient.swift" \
    "$IOS_ROOT_DIR/apps/ios/OnTrack/DestinationAutofill.swift" \
    "$IOS_ROOT_DIR/apps/ios/Shared/StationChoice.swift" \
    "$IOS_ROOT_DIR/apps/ios/Shared/ScheduleAcquisition.swift" \
    "$IOS_ROOT_DIR/apps/ios/Shared/WidgetSnapshot.swift" \
    "$IOS_ROOT_DIR/apps/ios/Tests/StationChoiceTests.swift" \
    "$IOS_ROOT_DIR/apps/ios/Tests/ScheduleAcquisitionTests.swift" \
    "$IOS_ROOT_DIR/apps/ios/Tests/WidgetSnapshotProjectionTests.swift" \
    "$IOS_ROOT_DIR/apps/ios/Tests/DomainTestRunner.swift" \
    -o "$TEST_BUILD_DIR/domain-tests"

"$TEST_BUILD_DIR/domain-tests"
