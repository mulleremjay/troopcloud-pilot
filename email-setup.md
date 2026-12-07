# Turn on live TroopCloud email without a domain

1. Create a free Brevo account.
2. Add your existing email address as a sender and confirm the verification code Brevo emails to you.
3. In Brevo, create an SMTP/API key.
4. In Cloudflare: **Workers & Pages** > **troopcloud-pilot** > **Settings** > **Variables and Secrets**, add these secrets:
   - `BREVO_API_KEY`: the Brevo API key
   - `BREVO_FROM_EMAIL`: your verified sender email address
   - `BREVO_FROM_NAME`: `TroopCloud`
   - `SUPERVISOR_EMAIL`: the inbox that should receive staff and shift alerts
5. Save. Cloudflare applies the values to the Worker.

Brevo may use a compliance sender address until you connect a custom domain. Never put the API key in GitHub or share it in chat.
