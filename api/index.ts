// Vercel Function: every /api/* request is rewritten here (see vercel.json).
import { handle } from "hono/vercel";
import app from "../server/app.js";

const handler = handle(app);
export const GET = handler;
export const POST = handler;
export const PATCH = handler;
export const PUT = handler;
export const DELETE = handler;
