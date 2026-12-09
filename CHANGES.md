# Changes in this release (security, correctness and speed pass)

## Security
- **Expiry bug fixed.** Expiry timestamps (ISO, `T` separator) were compared as text with `datetime('now')`, so on the same calendar day they never expired. This affected 10-minute email codes, 30-minute password-reset links, co-owner codes and session expiry. All comparisons now use `datetime(expires_at)`.
- **Deactivated accounts are locked out immediately** (the session check now requires `status='active'` and deactivation deletes sessions).
- **Session tokens are hashed** in `sessions`. Existing sessions stop working once, so everyone signs in again after the deploy.
- **Rate limiting** (D1 table `rate_limits`) on login (per IP and per email), registration codes, registration, password reset, setup and co-owner code claims. Responds with HTTP 429.
- **Input validation**: no `<`/`>` or control characters in names, phone numbers, regions, emergency details, event fields and role titles; phone, email, tier and capacity formats are validated.
- **Supervisor-view escaping**: `troopcloud-fixes.js` HTML-escapes data returned by `/api/supervisor/*`, `/api/my-shifts` and `/api/events/:id/crew` (these screens in `app.js` build HTML from raw strings).
- **Content-Security-Policy and other headers** in `_headers` (static files). API responses add `X-Content-Type-Options: nosniff`.
- **Origin checks** for state-changing requests and WebSocket upgrades.
- Login runs the password hash for unknown emails too (no timing difference), constant-time hash comparison, password length capped at 200.
- Account deletion now keeps the audit trail but removes the person from it, and also removes chat reactions, presence, supervisor feedback and chat images.
- Payroll download reads the file fully before deleting the stored original.

## Correctness
- Attendance counts in reports were multiplied by the number of ratings a person had; now computed with subqueries. Staff directory shows "—" instead of "null" when there are no ratings.
- A shift cannot be cancelled by staff once the event has started or finished.
- Closed events can be completed; completed events can no longer be reopened or cancelled.
- Chat reactions from other people now appear live (the old socket binding threw an error on every render).
- Sign-out and sign-in on one device only remove that device's push subscription (updated clients send `pushEndpoint`).
- Event creation validates roles (tier 1 to 3, 1 to 500 places).
- People without a profile photo get a generated initial avatar instead of a 404.

## Speed
- Schema set-up SQL ran on almost every request (about ten statements); it now runs once per Worker instance.
- Emails and push notifications are sent after the response returns. Push delivery is batched: one subscription lookup and one logging batch instead of several queries per recipient.
- Chat history is limited to the latest 150 messages. The open chat no longer polls every 5 seconds while the live connection is healthy, and it reconnects automatically if the connection drops.
- Profile, roster, event details and staff directory queries run in parallel or as subqueries.
- Start-up loads profile and events together instead of one after the other.
- Fourteen CSS files are bundled into one (built by `scripts/prepare-public.mjs`).
- Service worker: scripts/styles/images load instantly from cache and refresh in the background, page loads fall back to the cached app after 5 seconds, navigation preload is enabled, and one missing icon can no longer break installation.
- Splash screen kept: about 1 second the first time in a 12-hour period, about 0.45 seconds on repeat opens, minimal with reduced-motion settings.

## Interface
- Accessible dialogs replace `prompt()`/`confirm()` for cancelling a shift, setting a tier, changing account status, completing an event and declining a request.
- Clear messages for timeouts, offline, server errors and expired sessions (expired sessions return to sign-in).
- Password-manager and keyboard hints on sign-in and registration fields, visible keyboard focus, faster taps, reduced-motion support, and screen readers no longer re-announce every screen change.

## Not changed (suggested next steps)
- `worker.js`, `app.js` and `troopcloud-events.js` are still dense one-line style; split and format them, and merge `troopcloud-fixes.js` into the main files.
- Move schema statements into numbered D1 migrations, add a lockfile, tests and CI.
- A `prompt()` is still used for the crew reminder message and `alert()` for co-owner codes.
- Standby staff are not promoted automatically when someone cancels.
- All supervisors can download payroll documents; consider limiting this to the Owner and Co-owners.
