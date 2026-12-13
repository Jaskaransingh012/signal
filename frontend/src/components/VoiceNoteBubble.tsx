"use client";
import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { Attachment } from "@/types";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";

const formatDuration = (n: number) =>
  `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;

let active: HTMLAudioElement | null = null;

export function VoiceNoteBubble({
  item,
  own,
}: {
  item: Attachment;
  own: boolean;
}) {
  const { blobUrl, loading, error } = useAuthenticatedMedia(item.url, item.decryption);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [mediaDuration, setMediaDuration] = useState<number | null>(null);
  const [rate, setRate] = useState<1 | 1.5 | 2>(1);
  const duration = mediaDuration ?? (item.duration_ms ?? 0) / 1000;

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate;
  }, [rate, blobUrl]);

  useEffect(() => {
    const element = audio.current;
    return () => {
      element?.pause();
      if (active === element) active = null;
    };
  }, []);

  const bars = item.waveform?.length
    ? item.waveform
    : Array.from({ length: 36 }, (_, i) => 0.22 + 0.18 * Math.abs(Math.sin(i)));

  const toggle = async () => {
    const element = audio.current;
    if (!element || !blobUrl) return;
    if (element.paused) {
      if (active && active !== element) active.pause();
      active = element;
      element.playbackRate = rate;
      try {
        await element.play();
      } catch (error) {
        console.error("Could not play voice note", item.id, error);
        if (active === element) active = null;
        setPlaying(false);
      }
    } else {
      element.pause();
    }
  };

  const seekTo = (nextTime: number) => {
    if (!audio.current || !blobUrl || !duration) return;
    const clamped = Math.max(0, Math.min(duration, nextTime));
    audio.current.currentTime = clamped;
    setElapsed(clamped);
  };

  const progress = duration > 0 ? Math.min(1, elapsed / duration) : 0;

  return (
    <div className="w-[260px] max-w-[72vw]">
      <audio
        ref={audio}
        src={blobUrl || undefined}
        preload="auto"
        onTimeUpdate={(e) => setElapsed(e.currentTarget.currentTime)}
        onDurationChange={(e) => {
          const value = e.currentTarget.duration;
          setMediaDuration(Number.isFinite(value) && value > 0 ? value : null);
        }}
        onEmptied={() => {
          setMediaDuration(null);
          setElapsed(0);
        }}
        onPlay={(e) => {
          e.currentTarget.playbackRate = rate;
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setElapsed(0);
          if (active === audio.current) active = null;
        }}
      />
      <div className="flex items-center gap-3">
        <button
          type="button"
          title={playing ? "Pause voice note" : "Play voice note"}
          disabled={!blobUrl}
          onClick={() => void toggle()}
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-full transition disabled:opacity-40 ${own ? "bg-white text-[#2C6BED]" : "bg-[#2C6BED] text-white"}`}
        >
          {playing ? (
            <Pause size={18} />
          ) : (
            <Play size={18} className="translate-x-[1px]" />
          )}
        </button>
        <div
          role="slider"
          aria-label="Seek voice note"
          tabIndex={0}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(elapsed)}
          onClick={(e) => {
            if (!duration) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = (e.clientX - rect.left) / (rect.width || 1);
            seekTo(ratio * duration);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              seekTo(elapsed + (e.key === "ArrowRight" ? 5 : -5));
            }
          }}
          className="flex h-10 flex-1 cursor-pointer items-center gap-[2px]"
        >
          {bars.map((v, i) => {
            const played = i / bars.length < progress;
            return (
              <span
                key={i}
                className={`w-[3px] rounded-full transition-colors ${
                  own
                    ? played
                      ? "bg-white"
                      : "bg-white/45"
                    : played
                      ? "bg-[#2C6BED]"
                      : "bg-[#b0b0b0]"
                }`}
                style={{ height: `${Math.max(4, Math.min(28, v * 28))}px` }}
              />
            );
          })}
        </div>
      </div>
      <div
        className={`mt-1 flex items-center justify-between pl-[52px] text-[11px] tabular-nums ${own ? "text-white/90" : "text-[#555]"}`}
      >
        <span>
          {error ||
            `${formatDuration(elapsed)} / ${formatDuration(duration)}${loading ? " · Loading…" : ""}`}
        </span>
        <button
          type="button"
          title="Playback speed"
          onClick={() => {
            const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
            setRate(next);
            if (audio.current) audio.current.playbackRate = next;
          }}
          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold transition ${own ? "bg-white/15 text-white hover:bg-white/25" : "bg-black/10 text-[#1b1b1b] hover:bg-black/15"}`}
        >
          {rate}x
        </button>
      </div>
    </div>
  );
}
