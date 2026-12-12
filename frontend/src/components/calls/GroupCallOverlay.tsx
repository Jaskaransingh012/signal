"use client";

import { useEffect, useState } from "react";
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  UsersRound,
} from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { callClock } from "@/lib/calls";
import { useCallStore } from "@/store/useCallStore";
import type { User } from "@/types";
import type { ActiveGroupCallSummary } from "@/types/calls";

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
        <UsersRound size={22} />
      </span>
      <div className="min-w-0">
        <h2 className="truncate font-semibold">{room.conversation_name}</h2>
        <p className="text-xs text-zinc-300">
          {room.starter_name} started a group voice call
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
}: {
  self: User;
  onMute: () => void;
  onLeave: () => void;
  onEnableAudio: () => void;
}) {
  const room = useCallStore((s) => s.groupSession);
  const members = useCallStore((s) => s.groupParticipants);
  const [elapsed, setElapsed] = useState(0);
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
  if (room.minimized)
    return (
      <section
        aria-label="Group call mini-bar"
        className="fixed inset-x-0 top-3 z-50 mx-auto flex w-fit max-w-[calc(100vw-1rem)] items-center gap-2 rounded-full border border-white/10 bg-[#242528] px-3 py-1.5 text-white shadow-xl"
      >
        <UsersRound size={19} className="text-[#8CB1FF]" />
        <div className="min-w-0 max-w-60 px-1">
          <p className="truncate text-sm font-semibold">{room.name}</p>
          <p className="text-xs tabular-nums text-zinc-300">{status}</p>
        </div>
        {enable}
        {mute}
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
