# Agent setup runbook

Instructions for an AI coding agent (Claude Code or similar) setting this repo up for a new group of travellers. The person may only have said "make this work" or "set this up". Do the work yourself, and ask them only what is in **Ask** below.

The goal: their own copy of the repo on GitHub, the app live on Vercel with a database, an account for each traveller, the trip filled in, and hourly reminders switched on. It should take about five minutes and one short message from them.

## Assumptions

- The `git`, `gh` (logged in), `vercel` (logged in), `node` 20+ and `npm` CLIs are installed. Check with `gh auth status`, `vercel whoami` and `node -v`. If one is missing or logged out, tell the person the exact command (`gh auth login`, `vercel login`), wait for them to run it, then continue. Don't ask them to do anything in a browser that a CLI can do.
- Everything else (Vercel project, Neon database, secrets, tables, accounts, trip, deploy, reminder job) is handled by `node scripts/setup.mjs`.

## 1. Get your own copy

Skip this if you're already inside a clone the person owns, i.e. `git remote get-url origin` isn't `0xRamonM/travelplan-kit`.

```bash
gh repo create <project> --template 0xRamonM/travelplan-kit --private --clone
cd <project>
npm install
```

`<project>` is a short lowercase slug, e.g. `mia-leo-japan`. It also becomes the Vercel project and the URL `<project>.vercel.app`. Keep the repo private: it will hold their GitHub Actions secret for reminders. Never push to the template itself.

## 2. Ask (one message, then wait)

Ask for these together in one short, friendly message. Offer defaults so they can just say "ok":

1. **Who's travelling:** first name and email for each person (the email is their login and the address they'll forward bookings from).
2. **The trip:** a name (default "Our trip"), the start date, and the end date or "open-ended".
3. **Where to**, in a few words (e.g. "Japan and South Korea").
4. **Passport country** (used for visa/entry checklists; if they hold different ones, take the one most of them use and mention they can change it in Settings).
5. **Anthropic API key** for Pip and email reading: https://console.anthropic.com/settings/keys. They can say "later": the app works, but Pip and booking emails won't until a key is added.
6. Optional: **home currency** (default: infer from the passport country, e.g. EUR for Spain, GBP for the UK, USD for the US).

Work out yourself and don't ask: the two-letter passport code, the currency code, the project slug.

## 3. Provision and deploy

```bash
node scripts/setup.mjs --project <project> \
  --user "<email>:<Name>" [--user "<email>:<Name>" ...] \
  --trip "<name>" --start <YYYY-MM-DD> [--end <YYYY-MM-DD>] \
  --destinations "<where to>" --passport <XX> --currency <XXX> \
  [--anthropic-key <key>]
```

Leave `--anthropic-key` out if they said "later". The script is idempotent: if it stops, fix the cause and run it again. Known stops:

- **Neon terms not accepted.** Happens the first time a Vercel team uses Neon. Send them https://vercel.com/marketplace/neon, ask them to click Install (free plan) and say when it's done, then rerun.
- **Not logged in to Vercel.** They run `vercel login`, then you rerun.
- **`git connect` warning.** Not fatal; deploys still work from the script. To deploy on push, they install the Vercel GitHub app for the repo at https://github.com/apps/vercel.

The passwords are printed once at the end. Keep them for the hand-over and don't write them to any file.

## 4. Check

- `curl -s -o /dev/null -w "%{http_code}" <app>/` returns 200.
- `curl -s <app>/api/bootstrap -o /dev/null -w "%{http_code}"` returns 401 (the API is up and requires a login).
- `gh variable list` shows `APP_URL` and `gh secret list` shows `CRON_SECRET` (reminders on). If the script skipped this step, set them as its output says.

## 5. Hand over

Tell them in a few lines:

- the app URL, and each person's email + password;
- on each phone: open the URL in Safari/Chrome, **Add to Home Screen**, open it from the home screen, sign in with your own account, turn on Face ID (save the passkey in Apple Passwords if asked), and turn notifications on in **Settings**;
- they can change the trip any time in **Settings → Trip details**, and ask Pip to add things ("add our flight to Tokyo on 3 March");
- optional next step: forwarding booking emails needs a domain and a free Resend account (README → Booking emails). Offer to walk them through it.

## Later requests

- **Forgotten password:** the person runs `npm run user:password:live` themselves, picks the account and types a new one.
- **Add a traveller / reset a password:** `vercel env pull .env`, then `npm run user:create -- <email> <Name>` (asks for the password; or pass `NEW_USER_PASSWORD=...`).
- **Diary voice notes to text:** they create an ElevenLabs API key with Speech to Text access and add it themselves in Vercel as `ELEVENLABS_API_KEY` (Production, Sensitive). Then redeploy. Without it, recordings are kept and play fine.
- **Booking emails:** README → Booking emails. After they've created the Resend webhook and API key, set the env vars with `vercel env add` and redeploy (`vercel deploy --prod`).
- **Change the trip:** Settings → Trip details in the app, or `npm run trip:set -- --help`-style flags (see `scripts/trip-set.ts`).
