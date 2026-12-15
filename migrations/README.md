# D1 migration procedure

Before applying **any** TroopCloud D1 migration to production, take and retain an export:

```sh
npx wrangler d1 export troopcloud-pilot --remote --output=backups/troopcloud-$(date +%Y%m%d-%H%M%S).sql
npx wrangler d1 migrations apply troopcloud-pilot --remote
```

Apply migrations only after the export finishes successfully. Production migration files are ordered by their numeric filename. The MFA release also requires a 32-byte base64 or base64url `MFA_ENCRYPTION_KEY` Worker secret; do not put that key in Git.
