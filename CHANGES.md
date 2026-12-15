# Changes in this release

- Restored direct Home, My shifts and profile dashboard implementations so the bundled application uses the intended overrides.
- Removed the ten obsolete stylesheet requests from the page shell and now verify every local page asset exists in `public/`.
- Added a mocked Playwright browser smoke test for the supervisor board, refined My shifts, supervisor profile and missing static assets.
- Fixed the two malformed Worker function declarations that prevented Wrangler from deploying release 2026.12.15.3.
- Added a build-time Worker parser check so malformed Worker syntax fails before deployment.
- Added a strict Content Security Policy and removed the remaining inline chat-avatar handler.
- Added encrypted TOTP MFA and one-use recovery codes for privileged document downloads and supervisor promotion.
- Replaced login lockouts with a Turnstile challenge after five failed attempts.
- Kept downloaded bank documents for a 24-hour retry window before deletion.
- Made reports include every staff member, paginated the audit trail, and stopped recording routine dashboard views.
- Moved operational schema setup into numbered D1 migrations, corrected the push-preference default, and added the operational indexes.
- Enabled Cloudflare smart placement.
- Builds create one content-hashed JavaScript bundle and one content-hashed CSS bundle, cache them immutably, and keep a cached index fallback for offline starts.
- Removed the obsolete legacy chat renderer and unused TroopCloud fixes sources.
