# TroopCloud Pilot

TroopCloud is a Cloudflare Worker + D1 staffing app for event teams: approval-gated staff accounts, tiered roles, shift requests and cancellations, supervisor rosters and attendance, live event-group chat with photos and reactions, push and email notifications, peer and supervisor feedback, and secure payroll-document handling.

## How it is put together

| Piece | Where |
|---|---|
| API, auth, notifications, cron jobs, chat Durable Object | `worker.js` |
| App screens (original) | `app.js`, `troopcloud-events.js` |
| App enhancements | `troopcloud-events.js`, `troopcloud-event-day.js`, `troopcloud-supervisor-polish.js` and their stylesheets |
| Offline support and push handling | `sw.js` |
| Static security headers | `_headers` (copied to `public/` during each build) |
| Build preparation and verification | `scripts/prepare-public.mjs`, then `scripts/verify-build.mjs` (run on install) |
| Database | `schema.sql` for a new database; migration files only for an existing deployment |

Cloudflare bindings (`wrangler.jsonc`): D1 `DB`, R2 `DOCUMENTS`, Durable Object `EVENT_CHAT`, and static assets `ASSETS`. The daily job at 02:00 UTC cleans up expired data. The five-minute job handles chat breaks, call-time reminders, critical incident escalation and bank-document expiry.

## Deploy

1. Create the D1 database `troopcloud-pilot` and put its ID in `wrangler.jsonc`.
2. Create the R2 bucket `troopcloud-secure-documents`.
3. **New database:** apply `schema.sql` once:

   ```
   npx wrangler d1 execute troopcloud-pilot --remote --file=schema.sql
   ```

   **Existing database:** do not rerun `schema.sql`. Before applying any numbered migration, create a remote D1 export and retain it outside Git:

   ```
   npx wrangler d1 export troopcloud-pilot --remote --output=backups/troopcloud-before-migrations.sql
   npx wrangler d1 migrations apply troopcloud-pilot --remote
   ```

   Apply the matching Worker release only after the migration succeeds. See `migrations/README.md`.

4. Add secrets with `npx wrangler secret put NAME`:
   - `SUPERVISOR_EMAIL`
   - `BREVO_API_KEY`, `BREVO_FROM_EMAIL`, `BREVO_FROM_NAME` (email; Resend via `RESEND_API_KEY` / `RESEND_FROM` is still supported as a fallback)
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (push notifications)
   - `MFA_ENCRYPTION_KEY` (a random 32-byte base64/base64url key for encrypted TOTP secrets)
   - `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (Cloudflare Turnstile, required after five failed sign-ins)
5. Run `bun install --frozen-lockfile` to prepare and verify `public/`, then deploy with `npx wrangler deploy` (or use a Git-connected Worker build that runs the same command).

Without email secrets, notifications are saved to `notification_log` as `queued`. Without VAPID keys, push is switched off.

### First supervisor setup in development

On a fresh development database, set `DEV_SETUP_ORIGIN` to the exact development origin (for example, `http://localhost:8787`) and set `BOOTSTRAP_KEY` to a private value. For local Wrangler development, set both in the gitignored `.dev.vars` file. Open `/dev/setup` on that origin and enter the key to create the first supervisor. The setup API stops creating accounts once a supervisor exists.

Production sign-in uses the existing Owner account. Leave `DEV_SETUP_ORIGIN` unset on production. A fresh production database can be seeded from a clean, initialized development database before deployment, or recovered from an existing production backup.

## Cleaning up test data before launch

For an Owner-only launch reset, run **TroopCloud D1 maintenance** on `main`. Choose `launch_preview` for a read-only count or `launch_cleanup` and enter `KEEP OWNER` to run the cleanup. The workflow verifies the inventory, creates and verifies an encrypted D1 backup, clears the test records, and checks that the Owner and their files are preserved. If the D1 token lacks R2 access, configure `TROOPCLOUD_R2_CLEANUP_API_TOKEN` with object read and delete access to the TroopCloud bucket in GitHub Actions secrets.

## Releasing a new version

Bump `RELEASE_ID` in `release.mjs`, then run `bun install --frozen-lockfile`. The build creates exactly one content-hashed JavaScript bundle and one content-hashed CSS bundle in `public/assets/`; those files are served immutable while `index.html` and `sw.js` stay revalidated. The service worker caches the hashed bundles first and retains a cached `index.html` fallback for an offline start.

## Security notes

- Passwords: PBKDF2-SHA-256 (100,000 iterations, the Workers maximum), constant-time comparison, 10 to 200 characters.
- Session tokens are stored only as hashes. Deactivating or deleting an account ends its sessions immediately.
- Failed login attempts (not successful attempts) trigger Cloudflare Turnstile after five failures; this is a challenge, not an account lockout.
- Owner, Co-owner and finance-document administrator accounts use encrypted TOTP MFA plus one-use recovery codes for document downloads and supervisor promotions.
- Permanent staff deletion requires Owner or Co-owner access and a fresh MFA check. Replacing an enrolled authenticator requires verification with the existing authenticator or a recovery code.
- Registration codes, password reset, setup and co-owner codes are rate limited.
- Names, phone numbers, event text and similar input reject `<` and `>`; supervisor-only screens also HTML-escape server text. Static responses receive anti-framing, MIME-sniffing, referrer and permissions headers and a strict Content-Security-Policy via `_headers`.
- Cross-site POST/DELETE requests and cross-site WebSocket connections are refused.
- Payroll documents can be downloaded by an authorised finance administrator. Retry access expires 24 hours after the first download, and unprocessed files expire after 30 days. The five-minute cleanup job deletes expired files and retries unsuccessful deletions.

## Testing order

1. Create the supervisor account.
2. Register a staff member (email code), approve them in Supervisor tools.
3. Sign in as staff, complete the profile, request a role; approve it as supervisor.
4. Open the event group on two devices and check live messages, reactions and crew status.
5. Cancel a shift, complete an event, give peer and supervisor feedback.
6. Check `notification_log` for the resulting email and push records.
7. Before merging a release, run `bun install`; it prepares static assets and validates page references, service-worker shell references and JavaScript syntax.
