// The cryptography behind Documents, all of it from the browser's own Web Crypto.
//
//   passphrase --PBKDF2--> wrapping key --AES-GCM--> vault key (32 random bytes)
//   vault key  --HKDF----> file key (AES-256-GCM: names and files)
//              --HKDF----> proof (shown to the server to be allowed to change anything)
//
// The passphrase and the vault key never leave the device. Each sealed value is bound to
// what it is and which document it belongs to, so stored values can't be swapped around.
export type Bytes = Uint8Array<ArrayBuffer>;

export const ITERATIONS = 1_000_000;
const NONCE = 12;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const randomBytes = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));

export function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(s: string): Bytes {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

export async function seal(key: CryptoKey, data: Bytes, label: string): Promise<Bytes> {
  const iv = randomBytes(NONCE);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(label) }, key, data));
  const out = new Uint8Array(NONCE + sealed.length);
  out.set(iv);
  out.set(sealed, NONCE);
  return out;
}

/** Throws if the key or label is wrong, or a single bit was changed. */
export async function open(key: CryptoKey, sealed: Bytes, label: string): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, NONCE), additionalData: enc.encode(label) }, key, sealed.subarray(NONCE)),
  );
}

export const labels = {
  key: (vaultId: string) => `travelplan:v1:key:${vaultId}`,
  passkey: (vaultId: string) => `travelplan:v1:passkey:${vaultId}`,
  meta: (docId: string) => `travelplan:v1:meta:${docId}`,
  file: (docId: string) => `travelplan:v1:file:${docId}`,
};

/** Typed on different keyboards, the same passphrase must give the same key. */
export const normalizePassphrase = (p: string) => p.normalize("NFKC").trim().replace(/\s+/g, " ");

export async function keyFromPassphrase(passphrase: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(normalizePassphrase(passphrase)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const hkdf = (secret: Bytes) => crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey", "deriveBits"]);
const hkdfParams = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) });

/** An encryption key from a high-entropy secret (the vault key, or what Face ID unlocks). */
export async function keyFromSecret(secret: Bytes, info: string): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(hkdfParams(info), await hkdf(secret), { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export type OpenVault = { secret: Bytes; fileKey: CryptoKey; proof: string };

export async function openVault(secret: Bytes): Promise<OpenVault> {
  const proof = await crypto.subtle.deriveBits(hkdfParams("travelplan:v1:proof"), await hkdf(secret), 256);
  return { secret, fileKey: await keyFromSecret(secret, "travelplan:v1:files"), proof: toB64(new Uint8Array(proof)) };
}

export async function lockKey(secret: Bytes, passphrase: string, vaultId: string, iterations = ITERATIONS) {
  const salt = randomBytes(16);
  const kek = await keyFromPassphrase(passphrase, salt, iterations);
  return { salt: toB64(salt), iterations, wrappedKey: toB64(await seal(kek, secret, labels.key(vaultId))) };
}

/** null when the passphrase is wrong. */
export async function unlockKey(v: { id: string; salt: string; iterations: number; wrappedKey: string }, passphrase: string): Promise<Bytes | null> {
  const kek = await keyFromPassphrase(passphrase, fromB64(v.salt), v.iterations);
  return open(kek, fromB64(v.wrappedKey), labels.key(v.id)).catch(() => null);
}

export const sealJson = async (key: CryptoKey, value: unknown, label: string) => toB64(await seal(key, enc.encode(JSON.stringify(value)), label));
export const openJson = async <T>(key: CryptoKey, sealed: string, label: string) => JSON.parse(dec.decode(await open(key, fromB64(sealed), label))) as T;

/** A strong passphrase that can be read aloud and typed on a phone, e.g. "tuvaru-kemisa-balupe-nirafa" (72 bits). */
export function suggestPassphrase(): string {
  const consonants = "bdfgklmnprstvzhj"; // 16
  const vowels = "aeiu"; // 4
  // 64 syllables = 6 bits each, 12 of them; masking a byte keeps every syllable equally likely
  const syllables = [...randomBytes(12)].map((b) => consonants[(b >> 2) & 15] + vowels[b & 3]);
  return [0, 3, 6, 9].map((i) => syllables.slice(i, i + 3).join("")).join("-");
}

export const MIN_PASSPHRASE = 14;
export function passphraseProblem(p: string): string | null {
  const n = normalizePassphrase(p);
  if (n.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters`;
  if (new Set(n.toLowerCase()).size < 7) return "Too repetitive, mix it up a bit";
  if (/^\d+$/.test(n)) return "Numbers alone are too easy to guess";
  return null;
}
