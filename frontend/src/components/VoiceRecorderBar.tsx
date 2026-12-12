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
  const stream = useRef<MediaStream | null>(null),
    recorder = useRef<MediaRecorder | null>(null),
    context = useRef<AudioContext | null>(null),
    frame = useRef<number>(0),
    timer = useRef<ReturnType<typeof setInterval> | null>(null),
    start = useRef(0),
    wave = useRef<number[]>([]),
    chunks = useRef<Blob[]>([]),
    finished = useRef(false);

  const release = () => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    void context.current?.close().catch(() => {});
    context.current = null;
  };

  const stop = (send: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const duration = Math.max(
      1,
      Math.min(300000, Date.now() - (start.current || Date.now())),
    );
    const device = recorder.current;
    if (send && device && device.state !== "inactive") {
      device.onstop = () => {
        if (!chunks.current.length) {
          onError("Recording was empty");
          onCancel();
          return;
        }
        const mime = device.mimeType || "audio/webm";
        const ext = mime.includes("mp4")
          ? "m4a"
          : mime.includes("ogg")
            ? "ogg"
            : "webm";
        onSend({
          file: new File(chunks.current, `voice-note.${ext}`, {
            type: mime,
          }),
          duration_ms: duration,
          waveform: wave.current.length
            ? Array.from(
                { length: 36 },
                (_, i) =>
                  wave.current[
                    Math.min(
                      wave.current.length - 1,
                      Math.floor((i * wave.current.length) / 36),
                    )
                  ],
              )
            : Array(36).fill(0.05),
        });
      };
      device.stop();
      release();
    } else {
      if (device && device.state !== "inactive") device.stop();
      release();
      onCancel();
    }
  };

  useEffect(() => {
    let mounted = true;
    async function begin() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Microphone recording is unavailable in this browser");
        }
        const media = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        if (!mounted || finished.current) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = media;
        const types = [
          "audio/webm;codecs=opus",
          "audio/webm",
          "audio/mp4",
          "audio/ogg;codecs=opus",
        ];
        const mime = types.find((type) => MediaRecorder.isTypeSupported(type));
        if (!mime) {
          throw new Error("Voice recording is unavailable in this browser");
        }
        const device = new MediaRecorder(media, { mimeType: mime });
        recorder.current = device;
        device.ondataavailable = (e) => {
          if (e.data.size) chunks.current.push(e.data);
        };
        device.start(250);
        const audio = new AudioContext();
        context.current = audio;
        if (audio.state === "suspended") await audio.resume().catch(() => {});
        const analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        audio.createMediaStreamSource(media).connect(analyser);
        const values = new Uint8Array(analyser.fftSize);
        start.current = Date.now();
        setReady(true);
        let lastSample = 0;
        let maxLevel = 0.05;
        function sample() {
          if (!mounted || finished.current) return;
          analyser.getByteTimeDomainData(values);
          let peak = 0;
          for (const value of values)
            peak = Math.max(peak, Math.abs(value - 128) / 128);
          maxLevel = Math.max(maxLevel, Math.max(0.05, Math.min(1, peak * 3)));
          const now = Date.now();
          if (now - lastSample >= 90) {
            lastSample = now;
            wave.current.push(maxLevel);
            const nextLevel = maxLevel;
            maxLevel = 0.05;
            setLevels((previous) => [...previous.slice(-35), nextLevel]);
          }
          frame.current = requestAnimationFrame(sample);
        }
        sample();
        timer.current = setInterval(() => {
          const ms = Date.now() - start.current;
          setElapsed(ms);
          if (ms >= 300000) stop(true);
        }, 250);
      } catch (e) {
        release();
        if (!mounted) return;
        onError((e as Error).message || "Microphone access denied");
        onCancel();
      }
    }
    void begin();
    return () => {
      mounted = false;
      finished.current = true;
      if (recorder.current && recorder.current.state !== "inactive") {
        recorder.current.onstop = null;
        recorder.current.stop();
      }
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
        onClick={() => stop(false)}
        className="grid h-9 w-9 place-items-center rounded-full text-red-600 transition hover:bg-red-50"
      >
        <Trash2 size={19} />
      </button>
      <button
        type="button"
        title="Send voice note"
        disabled={!ready}
        onClick={() => stop(true)}
        className="grid h-10 w-10 place-items-center rounded-full bg-[#2C6BED] text-white transition hover:bg-[#2359c8] disabled:opacity-50"
      >
        <ArrowUp size={21} />
      </button>
    </div>
  );
}
