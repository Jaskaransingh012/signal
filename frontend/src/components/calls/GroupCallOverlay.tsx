"use client";

import { useEffect, useState } from "react";
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  UsersRound,
  Video,
  VideoOff,
  LayoutGrid,
  GalleryHorizontal,
} from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { callClock } from "@/lib/calls";
import { useCallStore } from "@/store/useCallStore";
import type { User } from "@/types";
import type { ActiveGroupCallSummary } from "@/types/calls";
import { VideoTile } from "./VideoTile";

export function IncomingGroupCallPrompt({
  room,
  onJoin,
  onDismiss,
}: {
  room: ActiveGroupCallSummary;
  onJoin: () => void;
  onDismiss: () => void;
}) {
  return (
    <section
      role="dialog"
      aria-label="Incoming group call"
      className="fixed inset-x-0 top-5 z-50 mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-4 rounded-2xl border border-white/15 bg-[#242528] p-4 text-white shadow-2xl"
    >
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#2C6BED]">
        {room.call_type === "video" ? (
          <Video size={22} />
        ) : (
          <UsersRound size={22} />
        )}
      </span>
      <div className="min-w-0">
        <h2 className="truncate font-semibold">{room.conversation_name}</h2>
        <p className="text-xs text-zinc-300">
          {room.starter_name} started a group {room.call_type} call
        </p>
        <p className="mt-0.5 text-xs text-zinc-300">
          {people(room.participant_count)}
        </p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="rounded-full bg-white/10 px-3 py-2 text-sm hover:bg-white/20"
      >
        Dismiss
      </button>
      <button
        type="button"
        onClick={onJoin}
        className="rounded-full bg-[#2EA043] px-3 py-2 text-sm font-semibold hover:bg-green-700"
      >
        Join
      </button>
    </section>
  );
}

const people = (count: number) =>
  `${count} ${count === 1 ? "participant" : "participants"}`;

