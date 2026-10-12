# TroopCloud Pilot

TroopCloud is a Cloudflare Worker and D1 staffing pilot for event teams. It supports approval-gated staff accounts, event roles, shift selection and cancellation, event groups, supervisor approvals, and two distinct feedback tracks.

## Pilot controls

- Staff registration: name, surname, mobile number, email, and password.
- Supervisor approval before a staff member can sign in.
- Tier-limited roles, confirmed shifts, and cancellations with reasons.
- Event-group messages available only to confirmed crew.
- Anonymous peer Trooper / Needs support feedback, limited to completed events and event crew.
- Separate supervisor assessment data.
- Optional Resend email notifications; no SMS is enabled in the free pilot.

## Deploy to Cloudflare

This is now a Worker project, not a static upload. It must be deployed with Wrangler or through a Git-connected Cloudflare Worker project.

1. In Cloudflare, create a D1 database named "troopcloud-pilot".
2. Replace REPLACE_WITH_D1_DATABASE_ID in wrangler.jsonc with its database ID.
3. Run the schema against D1:

   npx wrangler d1 execute troopcloud-pilot --remote --file=schema.sql

4. Add Worker secrets:

   npx wrangler secret put BOOTSTRAP_KEY

   npx wrangler secret put SUPERVISOR_EMAIL

5. Deploy:

   npx wrangler deploy

6. Open the live app and use "Pilot owner: create supervisor account" once with the bootstrap key.

## Optional free email

For email notifications, create a free Resend account and set these secrets:

RESEND_API_KEY

RESEND_FROM

Without them, notifications are saved to notification_log as queued records but are not delivered.

## Testing order

1. Create the supervisor account.
2. Register a staff member.
3. Approve them in Supervisor tools.
4. Sign in as staff, select a role, send an event-group message, and cancel a shift.
5. Verify the resulting records and notifications before inviting more testers.
