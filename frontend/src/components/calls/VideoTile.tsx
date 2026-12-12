"use client";

import { useEffect, useRef } from "react";
import { MicOff } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import type { User } from "@/types";

type Identity = Pick<User, "display_name" | "avatar_initials" | "avatar_color">;

export function VideoTile({
  user,
  stream,
  isLocal = false,
  isVideoOff = false,
  isMuted = false,
  isSpeaking = false,
  compact = false,
  className = "",
}: {
  user: Identity;
  stream?: MediaStream | null;
  isLocal?: boolean;
  isVideoOff?: boolean;
  isMuted?: boolean;
  isSpeaking?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const visible =
    !isVideoOff &&
    !!stream?.getVideoTracks().some((track) => track.readyState === "live");
  const name = isLocal ? "You" : user.display_name;
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !visible) return;
    video.srcObject = stream ?? null;
    return () => {
      video.srcObject = null;
    };
  }, [stream, visible]);

  return (
    <div
      data-video-tile={name}
      className={`relative grid h-full min-h-0 place-items-center overflow-hidden bg-[#242528] ${compact ? "rounded-xl" : "rounded-2xl"} ${isSpeaking && !isMuted ? "ring-2 ring-inset ring-[#6F9FFF]" : ""} ${className}`}
    >
      {visible ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          aria-label={`${name} camera`}
          className={`absolute inset-0 h-full w-full object-cover ${isLocal ? "-scale-x-100" : ""}`}
        />
      ) : (
        <div
          className={`rounded-full ${isSpeaking && !isMuted ? "animate-pulse ring-4 ring-[#2C6BED]" : ""}`}
        >
          <Avatar
            user={{ ...user, is_online: false }}
            size={compact ? 26 : 64}
          />
        </div>
      )}
      {!compact && (
        <span className="absolute bottom-2.5 left-2.5 flex max-w-[calc(100%-1.25rem)] items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-xs font-medium text-white">
          <span className="truncate">{name}</span>
          {isMuted && (
            <MicOff size={13} className="shrink-0" aria-label="Muted" />
          )}
        </span>
      )}
      {visible && isSpeaking && !isMuted && (
        <span
          aria-label="Speaking"
          className="pointer-events-none absolute inset-0 rounded-[inherit] border-2 border-[#6F9FFF]"
        />
      )}
    </div>
  );
}
