# API Docs

- TDX Advanced API: https://tdx.transportdata.tw/data-service/advanced
- TDX Basic API: https://tdx.transportdata.tw/data-service/basic

# App Store Notes

- Support URL: https://ontrack.hsichen.dev/docs/support
- Privacy Policy URL: https://ontrack.hsichen.dev/docs/privacy
- App Store screenshots: assets/screenshots
- Review privacy/compliance answers before App Store submission; OnTrack uses location permission and network access for station detection and railway data.

# Pull requests

- Use the pr skill before publishing, updating or merging a PR. Before the first push, map each independently reversible outcome to its own PR. Keep supporting tests, wiring and documentation with that outcome. A shared release date does not make changes dependent.
- Review the entire base-to-head diff against that map and split unrelated changes before publishing. Include matching before/after evidence for UI changes.
- Merge feature and fix PRs first. Prepare the candidate in a separate PR from the updated main branch following docs/releases.md. Run `bun scripts/release/pr-scope.ts origin/main HEAD` before pushing.

# Internal TestFlight

- After merging changes to the iOS app or widget, deliver the updated app to internal TestFlight by default. For related PRs, use one build covering the merged batch.
- Check for an existing Release candidate run on the merged main revision before starting one. Verify the candidate includes iOS and dispatch the workflow on main if needed. Follow Apple processing and internal group distribution through completion, then report the version, build number and run link.
- This preference covers internal testing only. App Review and production releases require separate authorization.
