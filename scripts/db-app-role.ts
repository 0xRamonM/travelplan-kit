// Optional hardening: give the running app a database login that can only read and
// write rows, instead of the owner login that can also drop tables and create roles.
//
//   npm run db:app-role            creates (or re-keys) the role and prints its connection URL
//
// Put the printed URL in the APP_DATABASE_URL env var (Production, marked sensitive) and
// redeploy. Migrations keep using DATABASE_URL. Running it again issues a new password.
// The URL is the only output on stdout, so it can be piped straight into `vercel env add`.
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { sslFor } from "../server/db.js";

const ROLE = "travelplan_app";
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const sql = postgres(url, { max: 1, ssl: sslFor(url), onnotice: () => {} });
const password = randomBytes(24).toString("base64url");
const [{ owner, db }] = await sql<{ owner: string; db: string }[]>`select current_user as owner, current_database() as db`;

const exists = (await sql`select 1 from pg_roles where rolname = ${ROLE}`).length > 0;
// Identifiers can't be parameters; ROLE is a constant and the password is base64url.
await sql.unsafe(`${exists ? "alter" : "create"} role ${ROLE} with login password '${password}' nosuperuser nocreatedb nocreaterole noreplication nobypassrls`);
await sql.unsafe(`revoke all on database "${db}" from ${ROLE}`);
await sql.unsafe(`grant connect on database "${db}" to ${ROLE}`);
await sql.unsafe(`grant usage on schema public to ${ROLE}`);
await sql.unsafe(`grant select, insert, update, delete on all tables in schema public to ${ROLE}`);
await sql.unsafe(`grant usage, select on all sequences in schema public to ${ROLE}`);
// Tables that future migrations create (as the owner) get the same rights.
await sql.unsafe(`alter default privileges for role "${owner}" in schema public grant select, insert, update, delete on tables to ${ROLE}`);
await sql.unsafe(`alter default privileges for role "${owner}" in schema public grant usage, select on sequences to ${ROLE}`);
await sql.end();

// The app connects through the pooled host when there is one.
const out = new URL(process.env.DATABASE_URL || url);
out.username = ROLE;
out.password = password;
console.error(`${exists ? "Re-keyed" : "Created"} role ${ROLE}: rows only, no schema changes.`);
process.stdout.write(out.toString());
