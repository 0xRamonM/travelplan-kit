// The app's cryptography, all of it from the browser's own Web Crypto.
//
// Face ID gives a secret per passkey and purpose (src/lib/passkey.ts). From those:
//   "app" secret       --> the key for everything this device keeps for offline use
//   "documents" secret --> seals this passkey's private key (ECDH P-256)
//
// Documents:
//   file, details --AES-256-GCM--> document key --> vault key --> each person's public key
//   vault key     --HKDF--------> proof (shown to the server to be allowed to change anything)
//
// None of those keys leave the device unsealed. Each sealed value is bound to what it is
// and what it belongs to, so stored values can't be swapped around.
export type Bytes = Uint8Array<ArrayBuffer>;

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
  local: (name: string) => `travelplan:v2:local:${name}`,
  privateKey: (passkeyId: string) => `travelplan:v2:private:${passkeyId}`,
  member: (vaultId: string, version: number, passkeyId: string) => `travelplan:v2:member:${vaultId}:${version}:${passkeyId}`,
  cert: (vaultId: string, version: number, passkeyId: string) => `travelplan:v2:cert:${vaultId}:${version}:${passkeyId}`,
  docKey: (docId: string) => `travelplan:v2:dockey:${docId}`,
  meta: (docId: string) => `travelplan:v2:meta:${docId}`,
  file: (docId: string) => `travelplan:v2:file:${docId}`,
};

const hkdf = (secret: Bytes) => crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey", "deriveBits"]);
const hkdfParams = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) });

/** An encryption key from a high-entropy secret (the vault key, or what Face ID unlocks). */
export async function keyFromSecret(secret: Bytes, info: string): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(hkdfParams(info), await hkdf(secret), { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export type OpenVault = { secret: Bytes; key: CryptoKey; proof: string };

export async function openVault(secret: Bytes): Promise<OpenVault> {
  const proof = await crypto.subtle.deriveBits(hkdfParams("travelplan:v2:proof"), await hkdf(secret), 256);
  return { secret, key: await keyFromSecret(secret, "travelplan:v2:vault"), proof: toB64(new Uint8Array(proof)) };
}

export const sealJson = async (key: CryptoKey, value: unknown, label: string) => toB64(await seal(key, enc.encode(JSON.stringify(value)), label));
export const openJson = async <T>(key: CryptoKey, sealed: string, label: string) => JSON.parse(dec.decode(await open(key, fromB64(sealed), label))) as T;

/** A document's own key, ready to use. */
export const documentKey = (raw: Bytes) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

// ---- Sealing to a person ----

const EC = { name: "ECDH", namedCurve: "P-256" };
const POINT = 65; // an uncompressed P-256 public key

export async function newKeyPair(): Promise<{ publicKey: string; privateKey: Bytes }> {
  const pair = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
  return {
    publicKey: toB64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
    privateKey: new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
  };
}

async function sharedKey(privateKey: CryptoKey, theirs: Bytes, ephemeral: Bytes, recipient: Bytes): Promise<CryptoKey> {
  const pub = await crypto.subtle.importKey("raw", theirs, EC, false, []);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, privateKey, 256));
  return keyFromSecret(bits, `travelplan:v2:to:${toB64(ephemeral)}:${toB64(recipient)}`);
}

/** Only the holder of the matching private key can open this. */
export async function sealTo(publicKey: string, data: Bytes, label: string): Promise<string> {
  const recipient = fromB64(publicKey);
  const once = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
  const ephemeral = new Uint8Array(await crypto.subtle.exportKey("raw", once.publicKey));
  const sealed = await seal(await sharedKey(once.privateKey, recipient, ephemeral, recipient), data, label);
  const out = new Uint8Array(POINT + sealed.length);
  out.set(ephemeral);
  out.set(sealed, POINT);
  return toB64(out);
}

export async function openSealedTo(mine: { publicKey: string; privateKey: CryptoKey }, sealed: string, label: string): Promise<Bytes> {
  const all = fromB64(sealed);
  const ephemeral = all.slice(0, POINT);
  return open(await sharedKey(mine.privateKey, ephemeral, ephemeral, fromB64(mine.publicKey)), all.slice(POINT), label);
}

export const importPrivateKey = (pkcs8: Bytes) => crypto.subtle.importKey("pkcs8", pkcs8, EC, false, ["deriveBits"]);

/**
 * Twelve digits both phones show before access is approved. If anyone had swapped the
 * newcomer's key on the way, the numbers would differ. Slow on purpose, so a key that
 * happens to give the same number can't be searched for.
 */
export async function matchNumber(vaultId: string, passkeyId: string, publicKey: string, rounds = 1_000_000): Promise<string> {
  const base = await crypto.subtle.importKey("raw", enc.encode(`${vaultId}:${passkeyId}:${publicKey}`), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode("travelplan:v2:match"), iterations: rounds }, base, 64);
  const n = new DataView(bits).getBigUint64(0) % 1_000_000_000_000n;
  return n.toString().padStart(12, "0").replace(/(\d{4})(?=\d)/g, "$1 ");
}
