// Face ID, Touch ID or fingerprint, through a passkey. One approval gives two things:
//   - a signature over a challenge, which a server can check (signing in)
//   - a secret that never changes for this passkey (the WebAuthn "PRF" extension), which
//     encrypts what's stored on the device, with or without a connection
import type { Bytes } from "./vault-crypto.js";

type Prf = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };
const prfInput = (salt: Bytes) => ({ prf: { eval: { first: salt } } }) as AuthenticationExtensionsClientInputs;
const prfOf = (c: PublicKeyCredential) => (c.getClientExtensionResults() as Prf).prf;
const bytes = (b: ArrayBuffer): Bytes => new Uint8Array(b);

export type NewPasskey = {
  id: Bytes;
  /** SPKI, for checking signatures. Null when the browser can't read it. */
  publicKey: Bytes | null;
  algorithm: number;
  /** Which app keeps the passkey (its AAGUID), e.g. Apple Passwords */
  provider: string;
  /** Null when this device needs a second approval to give it (see supportsSecret) */
  secret: Bytes | null;
  supportsSecret: boolean;
};

export async function createPasskey(o: { user: { id: Bytes; name: string }; salt: Bytes; challenge: Bytes }): Promise<NewPasskey> {
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: o.challenge,
      rp: { name: "Travel Plan" },
      user: { ...o.user, displayName: o.user.name },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      extensions: prfInput(o.salt),
    },
  })) as PublicKeyCredential | null;
  if (!made) throw new Error("No passkey was made");
  const res = made.response as AuthenticatorAttestationResponse;
  const key = res.getPublicKey?.();
  const aaguid = res.getAuthenticatorData ? bytes(res.getAuthenticatorData()).subarray(37, 53) : new Uint8Array();
  const prf = prfOf(made);
  const first = prf?.results?.first;
  return {
    id: bytes(made.rawId),
    publicKey: key ? bytes(key) : null,
    algorithm: res.getPublicKeyAlgorithm?.() ?? 0,
    provider: [...aaguid].map((b) => b.toString(16).padStart(2, "0")).join(""),
    secret: first ? bytes(first) : null,
    supportsSecret: Boolean(first || prf?.enabled),
  };
}

export type Approval = { id: Bytes; secret: Bytes | null; signature: Bytes; authenticatorData: Bytes; clientData: Bytes };

export async function askPasskey(o: { ids: Bytes[]; salt: Bytes; challenge: Bytes }): Promise<Approval> {
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: o.challenge,
      allowCredentials: o.ids.map((id) => ({ type: "public-key" as const, id })),
      userVerification: "required",
      extensions: prfInput(o.salt),
    },
  })) as PublicKeyCredential | null;
  if (!got) throw new Error("No answer from the passkey");
  const res = got.response as AuthenticatorAssertionResponse;
  const first = prfOf(got)?.results?.first;
  return {
    id: bytes(got.rawId),
    secret: first ? bytes(first) : null,
    signature: bytes(res.signature),
    authenticatorData: bytes(res.authenticatorData),
    clientData: bytes(res.clientDataJSON),
  };
}
