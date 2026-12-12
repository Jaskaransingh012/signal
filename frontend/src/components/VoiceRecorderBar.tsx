"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Trash2 } from "lucide-react";

type Result = { file: File; duration_ms: number; waveform: number[] };

export function VoiceRecorderBar({
  onSend,
  onCancel,
  onError,
}: {
  onSend: (result: Result) => void;
  onCancel: () => void;
  onError: (error: string) => void;
}) {
  const [elapsed, setElapsed] = useState(0),
    [ready, setReady] = useState(false),
    [levels, setLevels] = useState<number[]>(Array(36).fill(0.08));
  const stop = useRef<((send: boolean) => void) | null>(null);

  useEffect(() => {
    let live = true;
    let finished = false;
    let duration = 0;
    let startedAt = 0;
    let stream: MediaStream | undefined;
    let device: MediaRecorder | undefined;
    let audio: AudioContext | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let frame: number | undefined;
    const chunks: Blob[] = [];
    const wave: number[] = [];

    function release() {
      clearInterval(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
      void audio?.close().catch(() => {});
      audio = undefined;
    }

    function fail(message: string) {
      finished = true;
      release();
      onError(message);
      onCancel();
    }

    function finish(send: boolean) {
      if (finished) return;
      finished = true;
      setReady(false);
      clearInterval(timer);
      if (send && device?.state === "recording") {
        duration = Math.max(1, Math.min(300000, Date.now() - startedAt));
        device.stop();
        return;
      }
      if (device && device.state !== "inactive") device.stop();
      release();
      onCancel();
    }

    stop.current = finish;

    async function begin() {
      try {
        if (
          !navigator.mediaDevices?.getUserMedia ||
          typeof MediaRecorder === "undefined"
        ) {
          throw new Error(
            "Microphone recording is unavailable in this browser",
          );
        }
        const media = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        if (!live || finished) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = media;
        const types = [
          "audio/webm;codecs=opus",
          "audio/webm",
          "audio/mp4",
          "audio/ogg;codecs=opus",
        ];
        const preferred = types.find((type) =>
          MediaRecorder.isTypeSupported?.(type),
        );
        const recording = preferred
          ? new MediaRecorder(media, { mimeType: preferred })
          : new MediaRecorder(media);
        device = recording;
        recording.ondataavailable = ({ data }) => {
          if (live && data.size > 0) chunks.push(data);
        };
        recording.onerror = () => {
          if (live) {
            duration = 0;
            fail("Microphone recording failed");
          }
        };
        recording.onstop = () => {
          if (!live) return;
          release();
          if (!duration) {
            if (!finished) fail("Microphone recording stopped unexpectedly");
            return;
          }
          // The recorder delivers its final dataavailable event before stop.
          const type = chunks[0]?.type || recording.mimeType || preferred || "";
          const blob = new Blob(chunks, { type });
          if (blob.size === 0) {
            fail("Recording was empty");
            return;
          }
          const extensions: Record<string, string> = {
            "audio/webm": ".webm",
            "video/webm": ".webm",
            "audio/mp4": ".m4a",
            "audio/ogg": ".ogg",
            "audio/wav": ".wav",
            "audio/mpeg": ".mp3",
          };
          const extension =
            extensions[type.split(";")[0].trim().toLowerCase()] ?? "";
          onSend({
            file: new File([blob], `voice-note${extension}`, {
              type: blob.type,
            }),
            duration_ms: duration,
            waveform: Array.from(
              { length: 36 },
              (_, i) => wave[Math.floor((i * wave.length) / 36)] ?? 0.05,
            ),
          });
        };
        recording.start(250);
        startedAt = Date.now();
        setReady(true);
        timer = setInterval(() => {
          const ms = Date.now() - startedAt;
          setElapsed(ms);
          if (ms >= 300000) finish(true);
        }, 250);

        // Waveform capture can fail independently of the microphone recording.
        try {
          audio = new AudioContext();
          const analyser = audio.createAnalyser();
          analyser.fftSize = 1024;
          audio.createMediaStreamSource(media).connect(analyser);
          if (audio.state === "suspended") void audio.resume().catch(() => {});
          const values = new Uint8Array(analyser.fftSize);
          let lastSample = 0;
          let maxLevel = 0.05;
          function sample() {
            if (!live || finished) return;
            analyser.getByteTimeDomainData(values);
            let peak = 0;
            for (const value of values)
              peak = Math.max(peak, Math.abs(value - 128) / 128);
            maxLevel = Math.max(
              maxLevel,
              Math.max(0.05, Math.min(1, peak * 3)),
            );
            const now = Date.now();
            if (now - lastSample >= 90) {
              lastSample = now;
              wave.push(maxLevel);
              const level = maxLevel;
              maxLevel = 0.05;
              setLevels((previous) => [...previous.slice(-35), level]);
            }
            frame = requestAnimationFrame(sample);
          }
          sample();
        } catch {
          void audio?.close().catch(() => {});
          audio = undefined;
        }
      } catch (error) {
        if (live && !finished) {
          fail(
            error instanceof Error ? error.message : "Microphone access denied",
          );
        }
      }
    }
    void begin();

    return () => {
      live = false;
      stop.current = null;
      if (device && device.state !== "inactive") device.stop();
      release();
    };
  }, []);

  return (
    <div className="flex w-full items-center gap-3 rounded-3xl bg-[#f0f0f0] px-3 py-2">
      <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-red-600" />
      <span className="min-w-10 text-sm font-medium tabular-nums text-[#1b1b1b]">
        {Math.floor(elapsed / 60000)
          .toString()
          .padStart(2, "0")}
        :
        {Math.floor((elapsed / 1000) % 60)
          .toString()
          .padStart(2, "0")}
      </span>
      <div
        aria-label="Live audio level"
        className="flex h-9 flex-1 items-center justify-center gap-[2px] overflow-hidden"
      >
        {levels.map((value, i) => (
          <span
            key={i}
            className="w-[3px] rounded-full bg-[#2C6BED] transition-[height] duration-75"
            style={{ height: Math.max(3, value * 30) }}
          />
        ))}
      </div>
      <button
        type="button"
        title="Cancel recording"
        onClick={() => stop.current?.(false)}
        className="grid h-9 w-9 place-items-center rounded-full text-red-600 transition hover:bg-red-50"
      >
        <Trash2 size={19} />
      </button>
      <button
        type="button"
        title="Send voice note"
        disabled={!ready}
        onClick={() => stop.current?.(true)}
        className="grid h-10 w-10 place-items-center rounded-full bg-[#2C6BED] text-white transition hover:bg-[#2359c8] disabled:opacity-50"
      >
        <ArrowUp size={21} />
      </button>
    </div>
  );
}
