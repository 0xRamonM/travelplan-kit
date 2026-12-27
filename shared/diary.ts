// The diary: one page per day, shared. Each person adds their own photos, voice notes and words.

export const MAX_PHOTOS = 3; // per person and day
export const MAX_VOICES = 3;
export const MAX_VOICE_SECONDS = 120;
export const MAX_TEXT = 8000;
export const PEAKS = 48; // bars in a voice note's waveform
export const PHOTO_TYPES = ["image/jpeg"] as const;
export const VOICE_TYPES = ["audio/mp4", "audio/webm", "audio/ogg"] as const;

/** What someone typed for a day. */
export type DiaryNote = { day: string; userId: string; text: string };

/**
 * waiting: not written down yet. writing: being written down now.
 * failed: it didn't work; the recording is safe and it's tried again later.
 */
export type VoiceState = "waiting" | "writing" | "ready" | "failed";

export type DiaryMedia = {
  id: string;
  day: string;
  userId: string;
  kind: "photo" | "voice";
  type: string;
  width: number | null;
  height: number | null;
  seconds: number | null;
  /** Loudness over time, 0 to 100 */
  peaks: number[];
  state: VoiceState;
  /** The voice note as Pip wrote it down, or as corrected since */
  text: string;
  /** Word for word what was said */
  transcript: string | null;
  createdAt: string;
};

export type DiaryResponse = {
  /** Voice notes are turned into text on this server */
  transcribes: boolean;
  notes: DiaryNote[];
  media: DiaryMedia[];
};
