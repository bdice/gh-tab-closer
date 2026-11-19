# GitHub Tab Closer

Close tabs for closed GitHub issues and closed or merged pull requests on github.com. The review page scans across browser windows, previews matching tabs, and checks them again when you confirm. Open items, unverifiable items, and tabs that have moved to another page stay open. Pinned tabs are included.

## Install locally

Download the ZIP or clone this repository.

- **Firefox 140 or newer.** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select the ZIP or `manifest.json`. Firefox removes temporary add-ons when it restarts. A permanent installation requires Mozilla signing.
- **Chrome 121 or newer.** Extract the ZIP, open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**. Select the folder containing `manifest.json`. The extension is available in the Extensions menu, where you can pin it to the toolbar.

## Use

1. Open **GitHub Tab Closer** from the toolbar or Extensions menu to open the review tab. Clicking the button again returns to the existing review in that window.
2. Review the list and click **Close tabs** to close the displayed matches. Click **Rescan** to refresh the list.

The review shows how many tabs it has checked during a scan and how many it has processed during cleanup.

The extension makes read-only requests to GitHub. It checks loaded tabs in their existing GitHub login session, and falls back to GitHub’s unauthenticated public API when a page check is unavailable. Load a sleeping private-repository tab and rescan if its status could not be verified. The extension has no telemetry and stores no tab data or credentials.

The source uses plain JavaScript, HTML, and CSS. No dependencies or build step are required.
