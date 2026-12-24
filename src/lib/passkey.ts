// Face ID, Touch ID or fingerprint, through a passkey. One approval gives two things:
//   - a signature over the server's challenge, which signs in or unlocks the session
//   - a secret that is always the same for this passkey and purpose (the WebAuthn "PRF"
//     extension). It encrypts what's on the device, and works without a connection.
import { fromB64, toB64, type Bytes } from "./crypto.js";

/** Each purpose has its own secret, so opening the app doesn't give what opens Documents. */
export type Purpose = "app" | "documents";

type Prf = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };
const prfInput = async (purpose: Purpose) => {
  const salt = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`travelplan:v2:prf:${purpose}`));
  return { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs;
};
const prfOf = (c: PublicKeyCredential) => (c.getClientExtensionResults() as Prf).prf;

export const toB64url = (b: ArrayBuffer) => toB64(new Uint8Array(b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromB64url = (s: string) => fromB64(s.replace(/-/g, "+").replace(/_/g, "/"));

export const passkeysSupported = async () => {
  try {
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
};

/** Cancelled, timed out, or the browser wanted a tap first. */
export const wasCancelled = (err: unknown) => err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError");

// Browsers allow one prompt at a time.
let prompting = false;
export const isPrompting = () => prompting;
async function alone<T>(fn: () => Promise<T>): Promise<T> {
  if (prompting) throw new DOMException("Another prompt is open", "AbortError");
  prompting = true;
  try {
    return await fn();
  } finally {
    prompting = false;
  }
}

export type Registration = { id: string; json: object; secret: Bytes | null; supportsSecret: boolean };

export const createPasskey = (o: { user: { id: string; name: string }; challenge: string; exclude: string[] }): Promise<Registration> =>
  alone(async () => {
    const made = (await navigator.credentials.create({
      publicKey: {
        challenge: fromB64url(o.challenge),
        rp: { name: "Travel Plan" },
        user: { id: fromB64(btoa(o.user.id)), name: o.user.name, displayName: o.user.name },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        excludeCredentials: o.exclude.map((id) => ({ type: "public-key" as const, id: fromB64url(id) })),
        authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
        extensions: await prfInput("app"),
      },
    })) as PublicKeyCredential | null;
    if (!made) throw new Error("No passkey was made");
    const res = made.response as AuthenticatorAttestationResponse;
    const prf = prfOf(made);
    const first = prf?.results?.first;
    const id = toB64url(made.rawId);
    return {
      id,
      json: { id, rawId: id, type: "public-key", response: { clientDataJSON: toB64url(res.clientDataJSON), attestationObject: toB64url(res.attestationObject) } },
      secret: first ? new Uint8Array(first) : null,
      supportsSecret: Boolean(first || prf?.enabled),
    };
  });

export type Approval = { id: string; json: object; secret: Bytes };

/** Ask for Face ID. No ids: let the person pick among the passkeys they have for this site. */
export const askPasskey = (o: { ids: string[]; purpose: Purpose; challenge: string }): Promise<Approval> =>
  alone(async () => {
    const got = (await navigator.credentials.get({
      publicKey: {
        challenge: fromB64url(o.challenge),
        allowCredentials: o.ids.map((id) => ({ type: "public-key" as const, id: fromB64url(id) })),
        userVerification: "required",
        extensions: await prfInput(o.purpose),
      },
    })) as PublicKeyCredential | null;
    if (!got) throw new Error("No answer from the passkey");
    const first = prfOf(got)?.results?.first;
    if (!first) throw new Error("This passkey can't protect data. Keep it in Apple Passwords or Google Password Manager instead.");
    const res = got.response as AuthenticatorAssertionResponse;
    const id = toB64url(got.rawId);
    return {
      id,
      json: {
        id,
        rawId: id,
        type: "public-key",
        response: { clientDataJSON: toB64url(res.clientDataJSON), authenticatorData: toB64url(res.authenticatorData), signature: toB64url(res.signature) },
      },
      secret: new Uint8Array(first),
    };
  });
