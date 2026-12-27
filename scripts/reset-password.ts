// Usage: npm run user:password        (the database in .env)
//        npm run user:password:live   (the deployed app's database)
// Pick an existing account and give it a new password. Typing stays hidden.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { asc, eq } from "drizzle-orm";

// `vercel env run` lets the local .env win over the deployed settings, so DATABASE_URL would be
// the local one. POSTGRES_URL is the same live database and isn't in .env.
if (process.argv.includes("--live")) {
  const live = process.env.POSTGRES_URL;
  if (!live) fail("Couldn't get the live database's address from Vercel. Nothing changed.");
  if (/@(localhost|127\.0\.0\.1|\[::1\]|db)[:/]/.test(live)) fail("That's a local database, not the live one. Nothing changed.");
  process.env.DATABASE_URL = live;
  delete process.env.APP_DATABASE_URL;
}
// Loaded after the choice above, because db.ts connects using it.
const { db, schema } = await import("../server/db.js");
const { hashPassword, MAX_PASSWORD_CHARS } = await import("../server/auth.js");

// One reader for every question: opening a new one each time can lose what was typed in between.
let muted = false;
const output = new Writable({
  write(chunk, _enc, done) {
    if (!muted) process.stdout.write(chunk);
    done();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: true });
rl.on("SIGINT", () => fail("\nStopped. Nothing changed."));

const users = await db
  .select({ id: schema.users.id, email: schema.users.email, name: schema.users.name })
  .from(schema.users)
  .orderBy(asc(schema.users.email))
  .catch((e: Error) => fail(`Couldn't read the accounts: ${(e.cause as { code?: string } | undefined)?.code ?? e.message}. Nothing changed.`));
if (!users.length) fail("No accounts in this database. Create one with npm run user:create.");

console.log(`\n${users.map((u, i) => `  ${i + 1}. ${u.name} (${u.email})`).join("\n")}\n`);
const user = users[Number(await ask("Whose password? Type the number: ")) - 1];
if (!user) fail("That number isn't in the list. Nothing changed.");

const password = await ask(`New password for ${user.name} (10+ characters, hidden while you type): `, true);
if (password.length < 10 || password.length > MAX_PASSWORD_CHARS) fail(`Use 10 to ${MAX_PASSWORD_CHARS} characters. Nothing changed.`);
if ((await ask("Same password again: ", true)) !== password) fail("Those didn't match. Nothing changed.");

await db.update(schema.users).set({ passwordHash: await hashPassword(password) }).where(eq(schema.users.id, user.id));
// Wrong guesses made before the reset shouldn't keep them out.
await db.delete(schema.loginFailures).where(eq(schema.loginFailures.email, user.email));
console.log(`Done. ${user.name} can sign in with the new password now.`);
process.exit(0);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function ask(question: string, hidden = false) {
  if (hidden) process.stdout.write(question);
  muted = hidden;
  const answer = await rl.question(hidden ? "" : question);
  muted = false;
  if (hidden) process.stdout.write("\n");
  return answer;
}
