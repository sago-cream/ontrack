#!/usr/bin/env bash
set -euo pipefail
: "${IOS_BUILD_NUMBER:?Missing iOS build number}"
bun run ios:archive
bun run ios:export
directory=release-artifacts/ios
mkdir -p "$directory"
cp build/export/OnTrack.ipa "$directory/OnTrack.ipa"
ditto -c -k --keepParent build/archive/OnTrack.xcarchive/dSYMs "$directory/dSYMs.zip"
bun scripts/release/cli.ts seal ios "$directory" "$IOS_BUILD_NUMBER"
