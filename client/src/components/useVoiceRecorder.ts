import { useCallback, useEffect, useRef, useState } from "react";

export type Recording = { blob: Blob; duration: number; name: string };

const FORMATS = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
const MAX_SECONDS = 600;

/** Records one voice note from the microphone. */
export function useVoiceRecorder() {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedRef = useRef(0);
  const startingRef = useRef(false);
  const aliveRef = useRef(true);

  const release = useCallback(() => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (!recorder) {
      return;
    }
    recorder.ondataavailable = null;
    recorder.onstop = null;
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
    recorder.stream.getTracks().forEach((track) => track.stop());
  }, []);

  const start = useCallback(async () => {
    if (recorderRef.current || startingRef.current) {
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      throw new Error("Voice messages need HTTPS (or localhost) and a recent browser.");
    }
    startingRef.current = true;
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        throw new Error("Allow microphone access to record a voice message.");
      }
      if (!aliveRef.current) {
        // The chat was closed while the permission prompt was open.
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const mimeType = FORMATS.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };
      recorder.start();
      recorderRef.current = recorder;
      startedRef.current = Date.now();
      setSeconds(0);
      setRecording(true);
    } finally {
      startingRef.current = false;
    }
  }, []);

  const cancel = useCallback(() => {
    release();
    setRecording(false);
  }, [release]);

  const finish = useCallback((): Promise<Recording | null> => {
    const recorder = recorderRef.current;
    if (!recorder) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      recorder.onstop = () => {
        const type = (recorder.mimeType || "audio/webm").split(";")[0];
        const extension = type === "audio/mp4" ? "m4a" : type.split("/")[1];
        const duration = Math.min(
          MAX_SECONDS,
          Math.max(1, (Date.now() - startedRef.current) / 1000),
        );
        const blob = new Blob(chunksRef.current, { type });
        release();
        setRecording(false);
        resolve({ blob, duration, name: `voice-message.${extension}` });
      };
      recorder.stop();
    });
  }, [release]);

  useEffect(() => {
    if (!recording) {
      return;
    }
    const timer = window.setInterval(() => {
      const elapsed = (Date.now() - startedRef.current) / 1000;
      setSeconds(Math.min(elapsed, MAX_SECONDS));
      // Stop collecting at the limit; the note waits to be sent or discarded.
      if (elapsed >= MAX_SECONDS && recorderRef.current?.state === "recording") {
        recorderRef.current.pause();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      release();
    };
  }, [release]);

  return { recording, seconds, start, cancel, finish };
}
