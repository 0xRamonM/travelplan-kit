import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

// On Vercel, only production builds touch the schema: a preview build of some other
// branch must never migrate the database the live app is using.
if (process.env.VERCEL && process.env.VERCEL_ENV !== "production") {
  console.log(`migrations skipped (${process.env.VERCEL_ENV ?? "unknown"} build)`);
  process.exit(0);
}
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const local = ["localhost", "127.0.0.1", "::1", "db"].includes(new URL(url).hostname);
const client = postgres(url, { max: 1, ssl: local ? false : "verify-full", onnotice: () => {} }); // "already exists, skipping" notices are expected on re-runs
await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
await client.end();
console.log("migrations applied");
