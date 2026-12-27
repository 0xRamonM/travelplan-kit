// Diary photos and recordings. On Vercel they live in a private Blob store: its addresses
// open nothing by themselves, so every file is read through the app, after sign-in.
// Anywhere else (local development) they are files in .data/.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { del, get, put } from "@vercel/blob";

const onBlob = () => Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
const DIR = process.env.FILES_DIR || ".data";
const nameOf = (id: string) => `diary/${id}`;

export const filesReady = () => onBlob() || !process.env.VERCEL;

export async function saveFile(id: string, data: Buffer, type: string): Promise<void> {
  if (onBlob()) {
    await put(nameOf(id), data, { access: "private", contentType: type, allowOverwrite: true });
    return;
  }
  await mkdir(join(DIR, "diary"), { recursive: true });
  await writeFile(join(DIR, nameOf(id)), data);
}

export async function readStoredFile(id: string): Promise<ReadableStream<Uint8Array> | Buffer | null> {
  if (onBlob()) {
    const r = await get(nameOf(id), { access: "private" });
    return r?.statusCode === 200 ? r.stream : null;
  }
  return readFile(join(DIR, nameOf(id))).catch(() => null);
}

export async function deleteFile(id: string): Promise<void> {
  if (onBlob()) await del(nameOf(id));
  else await rm(join(DIR, nameOf(id)), { force: true });
}
