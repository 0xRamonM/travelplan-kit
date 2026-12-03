// Pip's long-term memory, backed by the pip_memories table.
// Implements the commands of Claude's memory tool (memory_20250818) over virtual
// files under /memories. Folders are implied by paths; there are no empty folders.
import { asc, eq, like, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db.js";

export const ROOT = "/memories";
const MAX_FILE_CHARS = 20_000;
const MAX_FILES = 60;
const MAX_TOTAL_CHARS = 120_000;
/** Notes up to this size go straight into Pip's instructions on every message. */
const PROMPT_BUDGET_CHARS = 12_000;

export const memoryCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("view"), path: z.string(), view_range: z.array(z.number().int()).length(2).optional() }),
  z.object({ command: z.literal("create"), path: z.string(), file_text: z.string() }),
  z.object({ command: z.literal("str_replace"), path: z.string(), old_str: z.string(), new_str: z.string() }),
  z.object({ command: z.literal("insert"), path: z.string(), insert_line: z.number().int(), insert_text: z.string() }),
  z.object({ command: z.literal("delete"), path: z.string() }),
  z.object({ command: z.literal("rename"), old_path: z.string(), new_path: z.string() }),
]);
export type MemoryCommand = z.infer<typeof memoryCommandSchema>;

class MemoryError extends Error {}

/** Normalises a path and keeps it inside /memories. */
export function cleanPath(raw: string): string {
  const p = raw.trim().replace(/\/+/g, "/").replace(/\/$/, "");
  if (!p.startsWith(ROOT) || (p.length > ROOT.length && p[ROOT.length] !== "/")) {
    throw new MemoryError(`Paths must be inside ${ROOT}`);
  }
  const parts = p.split("/").slice(2);
  if (parts.some((s) => s === "" || s === "." || s === ".." || /[\\\0%]/.test(s) || s.length > 100)) {
    throw new MemoryError(`Invalid path: ${raw}`);
  }
  return p || ROOT;
}

const childPattern = (dir: string) => `${dir.replace(/[\\%_]/g, "\\$&")}/%`;

async function getFile(path: string) {
  return db.query.pipMemories.findFirst({ where: eq(schema.pipMemories.path, path) });
}

async function filesUnder(dir: string) {
  return db
    .select()
    .from(schema.pipMemories)
    .where(dir === ROOT ? like(schema.pipMemories.path, `${ROOT}/%`) : like(schema.pipMemories.path, childPattern(dir)))
    .orderBy(asc(schema.pipMemories.path));
}

async function checkLimits(path: string, content: string) {
  if (content.length > MAX_FILE_CHARS) throw new MemoryError(`A memory file can hold at most ${MAX_FILE_CHARS} characters. Split it or trim it.`);
  const all = await filesUnder(ROOT);
  const others = all.filter((f) => f.path !== path);
  if (others.length >= MAX_FILES && others.length === all.length) throw new MemoryError(`Memory is full (${MAX_FILES} files). Merge or delete some first.`);
  const total = others.reduce((n, f) => n + f.content.length, 0) + content.length;
  if (total > MAX_TOTAL_CHARS) throw new MemoryError("Memory is full. Trim or merge some notes first.");
}

async function write(path: string, content: string, userId: string | null) {
  await checkLimits(path, content);
  await db
    .insert(schema.pipMemories)
    .values({ path, content, updatedBy: userId })
    .onConflictDoUpdate({ target: schema.pipMemories.path, set: { content, updatedBy: userId, updatedAt: new Date() } });
}

const numbered = (lines: string[], from: number) => lines.map((l, i) => `${String(from + i).padStart(6)}\t${l}`).join("\n");

async function view(path: string, range?: number[]): Promise<string> {
  const file = path === ROOT ? null : await getFile(path);
  if (file) {
    const lines = file.content.split("\n");
    if (!range) return `Here's the content of ${path} with line numbers:\n${numbered(lines, 1)}`;
    const [start, end] = range;
    const from = Math.max(1, start);
    const to = end === -1 ? lines.length : Math.min(lines.length, end);
    if (from > lines.length || to < from) throw new MemoryError(`Invalid view_range for a file with ${lines.length} lines`);
    return `Here's the content of ${path} (lines ${from}-${to}):\n${numbered(lines.slice(from - 1, to), from)}`;
  }
  const files = await filesUnder(path);
  if (!files.length && path !== ROOT) throw new MemoryError(`The path ${path} does not exist`);
  const listing = files.map((f) => `${f.content.length}\t${f.path}`).join("\n");
  return `Here are the files in ${path} (size in characters, path):\n${listing || "(empty)"}`;
}

