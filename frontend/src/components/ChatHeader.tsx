"use client";
import { Search, Info, Phone, Video, UsersRound } from "lucide-react";
import type { Conversation, User } from "@/types";
import type { ActiveGroupCallSummary } from "@/types/calls";
import { Avatar } from "./Avatar";
export function ChatHeader({
  chat,
  user,
  typing,
  onInfo,
  onSearch,
  onVoiceCall,
  onVideoCall,
  activeGroupCall,
  joinedGroupCall,
}: {
  chat: Conversation;
  user: User;
  typing: boolean;
  onInfo: () => void;
  onSearch: () => void;
  onVoiceCall: () => void;
  onVideoCall: () => void;
  activeGroupCall?: ActiveGroupCallSummary;
  joinedGroupCall?: boolean;
}) {
  const other = chat.members.find((m) => m.id !== user.id) || chat.members[0];
  const subtitle = typing
    ? "typing..."
    : chat.type === "group"
      ? `${chat.members.length} members`
      : other?.is_online
        ? "Online"
        : "Offline";
  return (
    <>
      <header className="flex h-[72px] shrink-0 items-center gap-3 border-b border-[#e2e2e2] px-6">
        <Avatar
          user={{
            ...other,
            display_name: chat.name,
            avatar_initials:
              chat.type === "group"
                ? Array.from(chat.name).slice(0, 2).join("").toUpperCase()
                : other.avatar_initials,
            avatar_color: chat.avatar_color,
          }}
          size={42}
        />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{chat.name}</h2>
          <p className={`text-xs ${typing ? "text-[#2C6BED]" : "text-[#777]"}`}>
            {subtitle}
          </p>
        </div>
        <div className="flex gap-5 text-[#555]">
          <button title="Voice call" onClick={onVoiceCall}>
            <Phone size={21} />
          </button>
          <button title="Video call" onClick={onVideoCall}>
            <Video size={21} />
          </button>
          <button title="Search in chat" onClick={onSearch}>
            <Search size={21} />
          </button>
          <button title="Chat info" onClick={onInfo}>
            <Info size={21} />
          </button>
        </div>
      </header>
      {activeGroupCall &&
        !joinedGroupCall &&
        activeGroupCall.participant_count > 0 && (
          <div className="flex items-center gap-3 border-b border-[#dfe8ff] bg-[#f1f6ff] px-6 py-2 text-sm text-[#263b60]">
            <UsersRound size={18} className="text-[#2C6BED]" />
            <span className="flex-1">
              Group call in progress · {activeGroupCall.participant_count}{" "}
              {activeGroupCall.participant_count === 1
                ? "participant"
                : "participants"}
            </span>
            <button
              type="button"
              onClick={onVoiceCall}
              className="rounded-full bg-[#2C6BED] px-4 py-1.5 font-semibold text-white hover:bg-[#1E5AD6]"
            >
              Join
            </button>
          </div>
        )}
    </>
  );
}
