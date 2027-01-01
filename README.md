# Travel Plan ✈️

A shared trip planner for you and your travel partner(s), built for a long trip and used daily from a phone's home screen:

- **Calendar** of flights, stays, car rentals and plans, with time zones handled per end of each booking.
- **Ideas** per place you stay in. **Generate ideas** has Pip search for the best things to do there, based on your saved preferences, how long you stay and when you're free (evenings and weekends if you work during the week); keep or dismiss each one. And a **budget** page (who paid what, by category, in any currency).
- **Diary:** a shared page per day with photos, voice notes that Pip writes down, and where you were. Works with no signal.
- **Pip**, a Claude-powered travel buddy that reads and edits the itinerary, reads attachments you drop in and searches the web.
- **Forward booking emails** and they land on the calendar by themselves, with cancellation and payment deadlines pulled out.
- **Reminders** as push notifications at 9:00 on each phone: deadlines, flight check-in, nights with no place to stay, and entry/visa checklists before each new country.
- **Documents:** passports, insurance and visas, encrypted on the phone before upload and readable with no signal.
- **Locked with Face ID** or a fingerprint, with an account each.
- **Works offline:** the whole trip is kept on the phone, encrypted. Diary entries made with no signal upload later; other changes need a connection. Installs as a home-screen app.

Only the people you create accounts for can sign in; there's no public sign-up.

**Stack:** Vite + React 19 + Tailwind v4, a Hono API as one Vercel Function, Postgres (Neon) via Drizzle, the Anthropic API, Resend Inbound for emails, Web Push. It runs comfortably on the free tiers of Vercel and Neon; Claude usage is the only real cost (cents to a few dollars a month for two people).

---

## Self-host it

### Option A: let your AI agent do it (about 5 minutes)

