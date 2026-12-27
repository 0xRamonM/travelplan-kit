#!/usr/bin/env node
// One-shot self-hosting setup on Vercel: project, Neon database, secrets, tables, accounts,
// the trip, the hourly reminder job on GitHub, and the first production deploy.
// Safe to run again: each step checks what already exists and skips it.
//
// Usage (from the repo root, after `npm install`):
//   node scripts/setup.mjs --project our-trip \
//     --user "mia@example.com:Mia" --user "leo@example.com:Leo" \
//     --trip "Japan 2027" --start 2027-03-01 [--end 2027-03-20] \
//     [--destinations "Japan and South Korea"] [--passport ES] [--currency EUR] \
//     [--anthropic-key sk-ant-...] [--scope my-team]
//
// Needs the Vercel CLI (logged in). The GitHub CLI (logged in) is used to switch on reminders.
// ANTHROPIC_API_KEY in the environment works instead of --anthropic-key.
// Prints the site URL and each person's password (once) at the end.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    project: { type: "string" },
    user: { type: "string", multiple: true },
    trip: { type: "string" },
    start: { type: "string" },
    end: { type: "string" },
    destinations: { type: "string" },
    passport: { type: "string" },
    currency: { type: "string" },
    "anthropic-key": { type: "string" },
    scope: { type: "string" },
  },
});

const project = args.project;
const anthropicKey = args["anthropic-key"] || process.env.ANTHROPIC_API_KEY || "";
const scope = args.scope ? ["--scope", args.scope] : [];
const users = (args.user ?? []).map((u) => {
  const i = u.indexOf(":");
  return { email: (i > 0 ? u.slice(0, i) : u).trim().toLowerCase(), name: (i > 0 ? u.slice(i + 1) : "").trim() };
});

const step = (msg) => console.log(`\n▸ ${msg}`);
function fail(msg) {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}

if (!project || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(project)) fail("Pass --project <name>: lowercase letters, digits and dashes, e.g. --project our-trip");
if (!users.length) fail('Pass at least one --user "email:Name" (one per traveller).');
for (const u of users) if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u.email) || !u.name) fail(`Bad --user "${u.email}:${u.name}". Use "email:Name".`);
if (args.start && !/^\d{4}-\d{2}-\d{2}$/.test(args.start)) fail("--start must be YYYY-MM-DD");
if (args.end && !/^\d{4}-\d{2}-\d{2}$/.test(args.end)) fail("--end must be YYYY-MM-DD");
if (args.passport && !/^[A-Za-z]{2}$/.test(args.passport)) fail("--passport is a two-letter country code, e.g. ES, GB, US");

// Runs the Vercel CLI non-interactively. Returns stdout; exits with the CLI's output on failure.
function vercel(cmdArgs, { allowFail = false } = {}) {
  const r = spawnSync("vercel", [...cmdArgs, ...scope, "--non-interactive"], { encoding: "utf8", stdio: ["inherit", "pipe", "pipe"] });
  if (r.status !== 0 && !allowFail) fail(`vercel ${cmdArgs.join(" ")} failed:\n${(r.stderr || r.stdout || "").trim()}`);
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
}

function envKeys() {
  const { out } = vercel(["env", "ls", "--json"]);
  const json = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1));
  const keys = new Map();
  for (const e of json.envs) keys.set(e.key, new Set([...(keys.get(e.key) ?? []), ...e.target]));
  return keys;
}

