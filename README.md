# GitHub Tab Closer

[Source code and issue tracker](https://github.com/bdice/gh-tab-closer)

Close tabs for closed GitHub issues and closed or merged pull requests on github.com. The review page scans across browser windows, previews matching tabs, and checks them again when you confirm. Open items, unverifiable items, and tabs that have moved to another page stay open. Pinned tabs are included.

## Install locally

This Firefox-specific package is version 1.4.3. Submit the unsigned XPI to Mozilla using the unlisted (On your own) distribution option, then install the signed file through about:addons > settings gear > Install Add-on From File.

- **Firefox 140 or newer.** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select the ZIP or `manifest.json`. Firefox removes temporary add-ons when it restarts. A permanent installation requires Mozilla signing.

## Use

1. Open **GitHub Tab Closer** from the toolbar or Extensions menu to open the review tab. Clicking the button again returns to the existing review in that window.
2. Matching tabs appear as their checks finish. Click **×** to close an individual tab during or after the scan, or click **Close tabs** when the scan finishes to close the remaining matches.
3. Click **Refresh** to check all GitHub issue and PR tabs again without using the cache.

The review counts the tabs and windows scanned and reports unverified statuses. Successful lookups are cached for one hour across windows in the current browser session. Refresh and cleanup check GitHub for current status.

The extension makes read-only requests to GitHub. It checks loaded tabs in their existing GitHub login session and can check unloaded tabs without waking them, using GitHub’s website and then its public API. If an unloaded private-repository tab could not be verified, open it and click **Refresh**. Cached statuses and titles stay in memory until expiry or browser restart. The extension has no telemetry and stores no credentials. GitHub page references are sent to GitHub for status checks, including through the unauthenticated API fallback. See PRIVACY.md for details.

The source uses plain JavaScript, HTML, and CSS. No dependencies or build step are required.

## License

Copyright 2026 Bradley Dice. Licensed under the [Apache License, Version 2.0](LICENSE).
