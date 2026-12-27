// Records a voice note with the phone's own recorder, and measures loudness for the waveform.
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_VOICE_SECONDS, PEAKS } from "../../shared/diary.js";

export type Recording = { blob: Blob; type: string; seconds: number; peaks: number[] };

// MP4 first: every phone can play it back.
const FORMATS = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
const TICK_MS = 80;

export const canRecord = () => typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

/** Squeeze a list of levels into a fixed number of bars, loudest at 100. */
export function toPeaks(levels: number[], bars = PEAKS): number[] {
  if (!levels.length) return [];
  const top = Math.max(...levels, 0.02);
  return Array.from({ length: bars }, (_, i) => {
    const from = Math.floor((i * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / bars));
    return Math.round((Math.max(...levels.slice(from, to)) / top) * 100);
  });
}

type Live = { recorder: MediaRecorder; stream: MediaStream; audio: AudioContext | null; timer: ReturnType<typeof setInterval>; lock: { release: () => Promise<void> } | null; cancelled: boolean };

export function useRecorder(onDone: (r: Recording) => void) {
  const [phase, setPhase] = useState<"idle" | "starting" | "recording">("idle");
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<Live | null>(null);
  const done = useRef(onDone);
  done.current = onDone;

  const stop = useCallback((cancel = false) => {
    const l = live.current;
    if (!l) return;
    l.cancelled ||= cancel;
    if (l.recorder.state !== "inactive") l.recorder.stop();
  }, []);

  const start = useCallback(async () => {
    if (live.current) return;
    setError(null);
    setPhase("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (err) {
      setPhase("idle");
      const name = err instanceof DOMException ? err.name : "";
      setError(
        name === "NotAllowedError"
          ? "The microphone is blocked for this app. Allow it in your phone's settings, or type instead."
          : "Couldn't reach the microphone. Close other apps using it and try again.",
      );
      return;
    }
    const formats = FORMATS.filter((f) => MediaRecorder.isTypeSupported(f));
    const recorderFor = (mimeType?: string) => new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 64_000 });
    let chunks: Blob[] = [];
    const all: number[] = [];
    let began = performance.now();
    const elapsed = () => (performance.now() - began) / 1000;

    let audio: AudioContext | null = null;
    let read = () => 0;
    try {
      audio = new AudioContext();
      void audio.resume();
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      audio.createMediaStreamSource(stream).connect(analyser);
      const wave = new Float32Array(analyser.fftSize);
      read = () => {
        analyser.getFloatTimeDomainData(wave);
        return Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
      };
    } catch {
      /* recording works without the waveform */
    }

    const l: Live = {
      recorder: recorderFor(formats.shift()),
      stream,
      audio,
      lock: null,
      cancelled: false,
      timer: setInterval(() => {
        all.push(read());
        setLevels(all.slice(-PEAKS));
        setSeconds(elapsed());
        if (elapsed() >= MAX_VOICE_SECONDS) stop();
      }, TICK_MS),
    };
    live.current = l;
    const finish = () => {
      const { recorder } = l;
      const length = elapsed();
      clearInterval(l.timer);
      stream.getTracks().forEach((t) => t.stop());
      void audio?.close().catch(() => {});
      void l.lock?.release().catch(() => {});
      live.current = null;
      setPhase("idle");
      setSeconds(0);
      setLevels([]);
      if (l.cancelled) return;
      const type = (recorder.mimeType || "audio/mp4").split(";")[0];
      const blob = new Blob(chunks, { type });
      if (length >= 1 && !blob.size) return setError("This phone couldn't record that. Try again, or type instead.");
      if (length < 1) return setError("That was too short. Tap once to start, and again when you're done.");
      done.current({ blob, type, seconds: Math.min(MAX_VOICE_SECONDS, Math.max(1, Math.round(length))), peaks: toPeaks(all) });
    };
    // A phone call or another app can take the microphone: keep what was said so far.
    stream.getAudioTracks()[0]?.addEventListener("ended", () => stop());
    const run = () => {
      let failed = false;
      l.recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      l.recorder.onerror = () => (failed = true);
      l.recorder.onstop = () => {
        // Some browsers accept a format and then can't record in it: go on with the next one.
        if (failed && !chunks.length && formats.length && !l.cancelled) {
          l.recorder = recorderFor(formats.shift());
          chunks = [];
          all.length = 0;
          began = performance.now();
          return run();
        }
        finish();
      };
      l.recorder.start();
    };
    run();
    setPhase("recording");
    // Keep the screen on: iPhones stop recording when it goes dark.
    navigator.wakeLock?.request("screen").then(
      (lock) => (live.current === l ? (l.lock = lock) : void lock.release()),
      () => {},
    );
  }, [stop]);

  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && stop();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      // Closing the page mid-sentence keeps the recording.
      stop();
    };
  }, [stop]);

  return { phase, seconds, levels, error, start, stop };
}
