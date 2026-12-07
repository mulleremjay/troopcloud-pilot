# Turn on live TroopCloud email

1. Create a free Resend account and verify a sending domain.
2. In Resend, create an API key with **Sending access**.
3. In Cloudflare: **Workers & Pages** > **troopcloud-pilot** > **Settings** > **Variables and Secrets**, add these secrets:
   - `RESEND_API_KEY`: the Resend API key
   - `RESEND_FROM`: `TroopCloud <hello@your-verified-domain>`
   - `SUPERVISOR_EMAIL`: the inbox that should receive staff and shift alerts
4. Save. Cloudflare applies the values to the Worker.

Never put the Resend API key in GitHub or share it in chat.
