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
