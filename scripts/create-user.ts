// Usage: npm run user:create -- <email> <name> [color]
// Prompts for the password so it never lands in shell history.
import { createInterface } from "node:readline/promises";
import { eq } from "drizzle-orm";
import { db, schema } from "../server/db.js";
import { hashPassword } from "../server/auth.js";

const [email, name, color] = process.argv.slice(2);
if (!email || !name) {
  console.error("Usage: npm run user:create -- <email> <name> [color]");
  process.exit(1);
}

const password = process.env.NEW_USER_PASSWORD ?? (await ask("Password (min 10 chars): "));
if (password.length < 10) {
  console.error("Password must be at least 10 characters");
  process.exit(1);
}

const passwordHash = await hashPassword(password);
const normalized = email.trim().toLowerCase();
const existing = await db.query.users.findFirst({ where: eq(schema.users.email, normalized) });
if (existing) {
  await db.update(schema.users).set({ passwordHash, name, ...(color ? { color } : {}) }).where(eq(schema.users.id, existing.id));
  console.log(`Updated ${normalized}`);
} else {
  await db.insert(schema.users).values({ email: normalized, name, passwordHash, ...(color ? { color } : {}) });
  console.log(`Created ${normalized}`);
}
process.exit(0);

async function ask(q: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(q);
  rl.close();
  return a;
}
