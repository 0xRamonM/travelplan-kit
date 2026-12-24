/** What the app learns about its session on opening. `locked` sessions get this and nothing else. */
export type SessionInfo = {
  user: { id: string; email: string; name: string; color: string };
  locked: boolean;
  passkeyIds: string[];
  /** To be signed by the next Face ID approval */
  challenge: string;
  /** Approved or signed in within the last few minutes, so passkeys may be added or removed */
  fresh: boolean;
};
export type PasskeyInfo = { id: string; provider: string | null; createdAt: string; lastUsedAt: string | null; current: boolean; documents: boolean };
