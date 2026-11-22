#!/usr/bin/env node
// Fails if tracked files (or extra text, e.g. commit messages) contain secrets or personal terms.
// Used before mirroring a private instance's code to a public repo, and handy before any push.
//
//   node scripts/leak-guard.mjs [--dir <path>] [--text-file <path>]
//
// Personal terms come from the LEAK_DENYLIST env var or a gitignored `.leak-denylist` file:
// one term per line, case-insensitive; prefix a line with `re:` for a regex; `#` starts a comment.
// Matches are reported by file, line and rule number only, so the terms never show up in logs.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { dir: { type: "string", default: "." }, "text-file": { type: "string" } } });
const dir = values.dir;

const SECRET_PATTERNS = [
  ["Anthropic key", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["Resend key", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{8,}/],
  ["Svix/Resend webhook secret", /whsec_[A-Za-z0-9+/=]{20,}/],
  ["Neon password", /npg_[A-Za-z0-9]{8,}/],
  ["Postgres URL with a real password", /postgres(?:ql)?:\/\/(?!travelplan:travelplan@|user:password@|USER:PASSWORD@)[^\s:@/]+:[^\s@/]{6,}@/],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/],
  ["Vercel token", /\bvc[pk]_[A-Za-z0-9]{20,}/],
  ["AWS key", /\bAKIA[0-9A-Z]{16}\b/],
];

const rawList = process.env.LEAK_DENYLIST ?? (existsSync(join(dir, ".leak-denylist")) ? readFileSync(join(dir, ".leak-denylist"), "utf8") : "");
const personal = rawList
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"))
  .map((l) => (l.startsWith("re:") ? new RegExp(l.slice(3), "i") : new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")));

const SKIP = [/^package-lock\.json$/, /^\.leak-denylist$/, /\.(png|jpe?g|gif|webp|ico|woff2?|mp4|pdf)$/i];

let files;
try {
  files = execFileSync("git", ["ls-files", "-z"], { cwd: dir, encoding: "utf8" }).split("\0").filter(Boolean);
} catch {
  console.error("leak-guard: not a git checkout; pass --dir <repo>");
  process.exit(2);
}

const findings = [];
function scan(label, text) {
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const [name, re] of SECRET_PATTERNS) if (re.test(line)) findings.push(`${label}:${i + 1}  secret (${name})`);
    personal.forEach((re, n) => {
      if (re.test(line)) findings.push(`${label}:${i + 1}  personal term #${n + 1}`);
    });
  });
}

for (const f of files) {
  if (SKIP.some((re) => re.test(f))) continue;
  const p = join(dir, f);
  if (!existsSync(p) || statSync(p).size > 2_000_000) continue;
  scan(f, readFileSync(p, "utf8"));
  personal.forEach((re, n) => {
    if (re.test(f)) findings.push(`${f}  file name matches personal term #${n + 1}`);
  });
}
if (values["text-file"]) scan("(commit messages)", readFileSync(values["text-file"], "utf8"));

if (findings.length) {
  console.error(`leak-guard: ${findings.length} problem(s):\n  ${findings.join("\n  ")}`);
  process.exit(1);
}
console.log(`leak-guard: ${files.length} files clean (${SECRET_PATTERNS.length} secret patterns, ${personal.length} personal terms).`);
