"use client";

import { useEffect, useRef, useState } from "react";
import {
  GripHorizontal,
  LockKeyhole,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  Video,
  VideoOff,
  PictureInPicture2,
} from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { callClock } from "@/lib/calls";
import { useCallStore } from "@/store/useCallStore";
import type { User } from "@/types";
import { VideoTile } from "./VideoTile";

export function ActiveCallOverlay({
  self,
  onMute,
  onHangup,
  onPlayAudio,
  onCamera,
}: {
  self: User;
  onMute: () => void;
  onHangup: () => void;
  onPlayAudio: () => void;
  onCamera: () => void;
}) {
  const call = useCallStore();
  const [elapsed, setElapsed] = useState(0);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [swapped, setSwapped] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const drag = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (call.connectedAt === null) return;
    const startedAt = call.connectedAt;
    const tick = () =>
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [call.connectedAt]);

  if (
    !call.peer ||
    call.phase === "idle" ||
    call.phase === "ended" ||
    call.phase === "incoming_ringing"
  )
    return null;
  const status =
    call.phase === "connected"
      ? callClock(elapsed).padStart(5, "0")
      : call.phase === "connecting"
        ? "Connecting…"
        : "Ringing…";
  const muteTitle = call.muted ? "Unmute microphone" : "Mute microphone";
  const video = call.callType === "video";
  const localTile = {
    user: self,
    stream: call.localVideo,
    isLocal: true,
    isVideoOff: call.isVideoOff,
    isMuted: call.muted,
    isSpeaking: call.localSpeaking,
  };
  const remoteTile = {
    user: call.peer,
    stream: call.remoteVideo,
    isVideoOff: call.peerVideoOff,
    isMuted: call.peerMuted,
    isSpeaking: call.peerSpeaking,
  };
  const setMinimized = (minimized: boolean) => {
    drag.current = null;
    useCallStore.setState({ minimized });
  };
  const mute = (
    <button
      type="button"
      title={muteTitle}
      aria-pressed={call.muted}
      onClick={onMute}
      disabled={call.phase !== "connected"}
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-40"
    >
      {call.muted ? <MicOff size={18} /> : <Mic size={18} />}
    </button>
  );
  const end = (
    <button
      type="button"
      title="End call"
      onClick={onHangup}
      className="grid h-10 min-w-10 shrink-0 place-items-center rounded-full bg-[#D9383A] px-3 hover:bg-red-600"
    >
      <PhoneOff size={18} />
    </button>
  );
  const audioButton = call.audioBlocked && (
    <button
      type="button"
      className="rounded-full bg-[#2C6BED] px-3 py-2 text-xs font-semibold text-white"
      onClick={onPlayAudio}
    >
      Enable call audio
    </button>
  );
  const camera = video && (
    <button
      type="button"
      title={call.isVideoOff ? "Turn camera on" : "Turn camera off"}
      aria-pressed={!call.isVideoOff}
      onClick={onCamera}
      disabled={call.phase !== "connected"}
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-40"
    >
      {call.isVideoOff ? <VideoOff size={18} /> : <Video size={18} />}
    </button>
  );

  if (call.minimized)
    return (
      <section
        aria-label="Active call mini-bar"
        style={{
          transform: `translate(calc(-50% + ${position.x}px), ${position.y}px)`,
        }}
        className="fixed left-1/2 top-3 z-50 flex max-w-[calc(100vw-1rem)] items-center gap-2 rounded-full border border-white/15 bg-[#242528] px-2 py-1.5 text-white shadow-xl"
      >
        <div
          className="touch-none select-none cursor-grab rounded-full p-1 text-zinc-300"
          title="Drag call bar"
          onPointerDown={(event) => {
            drag.current = {
              x: event.clientX - position.x,
              y: event.clientY - position.y,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            const width =
              event.currentTarget.closest("section")?.offsetWidth ?? 0;
            const limit = Math.max(0, (window.innerWidth - width) / 2 - 8);
            setPosition({
              x: Math.min(
                limit,
                Math.max(-limit, event.clientX - drag.current.x),
              ),
              y: Math.min(
                window.innerHeight - 68,
                Math.max(0, event.clientY - drag.current.y),
              ),
            });
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <GripHorizontal size={18} />
        </div>
        {video ? (
          <div className="h-9 w-14 shrink-0">
            <VideoTile {...remoteTile} compact />
          </div>
        ) : (
          <div
            className={`rounded-full ${call.peerSpeaking && !call.peerMuted ? "ring-2 ring-[#6094ff]" : ""}`}
          >
            <Avatar user={call.peer} size={30} />
          </div>
        )}
        <div className="min-w-0 max-w-48 px-1 text-sm">
          <div className="truncate font-semibold">{call.peer.display_name}</div>
          <div className="whitespace-nowrap text-xs tabular-nums text-zinc-300">
            {status}
            {call.peerMuted && " · Peer muted"}
          </div>
        </div>
        {audioButton}
        {mute}
        {camera}
        <button
          type="button"
          title="Expand call"
          onClick={() => setMinimized(false)}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-white/15"
        >
          <Maximize2 size={17} />
        </button>
        {end}
      </section>
    );

  if (video)
    return (
      <div className="fixed inset-0 z-40 grid place-items-center bg-black/55 p-2 sm:p-5">
        <section
          role="dialog"
          aria-label="Video call"
          className="flex h-[min(90dvh,760px)] w-full max-w-6xl flex-col gap-3 rounded-3xl border border-white/10 bg-[#1B1B1D] p-3 text-white shadow-2xl sm:p-5"
        >
          <header className="flex min-w-0 items-center gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="truncate font-semibold">
                {call.peer.display_name}
              </h2>
              <p className="text-xs tabular-nums text-zinc-300">{status}</p>
            </div>
            <span className="flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1.5 text-xs">
              <LockKeyhole size={13} /> WebRTC encrypted
            </span>
            <button
              type="button"
              title={
                showPreview
                  ? "Hide picture-in-picture"
                  : "Show picture-in-picture"
              }
              onClick={() => {
                setShowPreview(!showPreview);
                setSwapped(false);
              }}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-white/10"
            >
              <PictureInPicture2 size={18} />
            </button>
            <button
              type="button"
              title="Minimize call"
              onClick={() => setMinimized(true)}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-white/10"
            >
              <Minimize2 size={18} />
            </button>
          </header>
          <div className="relative min-h-0 flex-1">
            <VideoTile {...(swapped ? localTile : remoteTile)} />
            {showPreview && (
              <button
                type="button"
                title="Swap video views"
                onClick={() => setSwapped(!swapped)}
                className="absolute bottom-3 right-3 h-20 w-32 overflow-hidden rounded-2xl border border-white/20 shadow-lg sm:h-28 sm:w-44"
              >
                <VideoTile {...(swapped ? remoteTile : localTile)} />
              </button>
            )}
          </div>
          <footer className="flex flex-wrap items-center justify-center gap-3">
            {audioButton}
            {mute}
            {camera}
            {end}
          </footer>
        </section>
      </div>
    );

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/45 p-5">
      <section
        role="dialog"
        aria-label="Voice call"
        className="w-full max-w-lg rounded-3xl border border-white/10 bg-[#1B1B1D] p-5 text-white shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs text-zinc-200">
            <LockKeyhole size={13} /> WebRTC encrypted audio
          </span>
          <button
            type="button"
            title="Minimize call"
            onClick={() => setMinimized(true)}
            className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"
          >
            <Minimize2 size={18} />
          </button>
        </div>
        <div className="relative my-5 flex min-h-64 flex-col items-center justify-center gap-4 rounded-2xl bg-[#242528] px-8 pb-12 pt-9">
          <div
            className={`rounded-full ring-offset-4 ring-offset-[#242528] transition ${call.peerSpeaking && !call.peerMuted ? "ring-4 ring-[#6094ff]" : "ring-2 ring-white/15"}`}
          >
            <Avatar user={call.peer} size={82} />
          </div>
          <h2 className="max-w-full truncate text-2xl font-semibold">
            {call.peer.display_name}
          </h2>
          <p className="text-sm tabular-nums text-zinc-300">{status}</p>
          {call.peerMuted && (
            <span className="flex items-center gap-1.5 rounded-full bg-black/35 px-3 py-1 text-xs">
              <MicOff size={13} /> Peer muted
            </span>
          )}
          <div
            title="Your microphone"
            className={`absolute bottom-4 right-4 rounded-full ${call.localSpeaking && !call.muted ? "ring-2 ring-[#6094ff]" : ""}`}
          >
            <Avatar user={self} size={36} />
          </div>
          {audioButton}
        </div>
        <div className="flex justify-center gap-3">
          {mute}
          {end}
        </div>
      </section>
    </div>
  );
}
