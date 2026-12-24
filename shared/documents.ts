// What the server sees of a document. Everything named `key` or `meta`, and the file
// itself, is encrypted on the phone.
export type SealedDocument = {
  id: string;
  key: string;
  meta: string;
  size: number;
  parts: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};
/** A passkey that has, or is asking for, access to Documents. */
export type DocMember = {
  passkeyId: string;
  userId: string;
  provider: string | null;
  publicKey: string;
  approved: boolean;
  /** Made by whoever approved, with the vault key */
  cert: string | null;
  requestedAt: string | null;
};
export type DocumentsResponse = {
  vault: { id: string; version: number; rotate: boolean } | null;
  /** This device's own keys, once it has asked for access */
  mine: { passkeyId: string; publicKey: string; privateKey: string; vaultKey: string | null } | null;
  members: DocMember[];
  documents: SealedDocument[];
};

// Vercel caps request and response bodies at 4.5 MB, so files travel in parts.
export const PART_BYTES = 3 * 1024 * 1024;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_VAULT_BYTES = 200 * 1024 * 1024;
export const MAX_DOCUMENTS = 200;
// AES-GCM adds a 12-byte nonce and a 16-byte tag to each file.
export const SEAL_OVERHEAD = 28;
export const partCount = (size: number) => Math.ceil(size / PART_BYTES);
export const PROOF_HEADER = "x-vault-proof";
