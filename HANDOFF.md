# Google AI Studio handoff

Import mastermiyo/rwvote. Connect this standalone project without replacing the approved interface. Do not merge it into the main Rebirth website. Read README.md first.

1. Run npm ci, npm test and npx wrangler deploy --dry-run. npm start is a localhost-only simulation. Do not publish local.js or use it for real ballots. The production entry is worker.js. Frontend assets live in public. Use a separate staging project before real votes.
2. Create a dedicated Firebase project on Spark with a default Firestore database in production mode. Apply `firestore.worker.rules` (all-deny direct client access) in that dedicated Cloudflare Worker project only. (`firestore.rules` in this repo contains the hardened client-SDK rules used for AI Studio Starter Tier hosting.) Register a Firebase Web app. Enable Google as sign-in provider and authorize vote.rebirthworship.org and the staging hostname. No Google login for voters.
3. Create a separate Google service account with only the Cloud Datastore User role on the polling project. Place the JSON in a Cloudflare secret via a private channel. Never send credentials to the AI, repository, client or logs. This Worker accesses Firestore via IAM. Firebase user tokens are checked by jose and the allowlist (primary admin `rebirth.worshippers@gmail.com` plus `CREATORS` and Firestore `directors` records) is server-side. Use a dedicated Turnstile widget for the exact voting hostnames.
4. Deploy the rebirth-vote Worker with wrangler.jsonc. No public polls work until configured. Use Cloudflare Worker Settings > Variables and Secrets. Set the following as encrypted secrets, then deploy the updated configuration.
   - PROJECT = Firebase project ID
   - DATABASE_ID = optional named Firestore database ID (defaults to `(default)`)
   - APP_ID = Firebase Web app ID
   - WEB_KEY = Firebase Web API key
   - AUTH_DOMAIN = optional Firebase Auth domain (defaults to `<PROJECT>.firebaseapp.com`)
   - CREATORS = additional approved director Google addresses, separated by commas (`rebirth.worshippers@gmail.com` is always configured as primary administrator, and additional directors can also be managed inside the app)
   - SERVICE_ACCOUNT = entire dedicated service account JSON as a string
   - PEPPER = a stable random secret generated with openssl rand -hex 32. Back it up privately. Losing or changing this key invalidates old PINs and repeat protections.
   - SITE_KEY and TURNSTILE_SECRET = public widget key and corresponding private secret
5. Add vote.rebirthworship.org as a custom domain on this Worker only. Preserve the main site DNS. Configure Cloudflare request rate limits where available, keep request body logging disabled and check errors privately. Link sharing automatically uses the current address. Use the production domain to copy links. The text after # is essential.
6. On staging test signed-out voting, rejection of unauthorized Google accounts, two authorized directors, strict IP rejection, shared-network mode, repeated ballots, simultaneous submissions and automatic closure. Verify that no one can see interim counts. Try a protected poll as a second director with and without its four-digit code. Confirm that the hash link alone never exposes results. Never attach names, e-mails, raw addresses or individual choices to saved submissions.
7. Report actual test results and pending configuration. Do not enable real voting until the owner approves. Durations are whole hours from opening. Timers are enforced on every request. No scheduled job or mail service is needed. Poll settings are fixed at opening. Create another poll for corrections. Check usage quotas before large meetings.
