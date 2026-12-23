// What the server sees of a document. `meta` and the file itself are encrypted on the phone.
export type VaultInfo = { id: string; salt: string; iterations: number; wrappedKey: string };
export type SealedDocument = {
  id: string;
  meta: string;
  size: number;
  parts: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};
export type DocumentsResponse = { vault: VaultInfo | null; documents: SealedDocument[] };

// Vercel caps request and response bodies at 4.5 MB, so files travel in parts.
export const PART_BYTES = 3 * 1024 * 1024;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_VAULT_BYTES = 200 * 1024 * 1024;
export const MAX_DOCUMENTS = 200;
export const MIN_ITERATIONS = 600_000;
// AES-GCM adds a 12-byte nonce and a 16-byte tag to each file.
export const SEAL_OVERHEAD = 28;
export const partCount = (size: number) => Math.ceil(size / PART_BYTES);
export const PROOF_HEADER = "x-vault-proof";