With [Claude Code](https://claude.com/claude-code) (or a similar coding agent) and the GitHub (`gh`) and Vercel (`vercel`) CLIs installed and logged in, open it in an empty folder and paste:

> Set up my own trip planner from https://github.com/0xRamonM/travelplan-kit, following its SETUP.md.

It asks you a few things in one message (who's travelling, the trip's name and dates, where you're going, your passport country, and an [Anthropic API key](https://console.anthropic.com/settings/keys)), then:

- creates your own copy of the repo,
- creates the Vercel project and the Neon database,
- generates the secrets (session, push keys, cron),
- creates the tables, your accounts and the trip,
- deploys, which also starts the hourly reminders.

At the end you get the app URL and a password for each traveller. If you've already cloned the repo, run `/setup` inside it, or just say "make this work".

The agent follows [`SETUP.md`](SETUP.md). The provisioning is one idempotent script, [`scripts/setup.mjs`](scripts/setup.mjs), which you can also run yourself:

```bash
npm install
node scripts/setup.mjs --project our-trip \
  --user "mia@example.com:Mia" --user "leo@example.com:Leo" \
  --trip "Japan 2027" --start 2027-03-01 --destinations "Japan and South Korea" --passport ES \
  --anthropic-key sk-ant-...
```

Booking-email forwarding needs a domain and a free Resend account, so it's a separate optional step: see [Booking emails](#booking-emails-resend-inbound).

### Option B: by hand (about 20 minutes)

1. **Copy the repo:** **Use this template** on GitHub (or fork), then clone it and `npm install`.
2. **Vercel:** Add New → Project → import your repo. Keep the detected settings (`vercel.json` sets the build).
3. **Database:** in the project, Storage → Create → **Neon Postgres**, connected to all environments. This sets `DATABASE_URL`.
4. **Env vars** (Settings → Environment Variables). All of them are listed in [`.env.example`](.env.example):
   - `ANTHROPIC_API_KEY` from [console.anthropic.com](https://console.anthropic.com/settings/keys)
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` from `npx web-push generate-vapid-keys`, and `VAPID_SUBJECT=mailto:you@example.com`
   - `CRON_SECRET`: a long random string (`openssl rand -hex 32`); Vercel sends it when it triggers the hourly reminders, and without it none go out
5. **Deploy.** The build runs the migrations, then `vite build`.
6. **Accounts and trip,** against the production database (`vercel env pull .env` first):
   ```bash
   npm run user:create -- mia@example.com Mia "#A8D8F0"     # asks for a password (10+ chars)
   npm run user:create -- leo@example.com Leo
   npm run trip:set -- --name "Japan 2027" --start 2027-03-01 --destinations "Japan and South Korea" --passport ES
   ```
   Running `user:create` again for the same email resets that password. Trip details can also be changed in the app under **Settings → Trip details**.
7. **On each phone:** open the app, sign in, Share → **Add to Home Screen**, then turn notifications on in **Settings**.

After that, pushing to `main` deploys to production and every PR gets a preview URL. GitHub Actions runs typecheck and build on each PR.

---

## Local development

```bash
npm install
cp .env.example .env        # add ANTHROPIC_API_KEY to try Pip
npm run db:up               # Postgres in Docker on :5433
npm run db:migrate
npm run seed:dev            # two test users and a sample trip (local DB only)
npm run dev                 # web on :5173, API on :8787
```

`seed:dev` prints the test logins.

Schema change: edit `server/schema.ts`, then run `npm run db:generate` and commit the new file in `drizzle/`. Migrations run automatically on each Vercel deploy.

## Security

The app holds travel plans, so it's built to be closed by default:

- **Sign-in:** passwords are hashed with scrypt; sessions are random tokens stored hashed, in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. Wrong passwords are limited per email (8 per 15 minutes) and per network address (20 per 15 minutes). Accounts with Face ID are locked again after 2 minutes away (see below). **Settings → Sign out of my other devices** ends every other session (a lost phone).
- **API:** everything except sign-in, unlocking, the Resend webhook (signed) and the cron call (bearer secret) needs an unlocked session. Requests that change data must come from the app's own origin. Responses are `no-store`. Record ids must be UUIDs; links saved on items must be `http(s)`.
- **Browser:** `vercel.json` sends a strict Content-Security-Policy (no inline or third-party scripts), forbids framing, and tells search engines to stay away.
- **Database:** connections verify the server's TLS certificate. Only production builds run migrations. Optionally, `npm run db:app-role` creates a login that can only read and write rows; put its URL in `APP_DATABASE_URL` so the running app never holds the owner's rights.
- **Pip:** emails are read by a model with no tools. In chat, Pip can't delete an item in the same turn it read a web page or an attachment, and starting a new chat removes earlier chats and their uploaded files.
- **Deployments:** keep Vercel's Deployment Protection on (the default) so preview and per-deployment URLs need a Vercel login, and turn on two-step sign-in for GitHub, Vercel, your database host, Resend and Anthropic: those accounts are the real keys to the data.

## Face ID and offline use

Each traveller has their own account and their own passkey (Face ID, Touch ID or a fingerprint; no Apple developer account needed). `src/lib/session.ts` has the lock, `src/lib/passkey.ts` the prompts, `server/passkeys.ts` the checks.

- **App lock:** the app asks for Face ID when it opens and after 2 minutes away. The server holds the same line: a session on an account with a passkey gets no data (HTTP 423) until a Face ID approval, and again 15 minutes after its last request.
- **Offline:** the whole trip is kept on the device: calendar, ideas, budget, rates, alerts, checklists, the full text of booking emails, Pip's memory and the current chat, and Documents. It's encrypted with AES-256-GCM under a key only a Face ID approval gives back (the WebAuthn PRF extension: iOS 18+, recent Chrome and Safari). Unlocking needs no connection. Changing things, Pip and new emails do.
- **Password:** the backup way in. It opens the trip, but not Documents, and nothing is kept on a device without Face ID.
- **Notifications** say what to do and for which booking, never a confirmation code. To keep them off a locked screen, set the phone to hide previews until it is unlocked.
- **New phone:** a passkey kept in Apple Passwords or Google Password Manager comes along with that account. **Settings → App lock** lists passkeys and removes one, which signs out every device using it.
- Passkeys belong to the web address they were made on. Moving the app to another domain means setting up Face ID again, and starting Documents over.

## Documents

Photos and PDFs (up to 20 MB each, 200 MB in total) under the calendar on a phone, or in the sidebar on a computer. They're end-to-end encrypted: `src/lib/crypto.ts` has the cryptography, `src/lib/vault.ts` the storage and sync, `server/documents.ts` the API.

- **Keys:** every document has its own random key, sealed by a vault key. The vault key is sealed to each person's public key (ECDH P-256), and the matching private key is sealed by that person's Face ID. The database holds only sealed bytes, sizes, dates and who uploaded.
- **Its own Face ID:** opening the app doesn't open Documents. They ask again, and the first approval doesn't give the key. They lock a minute after you leave the page, after 5 minutes idle, and with the app.
- **Sharing:** the second traveller asks for access from their own account. Both phones show the same 12-digit number (it isn't a secret; it shows that nobody swapped the key on the way), and the first traveller approves with Face ID. After that both have equal access.
- **Removing access** replaces the vault key, so the removed phone's key opens nothing that is on the server afterwards. It can't take back what someone already saw or saved.
- **Changes need the key:** the server asks for a proof derived from the vault key, so a stolen session can't add, alter, delete or share documents. Devices without access don't even get the encrypted files.
- **If someone loses their Face ID,** the other person approves them again. If everyone does, nobody can recover the files; "Nobody can open them any more?" deletes them all, after asking for the login password.
- **What it can't protect against:** someone who takes over your Vercel or GitHub account could ship altered app code. Keep two-step sign-in on for both. Keep the originals somewhere else as well.

Pip has no access to documents.

## Diary

One page per day, shared by everyone on the trip. Each person can add up to 3 photos, 3 voice notes of up to 2 minutes and some text, to today or to any past day.

- **Voice notes:** [ElevenLabs](https://elevenlabs.io) Scribe writes down what was said (`ELEVENLABS_API_KEY`, about $0.20 per hour of audio), then Claude turns the ramble into readable text in the same words and language. The recording and the word-for-word version are kept. Without the key, recordings are saved and can be played, just not written down; adding the key later catches up.
- **Photos** are shrunk to 1800 px on the phone, which also removes the location a camera stores in them.
- **Storage:** files go to a private Vercel Blob store, read only through the app after signing in. `scripts/setup.mjs` creates it; by hand it's `vercel blob create-store <name> --access private --yes`. The free plan holds 1 GB, roughly 2,000 photos. Locally, files go to `.data/`.
- **No signal:** entries are encrypted on the phone and sent once there's a connection, with the app open. This needs Face ID on the device; without it, adding needs a connection.
- **Privacy:** unlike Documents, the diary isn't end-to-end encrypted, because the server has to hear a recording to write it down. Recordings go to ElevenLabs and the text to Anthropic.
- **Evening reminder:** one per person between 20:00 and 23:00, only on trip days nobody has added to. Turn it off in Settings.

## Booking emails (Resend Inbound)

You forward a confirmation to e.g. `trips@in.yourdomain.com`. Resend receives it and POSTs an `email.received` event to `/api/inbound/resend`. The webhook:

1. checks the Svix signature (`RESEND_WEBHOOK_SECRET`) and rejects anything unsigned or older than 5 minutes;
2. keeps only mail **from one of the account emails** (the `users` table, plus `INBOUND_EXTRA_SENDERS`) that also passed DKIM or DMARC, so a forged `From:` is not enough. Gmail auto-forwards (see below) are accepted too;
3. fetches the full body and PDF attachments from Resend's Receiving API, stores the email in `inbound_emails`, and replies 200;
4. after replying, sends it to Claude (structured output, no tools) to pull out one item per segment plus any deadlines. Email content is treated as data only, and every field is re-validated against the item schema.

Bookings are added to the calendar automatically (a repeat of the same confirmation code updates instead of duplicating; a cancellation marks the item cancelled). Everything is listed in **Inbox → Emails**, where you can undo or retry.

### One-time setup

The examples use `in.yourdomain.com`. A subdomain keeps the MX record away from whatever handles mail on your main domain.

1. **Resend:** sign up at resend.com → **Domains** → **Add domain** → `in.yourdomain.com`. Turn **receiving** on. If the app will never send email from it, turn **Enable Sending** off; you then need only the DKIM record and the receiving MX record.
2. **DNS** at your registrar, one record for each one Resend shows:
   - **MX:** host `in`, value exactly as Resend shows, priority as shown. It must be the only (or lowest-priority) MX on `in`. Leave the MX records on `@` alone.
   - **TXT (DKIM):** host `resend._domainkey.in`, value the long `p=…` string.
   Back in Resend, click **I've added the records** and wait for *Verified* (minutes, sometimes up to an hour).
3. **Webhook:** Resend → **Webhooks** → **Add endpoint**: URL `https://<your app>/api/inbound/resend`, event `email.received`. Copy its **signing secret** (`whsec_…`).
4. **API key:** Resend → **API Keys** → **Full access** (reading received emails needs more than sending access).
5. **Vercel env vars**, then redeploy:
   - `RESEND_WEBHOOK_SECRET` = the `whsec_…` secret
   - `RESEND_API_KEY` = `re_…`
   - `INBOUND_ADDRESS` = `trips@in.yourdomain.com` (shown in the app; any local part works)
   - `INBOUND_EXTRA_SENDERS` (optional) = other addresses you forward from, each mapped to a login: `me@gmail.com=me@mydomain.com,other@x.com=them@gmail.com`
   - `INBOUND_MODEL` (optional) overrides the email-reading model (default `claude-haiku-5-5`).
6. **Try it:** forward a booking from your login address. It appears within a minute. Resend → **Emails → Receiving** and the webhook's delivery log help when it doesn't.

### Forwarding automatically from Gmail

A Gmail or Google Workspace filter can forward bookings with no one lifting a finger. The app shows the steps under **Inbox → Forward automatically from Gmail**: add the inbound address as a forwarding address, tap **Confirm forwarding** on Gmail's confirmation email (it shows up in the Inbox), then add a filter on the booking sites' `From` addresses that forwards to it.

Auto-forwarded mail keeps the original `From:` (e.g. `noreply@booking.com`), so it's checked differently (`server/inbound/forwarding.ts`):

- Gmail sets the envelope sender to `<account>+caf_=…@<account's domain>`, and that account must be one of the account emails or `INBOUND_EXTRA_SENDERS`;
- SPF must pass for that envelope, which proves Google sent it for that account (Gmail won't let one account send as another);
- the original email must pass DKIM or DMARC, so a forged booking can't ride in on a forward.

Rejected forwards are logged with their header names (never values) to help debugging. `npm test` covers these checks.

Locally, `npm run inbound:test -- --from you@example.com` signs a sample event and posts it to the local API (`--help` for options).

## Reminders and push notifications

- **Deadline radar:** forwarded emails also yield deadlines (free cancellation, payment, deposit, automatic card charge). They show on each item and in **Inbox → Alerts**, one list with entry requirements, grouped into Now, This week and Later, each with a link to where you deal with it. Settling one ("Mark paid", "Keep it") stops its reminders. Reminders go out 3 days, 1 day and the morning of.
- **Entry requirements:** 45 days before a flight into a new country, a checklist appears with official links only. Curated steps exist for EU/EEA passports in New Zealand, Australia, Japan and the Philippines (`server/notify/entry.ts`, contributions welcome); elsewhere it links your government's travel advice. Claude adds a short web-checked note for your passport. Set the passport under **Settings → Trip details**; your home country is skipped. Permits you need to board are repeated 30, 14 and 7 days before the flight, then every day until each person ticks them; arrival cards when they open and up to the flight. Pip sees the same checklists, raises anything open and can tick it off.
- **Emails settle alerts:** forward a visa approval, an arrival-card confirmation or a payment receipt and the matching alert is ticked off for the travellers it names (only for the forwarder if it names nobody). An application that was merely received doesn't count. The Inbox shows what was ticked, with **Undo** (`server/inbound/resolve.ts`).
- **Also:** flight check-in the day before, and nights without a stay in the coming week.
- **Delivery:** around 9:00 on each person's phone (the app reports the phone's time zone). Turn notifications on in **Settings** per device; on iPhone that only works from the home-screen app (iOS 16.4+).
- **Scheduler:** Vercel Cron calls `/api/cron/tick` with `CRON_SECRET` once within every hour. The free plan only allows jobs that run once a day, so `vercel.json` lists 24, one per hour. Run it by hand with `vercel crons run /api/cron/tick`.

## Configuration reference

| Where | What |
|---|---|
| **Settings → Trip details** (or `npm run trip:set`) | Trip name, dates (end can stay open), destinations, passport country, home currency |
| `npm run user:create` | Accounts (create or reset password) |
| `npm run user:password` | Reset a forgotten password: pick the account, type a new one (`user:password:live` for the deployed app) |
| `AGENT_MODEL` env | Pip's model, default `claude-opus-5-5` |
| `INBOUND_MODEL` env | Email-reading model, default `claude-haiku-5-5` |
| `ELEVENLABS_API_KEY` env | Turns diary voice notes into text (optional) |
| `ELEVENLABS_MODEL`, `DIARY_MODEL` env | Transcription model, default `scribe_v3`; the model that tidies it, default Pip's |
| `DEFAULT_TZ` env | Fallback time zone for reminders before a phone reports one, default `UTC` |

## How it fits together

```
src/                    React app (pages/, components/, lib/api.ts, lib/network.ts)
public/sw.js            service worker: app shell cache + push
api/index.ts            Vercel Function entry → server/app.ts (Hono)
server/agent/           Pip: system prompt, tools, streaming chat
server/inbound/         Resend webhook, email → bookings extraction, inbox
server/documents.ts     encrypted documents (stores sealed bytes only)
server/diary.ts         diary API; files.ts stores photos and recordings, transcribe.ts writes voice notes down
server/notify/          reminder engine, entry checklists, Web Push
server/schema.ts        Drizzle schema (migrations in drizzle/)
shared/                 types and helpers used by both sides
scripts/                setup, accounts, trip, migrations, seeds, leak guard
```

## Notes for agents

For first-time setup, follow [`SETUP.md`](SETUP.md). For changes later on:

- Check your work with `npm run typecheck`, `npm test` and `npm run build`.
- Imports in `server/` and `shared/` use `.js` extensions (NodeNext).
- Personal details (names, emails, trip, destinations, passport) live only in the database and env vars, never in code. Keep it that way: `npm run leak:check` scans for secrets, and for personal terms listed in a gitignored `.leak-denylist`.
- For one-off database changes, write a script in `scripts/`, run it with `tsx --env-file=.env`, then delete it.

## License

MIT
