# travelplan

A shared trip planner (Vite + React, Hono on Vercel, Neon Postgres, Claude). See README.md for what it does.

**Not set up yet?** If there's no `.vercel/project.json` and the user asks to set it up, make it work, deploy it or similar, follow `SETUP.md`. It needs one message from them, and you do the rest. `/setup` runs the same runbook.

Working on the code: see "Notes for agents" at the end of README.md. In short:

- `npm run typecheck` and `npm run build` must pass.
- Never put personal details (names, emails, the trip, destinations, passport, deployed URLs) in code, docs, seeds or commit messages; they belong in the database and env vars. Run `npm run leak:check` before pushing.
- Schema changes: edit `server/schema.ts`, `npm run db:generate`, commit the new `drizzle/` file. Deploys run migrations.
