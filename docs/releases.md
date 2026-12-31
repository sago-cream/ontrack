# Releases

The release path is **review preparation PR → test the distributed candidate → approve publication**.
Builds, uploads, version allocation, metadata, deployment checks and release notes run in GitHub Actions.

## Worker-only deployment

After successful main push App checks, Worker CD compares `apps/worker/src` on
checked main with the active production SHA. A docs push that supersedes a Worker
push still picks up the pending change. An empty diff skips packaging and deployment.
For a missed push or retry, dispatch **Worker CD** on main without
inputs. It checks the current main SHA and its push checks again before deployment.
An already active revision only runs smoke checks. A newer main or a changed active
revision during approval requires a fresh dispatch.

Approve the **Production** job after reviewing the source and active SHA. It shares
the release lock and credentials with publication. The job deploys the sealed Worker
with the active version’s archived web assets to ontrack.hsichen.dev. It retains
the existing binding checks, smoke tests and automatic rollback. Both Release
candidate and Worker CD retain each sealed archive for 90 days from upload.
No-op runs do not renew retention. If the active SHA has no unexpired verified
archive, deployment stops. A normal release can supply a fresh archive.
No store jobs, migrations, release tags or mobile uploads run through Worker CD.

Publication still rejects a sealed candidate older than the live Worker before
store submission. Prepare a newer candidate if a Worker deployment overtakes one.

## Normal release

1. Main pushes open or update **Release preparation**, a PR on `chore/next-release`.
   Review its version, platform list and `release/notes/{en-US,zh-TW}.txt`, then merge.
   A merged candidate stays stable until publication; later main changes belong to the next release.
   For another version or Android/both platforms, run **Release preparation** manually on main.
2. **Release candidate** runs shared/iOS verification and Android checks when selected.
   It builds matching Worker/web assets, allocates mobile build numbers from the stores,
   archives signed binaries with source SHA and SHA-256 inventories, then distributes to
   internal TestFlight/Play testing. Test this candidate on a physical device.
3. Run **Release publication** on main with that successful candidate run ID and its latest
   attempt (shown in the run URL/UI). Approve the `Production` environment job.
   The workflow verifies artifact provenance, deploys the archived Worker/web, checks the
   deployed SHA, stations/CORS, web page and four current Taipei-time route schedules,
   including eligible local trains and recovery from HTTP 202 warming. Failed deployment
   checks restore and verify the previous Worker version. After checks pass it attaches
   the exact tested iOS build, writes localized What's New and submits to App Review;
   Android promotes the exact internal version to production. Both stores remain subject
   to their review. Apple releases automatically after approval.

No mobile rebuild occurs during publication. All selected platforms must have successful
candidate distribution before publication is allowed. Artifacts are retained for 90 days.
Expired artifacts require a new candidate and another test pass.

Final store notes can be reviewed and changed on main after candidate distribution.
Publication uses `release/notes` from its main revision, checks that its candidate manifest
exactly matches the sealed artifacts, and retains their original source SHA and inventories.
The GitHub Release records both the binary source and metadata revision. Description,
screenshots and other listing fields remain unchanged.
Use the separate [App Store listing workflow](../store/apple/README.md) before publication to verify the Supporter Pack and prepare reviewed descriptions and screenshots in the Apple draft.

`release/vX.Y.Z` and a GitHub Release record the source SHA and localized notes after all
deliveries succeed. This records delivery/submission, not confirmation that store review
has finished. The initial comparison baseline is the uploaded iOS 0.5.2 source at `ef503a2`;
`release/config.json` contains only public app configuration, never infrastructure IDs.

## One-time account setup

Enable **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**.
Preparation uses `GITHUB_TOKEN` to create PRs and explicitly dispatch their checks because
bot-created PR events do not trigger another workflow automatically.

Create environments `app-store` and (when releasing Android) `google-play` for candidate
signing/distribution. Set a required reviewer on the existing `Production` environment;
restrict publication to main. Candidate environments should allow only main and need no
per-build approval. Never grant release credentials to PR workflows.