async function run(cmd: MemoryCommand, userId: string | null): Promise<string> {
  switch (cmd.command) {
    case "view":
      return view(cleanPath(cmd.path), cmd.view_range);
    case "create": {
      const path = cleanPath(cmd.path);
      if (path === ROOT) throw new MemoryError("Give the file a name inside /memories");
      if ((await filesUnder(path)).length) throw new MemoryError(`${path} is a folder`);
      await write(path, cmd.file_text, userId);
      return `File created successfully at: ${path}`;
    }
    case "str_replace": {
      const path = cleanPath(cmd.path);
      const file = await getFile(path);
      if (!file) throw new MemoryError(`The file ${path} does not exist`);
      const count = file.content.split(cmd.old_str).length - 1;
      if (count === 0) throw new MemoryError(`No replacement was performed: old_str was not found verbatim in ${path}`);
      if (count > 1) throw new MemoryError(`No replacement was performed: old_str appears ${count} times in ${path}; make it unique`);
      await write(path, file.content.replace(cmd.old_str, () => cmd.new_str), userId);
      return `The memory file ${path} has been edited.`;
    }
    case "insert": {
      const path = cleanPath(cmd.path);
      const file = await getFile(path);
      if (!file) throw new MemoryError(`The file ${path} does not exist`);
      const lines = file.content.split("\n");
      if (cmd.insert_line < 0 || cmd.insert_line > lines.length) throw new MemoryError(`insert_line must be between 0 and ${lines.length}`);
      lines.splice(cmd.insert_line, 0, ...cmd.insert_text.replace(/\n$/, "").split("\n"));
      await write(path, lines.join("\n"), userId);
      return `The memory file ${path} has been edited.`;
    }
    case "delete": {
      const path = cleanPath(cmd.path);
      if (path === ROOT) throw new MemoryError("The memory folder itself can't be deleted; delete files inside it");
      const deleted = await db
        .delete(schema.pipMemories)
        .where(or(eq(schema.pipMemories.path, path), like(schema.pipMemories.path, childPattern(path))))
        .returning({ id: schema.pipMemories.id });
      if (!deleted.length) throw new MemoryError(`The path ${path} does not exist`);
      return `Successfully deleted ${path}`;
    }
    case "rename": {
      const from = cleanPath(cmd.old_path);
      const to = cleanPath(cmd.new_path);
      if (from === ROOT || to === ROOT) throw new MemoryError("Can't rename the memory folder itself");
      if (await getFile(to)) throw new MemoryError(`The destination ${to} already exists`);
      const file = await getFile(from);
      if (file) {
        await db.update(schema.pipMemories).set({ path: to, updatedBy: userId, updatedAt: new Date() }).where(eq(schema.pipMemories.id, file.id));
        return `Successfully renamed ${from} to ${to}`;
      }
      const files = await filesUnder(from);
      if (!files.length) throw new MemoryError(`The path ${from} does not exist`);
      for (const f of files) {
        await db.update(schema.pipMemories).set({ path: to + f.path.slice(from.length), updatedAt: new Date() }).where(eq(schema.pipMemories.id, f.id));
      }
      return `Successfully renamed ${from} to ${to}`;
    }
  }
}

/** Runs one memory tool call. Errors come back as text for Claude to read. */
export async function runMemory(input: unknown, userId: string | null): Promise<{ ok: boolean; text: string; mutates: boolean }> {
  const parsed = memoryCommandSchema.safeParse(input);
  if (!parsed.success) return { ok: false, mutates: false, text: "Error: invalid memory command" };
  try {
    return { ok: true, mutates: parsed.data.command !== "view", text: await run(parsed.data, userId) };
  } catch (err) {
    if (err instanceof MemoryError) return { ok: false, mutates: false, text: `Error: ${err.message}` };
    console.error("memory tool failed", err);
    return { ok: false, mutates: false, text: "Error: memory is unavailable right now" };
  }
}

export function memoryLabel(input: unknown): string {
  const parsed = memoryCommandSchema.safeParse(input);
  if (!parsed.success) return "Checking notes";
  return parsed.data.command === "view" ? "Checking notes" : parsed.data.command === "delete" ? "Forgetting something" : "Remembering that";
}

/** Everything Pip remembers, for its instructions (whole files while they fit, a listing beyond that). */
export async function memoryForPrompt(): Promise<string> {
  const files = await filesUnder(ROOT);
  if (!files.length) return "(nothing saved yet)";
  let used = 0;
  const parts: string[] = [];
  for (const f of files) {
    if (used + f.content.length <= PROMPT_BUDGET_CHARS) {
      parts.push(`<file path="${f.path}">\n${f.content}\n</file>`);
      used += f.content.length;
    } else {
      parts.push(`<file path="${f.path}" chars="${f.content.length}">(not shown; view it with the memory tool)</file>`);
    }
  }
  return parts.join("\n");
}

// ---- For the Settings page ----

export async function listMemories() {
  const rows = await db.query.pipMemories.findMany({ orderBy: asc(schema.pipMemories.path) });
  return rows.map((r) => ({ path: r.path, content: r.content, updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString() }));
}

export async function saveMemory(rawPath: string, content: string, userId: string) {
  const path = cleanPath(rawPath);
  if (path === ROOT) throw new MemoryError("Give the file a name");
  await write(path, content, userId);
}

export async function deleteMemory(rawPath: string) {
  await db.delete(schema.pipMemories).where(eq(schema.pipMemories.path, cleanPath(rawPath)));
}

export { MemoryError };
