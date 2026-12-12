"use client";

import { LockKeyhole, Phone, PhoneOff, Video } from "lucide-react";
import type { User } from "@/types";
import type { CallType } from "@/types/calls";
import { Avatar } from "@/components/Avatar";

export function IncomingCallModal({
  caller,
  joining,
  onAccept,
  onDecline,
  callType,
}: {
  caller: User;
  joining: boolean;
  onAccept: (audioOnly?: boolean) => void;
  onDecline: () => void;
  callType: CallType;
}) {
  const video = callType === "video";
  return (
    <section
      role="dialog"
      aria-label={`Incoming ${callType} call`}
      className="fixed left-1/2 top-6 z-50 flex w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 items-center gap-4 rounded-2xl border border-white/15 bg-[#242528] p-4 text-white shadow-2xl"
    >
      <div className="relative">
        {!joining && (
          <div className="absolute -inset-1 animate-pulse rounded-full border-2 border-[#6094ff]" />
        )}
        <Avatar user={caller} size={48} />
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="truncate font-semibold">{caller.display_name}</h2>
        <p className="mt-1 text-xs text-zinc-300">
          {joining
            ? "Waiting for media access…"
            : video
              ? "Signal Video Call"
              : "Signal Voice Call"}
        </p>
        <p className="mt-1 flex items-center gap-1 text-xs text-zinc-300">
          <LockKeyhole size={12} /> WebRTC encrypted
        </p>
        {video && !joining && (
          <button
            type="button"
            onClick={() => onAccept(true)}
            className="mt-2 text-xs text-[#99BBFF] underline"
          >
            Audio only
          </button>
        )}
      </div>
      <button
        type="button"
        title="Decline call"
        onClick={onDecline}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#D9383A] hover:bg-red-600"
      >
        <PhoneOff size={18} />
      </button>
      <button
        type="button"
        title="Accept call"
        disabled={joining}
        onClick={() => onAccept()}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#2EA043] hover:bg-green-600 disabled:opacity-40"
      >
        {video ? <Video size={18} /> : <Phone size={18} />}
      </button>
    </section>
  );
}
