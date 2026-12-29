# App Store listing

The **App Store listing** workflow runs validation without credentials on pull requests. Dispatch it on main before release publication. The default check reads App Store Connect. It never submits, attaches a build, changes pricing or updates the live product page.

1. In listing.json, set the exact bundleId and optionally appId (a string) and product (an in-app purchase identifier for read-only availability checks). Add approved content under locales. For example, one locale can be configured as follows.

    ```json
    {
        "en-US": {
            "description": "store/apple/en-US.txt",
            "screenshots": ["assets/screenshots/en-US/iPhone"]
        }
    }
    ```

    Both fields are optional, but each locale needs at least one. Each folder must contain the entire desired set for one display type in filename order. Use zero-padded names. Supported opaque RGB PNG sizes include 1320×2868, 1290×2796, 1284×2778, 1242×2688, 2064×2752 and 2048×2732, including landscape. Keep previews and review attachments elsewhere. Empty locales allow installing the workflow ahead of content, but block Apple updates.

2. Run `node --test store/apple/sync.test.mjs` and `node store/apple/sync.mjs validate` on Node 24. Review the images, copy and PR before merging.
3. Choose **check** with the exact version. Inspect the result and review any existing Apple draft. A missing draft can be created by apply. Missing locales are skipped unless the locale opts in with `createIfMissing`. Check reports missing app info and version localizations. Apply creates them on the editable draft using the configured name, privacy and support URLs, keywords and description. If Apple creates a partial version localization, apply fills blank support URLs and keywords for opted-in locales. Existing names and nonempty URLs and keywords are preserved.
4. To update a draft, explicitly choose **apply** and confirm with the exact bundle ID followed by @ and the version. This may create that iOS version with automatic release after future approval. It writes only to a draft in Prepare for Submission. Never run alongside another metadata editor. Review the draft before the separate publication step.

The workflow needs ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY (raw P8) in the environments named in apple-listing.yml. Restrict environments to main and configure required reviewers for writes. Never put credentials in this directory.

The sync reuses identical assets, uploads replacements first, then removes superseded images only in managed sets and verifies order. If the ten-slot limit prevents staging, it stops. Apple writes are not transactional. After an interruption inspect the draft for pending uploads, run check again, then resume. Other device sizes, locales, release notes, keywords, subtitles and URLs are preserved.

## Device-specific screenshots

Run `swift render.swift --overrides-only` in the screenshot source directory to regenerate the smaller iPhone sets. Review the outputs before merging. Paths in `existingScreenshotSets` refresh only populated display sizes in the editable Apple version. Absent or empty sets keep using Apple's scaled images. The iPhone 16e uses APP_IPHONE_58 (1170×2532), with APP_IPHONE_61 and APP_IPHONE_65 upstream of it.
