# Privacy

GitHub Tab Closer checks the GitHub issue and pull request tabs in your browser when you open its review page or request a refresh or cleanup.

## Requests to GitHub

The extension sends repository owners, repository names, and issue or pull request numbers to github.com and, when needed, api.github.com to retrieve current status. These requests reveal the corresponding GitHub page addresses to GitHub. Website requests may use your existing GitHub login session through browser-managed cookies. Public API requests omit credentials.

The public API fallback can request a private repository's owner, name, and issue number, even if the unauthenticated request cannot access that repository.

The extension does not transmit your tab list to the extension author, Mozilla, analytics services, or any service other than GitHub. It has no telemetry, advertising, or developer-operated server. GitHub handles requests under its own privacy policies.

## Local processing

The extension reads matching GitHub tab addresses and retrieves issue and pull request titles and statuses. Successful results are cached locally in browser session storage for reuse for one hour. The cache is cleared when the browser session ends; expired entries are removed during subsequent checks. The review page displays titles and repository references locally.

The extension does not read or store passwords or API tokens. It does not require a separate account.

## Your control

Refresh bypasses the cache. Closing a tab requires your action in the review page, and the extension rechecks the item's status before closing it. Remove the extension through Firefox's Add-ons Manager to stop its access.