| Environment   | Secrets                                                                                                                                        | Variables                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `app-store`   | `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY`, `IOS_CERTIFICATE_BASE64`, `IOS_CERTIFICATE_PASSWORD`, `IOS_PROFILES_BASE64` | `TESTFLIGHT_INTERNAL_GROUP_ID` |
| `google-play` | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON`               | `PLAY_BILLING_PUBLIC_KEY`      |
| `Production`  | `CLOUDFLARE_API_TOKEN`, `WORKER_PRODUCTION_CONFIG`; the three `ASC_*` secrets for iOS; `PLAY_SERVICE_ACCOUNT_JSON` for Android                 | —                              |

- Apple: use an App Store Connect API key with app management/submission access. The key
  value is the complete `.p8` text. Export the Apple Distribution certificate **with its
  private key** as a password-protected `.p12`; encode it as base64. Create App Store
  provisioning profiles for `dev.hsichen.ontrack` and its `.widget` extension, both using
  that certificate and the existing App Group. ZIP the files at its root as
  `app.mobileprovision` and `widget.mobileprovision`; encode that ZIP as base64. The helper
  checks team, bundle, distribution type and expiry, and removes its keychain/profiles
  after the build. Supply an **internal** TestFlight group's ID. Existing app listing,
  review contact, screenshots, export-compliance answers and agreements must be complete.
- Google: retain the existing upload key; the service account needs app access and
  internal/production release permissions. Complete initial Console setup, first upload,
  Play App Signing, billing products and any testing eligibility described in
  [Android releases](android-release.md). Automation cannot create that first release.
- Worker: use a scoped noninteractive Cloudflare API token with deployment/inspection
  and required asset/D1/route access. `WORKER_PRODUCTION_CONFIG` is the complete existing
  production configuration as **strict JSON**, preserving its routes, bindings, cron and
  options. Keep account/zone/D1 identifiers inside the secret. The pipeline substitutes
  only the sealed script/assets paths and source-SHA variable; it does not migrate D1
  or replace TDX secrets. It refuses multi-version traffic splits. Wrangler output and
  private configuration are kept out of public job logs; rollback version references
  and verification results remain in the job summary.

Use `gh secret set NAME --env ENVIRONMENT < private-file` for multiline values rather than
putting values in commands or PRs. Duplicate only the Apple API/Play access required by
publication; signing certificates and keystores stay in the candidate environments.
`bun run release:doctor` reports missing names and approval configuration without reading
secret values. A passing doctor is not proof that a store/account has granted access.

## Notes and versioning

Feature/fix PRs can include `release/changes/PR_NUMBER.json` with `en-US` and `zh-TW`
user-facing text. Preparation combines fragments for commits since the last delivered
tag; unfamiliar changes get an English draft and a `TODO:` translation. Delivery rejects
missing/TODO notes or notes over 500 characters (the shared Play limit). Tooling-only
commits remain in `release/changes.md` but do not become store copy. Reviewers can edit
the generated notes in the preparation PR; a regenerated preparation refreshes them.

Apple delivery maps `zh-TW` notes to `zh-Hant`. TestFlight receives both reviewed
languages; App Review updates existing listing locales and requires reviewed notes for
each of those locales. It does not create a new store listing language.

Store build numbers are allocated above all existing uploaded numeric builds/version
codes, with a bootstrap floor for the first run. Candidate and publication workflows
share a serialized queue. Noninteger historical iOS build numbers require an explicit
migration before automatic allocation. Xcode export is instructed to keep the allocated
version/build unchanged, and both the actual app and widget plist are checked.

## Retry and rollback

- If build/signing fails, fix the account/configuration and rerun the failed jobs.
- On the first iOS upload, only a confirmed Apple duplicate for the exact
  CFBundleVersion triggers a rebuild. The workflow adds one, checks both bundles,
  replaces the sealed IPA, symbols and manifest, then uploads once more.
- A second rejection or any other upload failure stops the job. Check Apple delivery
  status before manually retrying an upload. A failed-job rerun uses the saved IPA
  without incrementing again. If acceptance is uncertain or the number is occupied,
  reconcile the delivery and start a new candidate instead of adopting a store build.
- If processing or internal distribution fails after upload, **rerun failed jobs**.
  TestFlight uses the successfully uploaded artifact without rebuilding or uploading.
  Android distribution retries continue to use the archived bundle.
- If publication fails after Worker verification, rerun publication with the same
  candidate run/attempt. Store delivery checks existing state and uses the same build/code.
  A publication failure does not withdraw a store submission that already succeeded.
- A deployment failure triggers automatic code rollback, not database rollback; D1 schema
  migrations are outside this workflow. The job records the previous Worker version before
  mutation. Use the recorded reference with the existing private production config for
  manual `wrangler rollback` if automatic rollback itself fails.
- Existing App Review drafts containing other items, active Play staged rollouts, newer
  production Android versions, missing store metadata or changed legal agreements stop
  delivery with an actionable error instead of replacing unrelated submissions.

Local checks: `bun run release:test`, `actionlint .github/workflows/*.yml`,
`bun run ios:check`, `bun run ios:test`, and `bun run build`. Signed builds and live store/
Cloudflare operations additionally require the account setup above.
