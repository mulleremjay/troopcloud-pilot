# TroopCloud Pilot

TroopCloud is a Cloudflare Worker + D1 staffing app for event teams: approval-gated staff accounts, tiered roles, shift requests and cancellations, supervisor rosters and attendance, live event-group chat with photos and reactions, push and email notifications, peer and supervisor feedback, and secure payroll-document handling.

## How it is put together

| Piece | Where |
|---|---|
| API, auth, notifications, cron jobs, chat Durable Object | `worker.js` |
| App screens (original) | `app.js`, `troopcloud-events.js` |
| Fixes and speed-ups layered on top | `troopcloud-fixes.js`, `troopcloud-fixes.css` |
| Offline support and push handling | `sw.js` |
| Security headers and CSP for static files | `_headers` |
| Build step that creates `public/` (and bundles the CSS) | `scripts/prepare-public.mjs` (runs on `npm install`) |
| Database | `schema.sql` plus the `*-migration.sql` files |

Cloudflare bindings (`wrangler.jsonc`): D1 `DB`, R2 `DOCUMENTS`, Durable Object `EVENT_CHAT`, static assets `ASSETS`, and a daily cron at 02:00 UTC (document expiry, call-time reminders, clean-up of expired sessions and codes).

## Deploy

1. Create the D1 database `troopcloud-pilot` and put its ID in `wrangler.jsonc`.
2. Create the R2 bucket `troopcloud-secure-documents`.
3. Apply `schema.sql`, then the migration files:

   ```
   npx wrangler d1 execute troopcloud-pilot --remote --file=schema.sql
   ```

4. Add secrets with `npx wrangler secret put NAME`:
   - `BOOTSTRAP_KEY`, `SUPERVISOR_EMAIL`
   - `BREVO_API_KEY`, `BREVO_FROM_EMAIL`, `BREVO_FROM_NAME` (email; Resend via `RESEND_API_KEY` / `RESEND_FROM` is still supported as a fallback)
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (push notifications)
5. Deploy with `npx wrangler deploy` (or a Git-connected Worker build; `npm install` creates `public/` automatically).
6. Open the app and use "Set up the first supervisor account" once with the bootstrap key.

Without email secrets, notifications are saved to `notification_log` as `queued`. Without VAPID keys, push is switched off.

## Releasing a new version

Bump `CACHE` in `sw.js` (for example `troopcloud-shell-v41`) whenever you change front-end files. Scripts, styles and images are served from cache and refreshed in the background, so users see the new version on their next open.

## Security notes

- Passwords: PBKDF2-SHA-256 (100,000 iterations, the Workers maximum), constant-time comparison, 10 to 200 characters.
- Session tokens are stored only as hashes. Deactivating or deleting an account ends its sessions immediately.
- Login, registration codes, password reset, setup and co-owner codes are rate limited.
- Names, phone numbers, event text and similar input reject `<` and `>`; supervisor-only screens also HTML-escape server text; `_headers` sets a strict Content-Security-Policy.
- Cross-site POST/DELETE requests and cross-site WebSocket connections are refused.
- Payroll documents can be downloaded once by a supervisor and are deleted after a successful read, or after 30 days.

## Testing order

1. Create the supervisor account.
2. Register a staff member (email code), approve them in Supervisor tools.
3. Sign in as staff, complete the profile, request a role; approve it as supervisor.
4. Open the event group on two devices and check live messages, reactions and crew status.
5. Cancel a shift, complete an event, give peer and supervisor feedback.
6. Check `notification_log` for the resulting email and push records.