export function GroupCallOverlay({
  self,
  onMute,
  onLeave,
  onEnableAudio,
  onCamera,
  remoteVideos,
}: {
  self: User;
  onMute: () => void;
  onLeave: () => void;
  onEnableAudio: () => void;
  onCamera: () => void;
  remoteVideos: Map<string, MediaStream>;
}) {
  const room = useCallStore((s) => s.groupSession);
  const members = useCallStore((s) => s.groupParticipants);
  const [elapsed, setElapsed] = useState(0);
  const [spotlight, setSpotlight] = useState(false);
  const startedAt = room?.startedAt;
  useEffect(() => {
    if (!startedAt) return;
    const update = () =>
      setElapsed(
        Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000)),
      );
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (!room) return null;
  const participants = Object.values(members);
  const video = room.callType === "video";
  const featured =
    participants.find(
      (p) => p.user_id !== self.id && p.is_speaking && !p.is_muted,
    ) ??
    participants.find((p) => p.user_id !== self.id && !p.is_video_off) ??
    participants.find((p) => p.user_id !== self.id) ??
    participants[0];
  const tileProps = (participant: (typeof participants)[number]) => {
    const local = participant.user_id === self.id;
    return {
      user: participant,
      stream: local ? room.localVideo : remoteVideos.get(participant.user_id),
      isLocal: local,
      isVideoOff: local ? room.isVideoOff : participant.is_video_off,
      isMuted: local ? room.muted : participant.is_muted,
      isSpeaking: participant.is_speaking,
    };
  };
  const status = room.startedAt
    ? `${people(participants.length)} · ${callClock(elapsed).padStart(5, "0")}`
    : "Joining…";
  const minimize = (minimized: boolean) =>
    useCallStore.setState((s) => ({
      groupSession: s.groupSession && { ...s.groupSession, minimized },
    }));
  const mute = (
    <button
      type="button"
      title={room.muted ? "Unmute group microphone" : "Mute group microphone"}
      aria-pressed={room.muted}
      disabled={!startedAt}
      onClick={onMute}
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-40"
    >
      {room.muted ? <MicOff size={18} /> : <Mic size={18} />}
    </button>
  );
  const leave = (
    <button
      type="button"
      title="Leave group call"
      onClick={onLeave}
      className="grid h-10 min-w-10 shrink-0 place-items-center rounded-full bg-[#D9383A] px-3 hover:bg-red-600"
    >
      <PhoneOff size={17} />
    </button>
  );
  const enable = room.audioBlocked && (
    <button
      type="button"
      onClick={onEnableAudio}
      className="rounded-full bg-[#2C6BED] px-3 py-2 text-xs font-semibold hover:bg-[#1E5AD6]"
    >
      Enable group audio
    </button>
  );
  const camera = video && (
    <button
      type="button"
      title={room.isVideoOff ? "Turn group camera on" : "Turn group camera off"}
      aria-pressed={!room.isVideoOff}
      disabled={!startedAt}
      onClick={onCamera}
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-40"
    >
      {room.isVideoOff ? <VideoOff size={18} /> : <Video size={18} />}
    </button>
  );
  if (room.minimized)
    return (
      <section
        aria-label="Group call mini-bar"
        className="fixed inset-x-0 top-3 z-50 mx-auto flex w-fit max-w-[calc(100vw-1rem)] items-center gap-2 rounded-full border border-white/10 bg-[#242528] px-3 py-1.5 text-white shadow-xl"
      >
        {video && featured ? (
          <div className="h-9 w-14 shrink-0">
            <VideoTile {...tileProps(featured)} compact />
          </div>
        ) : (
          <UsersRound size={19} className="text-[#8CB1FF]" />
        )}
        <div className="min-w-0 max-w-60 px-1">
          <p className="truncate text-sm font-semibold">{room.name}</p>
          <p className="text-xs tabular-nums text-zinc-300">{status}</p>
        </div>
        {enable}
        {mute}
        {camera}
        <button
          type="button"
          title="Expand group call"
          onClick={() => minimize(false)}
          className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"
        >
          <Maximize2 size={17} />
        </button>
        {leave}
      </section>
    );
  if (video)
    return (
      <div className="fixed inset-0 z-40 grid place-items-center bg-black/55 p-2 sm:p-5">
        <section
          role="dialog"
          aria-label="Group video call"
          className="flex h-[min(90dvh,820px)] w-full max-w-6xl flex-col gap-3 rounded-3xl border border-white/10 bg-[#1B1B1D] p-3 text-white shadow-2xl sm:p-5"
        >
          <header className="flex min-w-0 items-center gap-3">
            <Video size={21} className="shrink-0 text-[#8CB1FF]" />
            <div className="min-w-0 flex-1">
              <h2 className="truncate font-semibold">{room.name}</h2>
              <p className="text-xs tabular-nums text-zinc-300">
                {startedAt
                  ? `${participants.length} in call · ${callClock(elapsed).padStart(5, "0")}`
                  : "Joining…"}
              </p>
            </div>
            <button
              type="button"
              title="Minimize group call"
              onClick={() => minimize(true)}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-white/10"
            >
              <Minimize2 size={18} />
            </button>
          </header>
          {spotlight && featured ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <div className="min-h-0 flex-1">
                <VideoTile {...tileProps(featured)} />
              </div>
              {participants.length > 1 && (
                <div className="flex h-20 shrink-0 justify-center gap-2 overflow-x-auto">
                  {participants
                    .filter((p) => p !== featured)
                    .map((participant) => (
                      <div
                        className="h-full w-24 shrink-0 sm:w-36"
                        key={participant.participant_id}
                      >
                        <VideoTile {...tileProps(participant)} />
                      </div>
                    ))}
                </div>
              )}
            </div>
          ) : (
            <div
              className={`grid min-h-0 flex-1 gap-2 ${participants.length > 4 ? "grid-cols-2 grid-rows-3 sm:grid-cols-3 sm:grid-rows-2" : participants.length > 2 ? "grid-cols-2 grid-rows-2" : participants.length === 2 ? "grid-cols-1 grid-rows-2 sm:grid-cols-2 sm:grid-rows-1" : "mx-auto w-full max-w-2xl grid-cols-1 grid-rows-1"}`}
            >
              {participants.map((participant) => (
                <VideoTile
                  key={participant.participant_id}
                  {...tileProps(participant)}
                />
              ))}
            </div>
          )}
          {participants.length < 2 && startedAt && (
            <p className="text-center text-sm text-zinc-300">
              Waiting for others to join…
            </p>
          )}
          <footer className="flex justify-center gap-3">
            {enable}
            {mute}
            {camera}
            <button
              type="button"
              title={spotlight ? "Switch to grid" : "Switch to spotlight"}
              aria-pressed={spotlight}
              disabled={participants.length < 2}
              onClick={() => setSpotlight(!spotlight)}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-40"
            >
              {spotlight ? (
                <LayoutGrid size={18} />
              ) : (
                <GalleryHorizontal size={18} />
              )}
            </button>
            {leave}
          </footer>
        </section>
      </div>
    );
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/45 p-4">
      <section
        role="dialog"
        aria-label="Group voice call"
        className="w-full max-w-2xl rounded-3xl border border-white/10 bg-[#1B1B1D] p-5 text-white shadow-2xl"
      >
        <header className="mb-4 flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#2C6BED]">
            <UsersRound size={21} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold">{room.name}</h2>
            <p className="text-xs tabular-nums text-zinc-300">{status}</p>
          </div>
          <button
            type="button"
            title="Minimize group call"
            onClick={() => minimize(true)}
            className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"
          >
            <Minimize2 size={18} />
          </button>
        </header>
        <div className="grid max-h-[60vh] grid-cols-[repeat(auto-fit,minmax(135px,1fr))] gap-2 overflow-y-auto">
          {participants.map((participant) => {
            const local = participant.user_id === self.id;
            const muted = local ? room.muted : participant.is_muted;
            const connected = participant.connection_state === "connected";
            const failed = ["failed", "closed", "disconnected"].includes(
              participant.connection_state,
            );
            return (
              <div
                key={participant.user_id}
                className="relative flex min-h-36 flex-col items-center justify-center gap-2 rounded-2xl bg-[#242528] p-3"
              >
                {muted && (
                  <MicOff
                    size={16}
                    aria-label="Muted"
                    className="absolute right-3 top-3 text-zinc-300"
                  />
                )}
                <div
                  className={`rounded-full ring-offset-2 ring-offset-[#242528] ${participant.is_speaking && !muted ? "ring-[3px] ring-[#2C6BED]" : "ring-1 ring-white/10"}`}
                >
                  <Avatar
                    user={{ ...participant, is_online: connected }}
                    size={57}
                  />
                </div>
                <p className="max-w-full truncate text-sm font-semibold">
                  {local ? "You" : participant.display_name}
                </p>
                <p className="text-xs text-zinc-300">
                  {connected
                    ? "Connected"
                    : failed
                      ? "Connection lost"
                      : "Connecting…"}
                </p>
              </div>
            );
          })}
        </div>
        {participants.length < 2 && (
          <p className="my-4 text-center text-sm text-zinc-300">
            {startedAt
              ? "Waiting for others to join…"
              : "Joining the group call…"}
          </p>
        )}
        <footer className="mt-4 flex justify-center gap-3">
          {enable}
          {mute}
          {leave}
        </footer>
      </section>
    </div>
  );
}