function run(cmd, cmdArgs, env = {}) {
  const r = spawnSync(cmd, cmdArgs, { stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) fail(`${cmd} ${cmdArgs.join(" ")} failed (see above).`);
}

// ── 0. Preflight ────────────────────────────────────────────────────────────
step("Checking tools");
const who = vercel(["whoami"], { allowFail: true });
if (!who.ok) fail("The Vercel CLI isn't logged in. Run `vercel login`, then run this again.");
console.log(`  Vercel account: ${(who.stdout.trim() || who.out.trim()).split("\n").pop()}`);
if (!existsSync("node_modules/web-push")) fail("Dependencies are missing. Run `npm install` first.");
const hasGh = spawnSync("gh", ["auth", "status"], { stdio: "ignore" }).status === 0;

// ── 1. Project ──────────────────────────────────────────────────────────────
step(`Linking Vercel project "${project}"`);
if (!existsSync(".vercel/project.json")) {
  if (!vercel(["projects", "inspect", project], { allowFail: true }).ok) vercel(["projects", "add", project]);
  vercel(["link", "--yes", "--project", project]);
} else {
  console.log("  Already linked.");
}

// ── 2. Git: deploy on every push to main ────────────────────────────────────
step("Connecting the GitHub repo (so pushes to main deploy)");
let remote = "";
try {
  remote = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {}
if (remote) {
  const git = vercel(["git", "connect", remote], { allowFail: true });
  console.log(git.ok || /already connected/i.test(git.out)
    ? "  Connected."
    : `  Couldn't connect (${git.out.trim().split("\n").pop()}).\n  Deploys still work from this script; to deploy on push, install the Vercel GitHub app for this repo: https://github.com/apps/vercel`);
} else {
  console.log("  No git remote; skipping. Deploys still work from this script.");
}

let keys = envKeys();

// ── 3. Database (Neon, via the Vercel Marketplace) ──────────────────────────
step("Database (Neon Postgres)");
if (keys.has("DATABASE_URL")) {
  console.log("  Already connected.");
} else {
  const neon = vercel(["integration", "add", "neon", "--name", `${project}-db`, "--no-env-pull"], { allowFail: true });
  if (!neon.ok) {
    fail(`Couldn't create the Neon database:\n${neon.out.trim()}\n\n` +
      "This usually means Neon's terms haven't been accepted on your Vercel team yet. Open\n" +
      "  https://vercel.com/marketplace/neon\nclick Install (free plan), then run this script again.");
  }
  console.log("  Created and connected.");
}

step("Diary photos and recordings (private Vercel Blob)");
if (keys.has("BLOB_STORE_ID") || keys.has("BLOB_READ_WRITE_TOKEN")) {
  console.log("  Already connected.");
} else {
  const blob = vercel(["blob", "create-store", `${project}-diary`, "--access", "private", "--yes"], { allowFail: true });
  console.log(blob.ok ? "  Created and connected." : `  ! Couldn't create it (${blob.out.trim().split("\n").pop()}).\n    Everything else works; the diary can't keep photos until you do (README → Diary).`);
}

// ── 4. Secrets ──────────────────────────────────────────────────────────────
step("Environment variables");
keys = envKeys();
const require = createRequire(import.meta.url);
const vapid = keys.has("VAPID_PRIVATE_KEY") ? null : require("web-push").generateVAPIDKeys();
const values = {
  CRON_SECRET: randomBytes(32).toString("hex"),
  VAPID_SUBJECT: `mailto:${users[0].email}`,
  ...(vapid ? { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey } : {}),
  ...(anthropicKey ? { ANTHROPIC_API_KEY: anthropicKey } : {}),
};
for (const [key, value] of Object.entries(values)) {
  let changed = false;
  for (const target of ["production", "preview", "development"]) {
    // Never rotate an existing secret silently; only an explicitly passed API key overwrites.
    if (keys.get(key)?.has(target) && !(key === "ANTHROPIC_API_KEY" && anthropicKey)) continue;
    const sensitive = target === "development" || key.startsWith("VAPID_PUBLIC") ? ["--no-sensitive"] : ["--sensitive"];
    vercel(["env", "add", key, target, "--value", value, "--yes", "--force", ...sensitive]);
    changed = true;
  }
  console.log(`  ${key} ${changed ? "set" : "already set"}.`);
}
if (!anthropicKey && !keys.has("ANTHROPIC_API_KEY")) {
  console.log("  ! ANTHROPIC_API_KEY not set: the app works, but Pip and booking emails won't until you add it\n" +
    `    (node scripts/setup.mjs --project ${project} --user ... --anthropic-key sk-ant-...).`);
}

// ── 5. Tables, accounts, trip ───────────────────────────────────────────────
step("Creating the database tables");
vercel(["env", "pull", ".env", "--yes", "--environment", "development"]);
run("npm", ["run", "db:migrate", "--silent"]);

step("Accounts");
const passwords = [];
const existing = spawnSync("node", ["--env-file=.env", "-e", `
  const postgres = require("postgres");
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
  sql\`select email from users\`.then((r) => { console.log(JSON.stringify(r.map((x) => x.email))); return sql.end(); });
`], { encoding: "utf8" });
const have = new Set(existing.status === 0 ? JSON.parse(existing.stdout.trim() || "[]") : []);
for (const u of users) {
  if (have.has(u.email)) {
    console.log(`  ${u.email} already exists (password unchanged; reset with npm run user:create -- ${u.email} ${u.name}).`);
    continue;
  }
  const password = randomBytes(9).toString("base64url");
  run("npm", ["run", "user:create", "--silent", "--", u.email, u.name], { NEW_USER_PASSWORD: password });
  passwords.push({ ...u, password });
}

step("Trip");
const tripArgs = [];
if (args.trip) tripArgs.push("--name", args.trip);
if (args.start) tripArgs.push("--start", args.start);
if (args.end) tripArgs.push("--end", args.end);
if (args.destinations) tripArgs.push("--destinations", args.destinations);
if (args.passport) tripArgs.push("--passport", args.passport.toUpperCase());
if (args.currency) tripArgs.push("--currency", args.currency.toUpperCase());
run("npm", ["run", "trip:set", "--silent", "--", ...tripArgs]);

// ── 6. Deploy ───────────────────────────────────────────────────────────────
step("Deploying to production (takes about a minute)");
const deploy = vercel(["deploy", "--prod", "--yes"]);
const inspect = vercel(["projects", "inspect", project], { allowFail: true }).out;
const domain = inspect.match(/https:\/\/[a-z0-9.-]+\.vercel\.app/)?.[0] || deploy.out.match(/https:\/\/\S+\.vercel\.app/g)?.pop();

// ── 7. Hourly reminders (GitHub Actions) ────────────────────────────────────
step("Hourly reminders (GitHub Actions)");
const env = Object.fromEntries(readFileSync(".env", "utf8").split("\n").map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
if (!hasGh || !remote || !domain) {
  console.log("  Skipped (needs the GitHub CLI logged in, a GitHub remote and the site URL).\n" +
    "  To switch reminders on later: in the GitHub repo, add the variable APP_URL (your site URL) and the secret\n" +
    "  CRON_SECRET (same value as in Vercel) under Settings → Secrets and variables → Actions.");
} else if (!env.CRON_SECRET) {
  console.log("  Skipped: CRON_SECRET isn't in the pulled .env. Set it on GitHub by hand (see README → Reminders).");
} else {
  const v = spawnSync("gh", ["variable", "set", "APP_URL", "--body", domain], { stdio: "inherit" });
  const s = spawnSync("gh", ["secret", "set", "CRON_SECRET", "--body", env.CRON_SECRET], { stdio: "inherit" });
  console.log(v.status === 0 && s.status === 0 ? "  On: the Reminders workflow pings the app every hour." : "  Couldn't set them; see README → Reminders.");
}

console.log(`
✓ Done.

  App: ${domain ?? "(see the Vercel dashboard)"}
${passwords.map((p) => `  ${p.name}: ${p.email} / ${p.password}`).join("\n") || "  (no new accounts)"}

  Passwords are shown only now. Each person can sign in and add the app to their phone's home screen.
  Optional next step: booking-email forwarding (README → Booking emails).
`);
