import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema.js";

// APP_DATABASE_URL, when set, is a login that can only read and write rows (see
// scripts/db-app-role.ts), so the running app never holds the owner's rights to drop
// tables or create roles. Migrations keep using DATABASE_URL.
const url = process.env.APP_DATABASE_URL || process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

/** TLS with the server's certificate checked, for anything that isn't the local dev database. */
export function sslFor(connection: string): "verify-full" | false {
  try {
    return ["localhost", "127.0.0.1", "::1", "db"].includes(new URL(connection).hostname) ? false : "verify-full";
  } catch {
    return "verify-full";
  }
}

// prepare:false keeps us compatible with Neon's pooled (pgbouncer) endpoint.
// Reused across invocations of a warm serverless instance.
const client = postgres(url, { prepare: false, max: 5, ssl: sslFor(url) });

export const db = drizzle(client, { schema });
export { schema };
