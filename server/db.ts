import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

// prepare:false keeps us compatible with Neon's pooled (pgbouncer) endpoint.
// Reused across invocations of a warm serverless instance.
const client = postgres(url, { prepare: false, max: 5 });

export const db = drizzle(client, { schema });
export { schema };
