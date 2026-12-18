# D1 migration procedure

Do **not** apply a TroopCloud D1 migration without first taking and retaining a remote export. The Worker no longer creates or alters tables at runtime.

1. From a machine authenticated to the production Cloudflare account, create a backup outside Git:

   ```sh
   npx wrangler d1 export troopcloud-pilot --remote --output=backups/troopcloud-before-migrations.sql
   ```

2. Confirm the export completed and is readable, then apply the numbered migrations in order:

   ```sh
   npx wrangler d1 migrations apply troopcloud-pilot --remote
   ```

3. Only then deploy the matching Worker release.

The MFA migration requires a 32-byte base64 or base64url `MFA_ENCRYPTION_KEY` Worker secret. Never commit the export or secret. The operational migration assumes the currently deployed TroopCloud schema (which already received the former request-time columns); take the export first so it can be restored if its preflight fails.

For `0006_launch_audit.sql`, use the [D1 maintenance workflow](../.github/workflows/d1-maintenance.yml) on `main` to create and verify the encrypted backup before applying the migration. Until the migration is applied, the Worker can send critical escalation alerts, but it cannot persist delivery outcomes or schedule retries. Older escalation records are labelled unverified and are not replayed.

`0007_event_supervisors.sql` adds a table for additional on-site supervisors. Existing lead assignments need no backfill. Use the same D1 maintenance backup and apply steps. Until the table is available, events continue to work with their lead supervisor and the roster hides the option to add supervisors.
