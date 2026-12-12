"use client";
import { useState } from "react";
import { Timer } from "lucide-react";
import { timerBadge } from "@/lib/messagePolish";
import { commandKeyLabel } from "@/hooks/useKeyboardShortcuts";
import {
  Search,
  SquarePen,
  UsersRound,
  CheckCheck,
  Phone,
  Video,
} from "lucide-react";
import type { Conversation, User } from "@/types";
import {
  callClock,
  callLabel,
  callMetadata,
  groupCallLabel,
} from "@/lib/calls";
import { useCallStore } from "@/store/useCallStore";
import { Avatar } from "./Avatar";
const preview = (message: Conversation["last_message"]) => {
  if (!message) return "Start a conversation";
  if (message.message_type === "call") {
    const call = callMetadata(message.content);
    const video = call?.call_type === "video";
    const icon = video ? "📹" : "📞";
    if (call?.is_group)
      return `${icon} ${groupCallLabel(call.status, call.call_type)}`;
    if (call?.status === "completed")
      return `${icon} ${video ? "Video" : "Voice"} call (${callClock(call.duration_seconds)})`;
    return `${icon} ${call ? callLabel(call.status, "incoming", call.call_type) : "Voice call"}`;
  }
  const item = message.attachments?.[0];
  if (message.message_type === "image")
    return "📷 " + (message.content || "Photo");
  if (message.message_type === "file")
    return "📄 " + (item?.original_filename || "File");
  if (message.message_type === "voice")
    return (
      "🎤 Voice message" +
      (item?.duration_ms
        ? ` (${Math.floor(item.duration_ms / 60000)}:${String(Math.floor((item.duration_ms / 1000) % 60)).padStart(2, "0")})`
        : "")
    );
  return message.content || "Start a conversation";
};
const time = (date: string) =>
  new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export function ConversationList({
  chats,
  activeId,
  user,
  onSelect,
  onAdd,
  onGroup,
  query,
  setQuery,
}: {
  chats: Conversation[];
  activeId: string | null;
  user: User;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onGroup: () => void;
  query: string;
  setQuery: (value: string) => void;
}) {
  const activeCalls = useCallStore((s) => s.activeGroupCalls);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const visible = chats.filter(
    (c) =>
      (filter === "all" || c.unread_count > 0) &&
      c.name.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <aside className="flex w-[320px] shrink-0 flex-col border-r border-[#e2e2e2] bg-[#f6f6f6]">
      <div className="flex items-center justify-between px-5 pb-4 pt-7">
        <h1 className="text-[22px] font-bold tracking-tight">Chats</h1>
        <div className="flex gap-3">
          <button
            title="Add contact"
            onClick={onAdd}
            className="text-[#505050] hover:text-[#2C6BED]"
          >
            <SquarePen size={21} />
          </button>
          <button
            title="New group"
            onClick={onGroup}
            className="text-[#505050] hover:text-[#2C6BED]"
          >
            <UsersRound size={21} />
          </button>
        </div>
      </div>
      <div className="px-4">
        <div className="flex items-center gap-2 rounded-full bg-[#e9e9e9] px-4 py-2 text-[#777]">
          <Search size={18} />
          <input
            aria-label="Search conversations"
            data-sidebar-search
            title={`Search conversations (${commandKeyLabel()}+K)`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            className="w-full bg-transparent text-sm text-[#222] outline-none"
          />
        </div>
        <div className="flex gap-2 py-4">
          {(["all", "unread"] as const).map((x) => (
            <button
              key={x}
              onClick={() => setFilter(x)}
              className={`rounded-full px-4 py-1 text-sm font-medium ${filter === x ? "bg-[#dfe8ff] text-[#2C6BED]" : "text-[#666] hover:bg-[#e9e9e9]"}`}
            >
              {x === "all" ? "All" : "Unread"}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto">
        {visible.length === 0 ? (
          <div className="px-6 py-16 text-center text-sm text-[#777]">
            No conversations found
          </div>
        ) : (
          visible.map((chat) => {
            const other =
              chat.members.find((m) => m.id !== user.id) || chat.members[0];
            const avatar = {
              ...other,
              display_name: chat.name,
              avatar_initials:
                chat.type === "group"
                  ? Array.from(chat.name).slice(0, 2).join("").toUpperCase()
                  : other?.avatar_initials || "",
              avatar_color: chat.avatar_color,
            };
            return (
              <button
                key={chat.id}
                aria-label={chat.name}
                aria-current={activeId === chat.id ? "true" : undefined}
                onClick={() => onSelect(chat.id)}
                className={`flex w-full gap-3 px-4 py-3 text-left ${activeId === chat.id ? "bg-[#e5e5e5]" : "hover:bg-[#ededed]"}`}
              >
                <Avatar
                  user={avatar}
                  online={chat.type === "direct"}
                  size={48}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`truncate text-[15px] ${chat.unread_count ? "font-bold" : "font-semibold"}`}
                    >
                      {chat.name}
                    </span>
                    {!!chat.disappearing_timer_seconds && (
                      <span
                        title="Disappearing messages"
                        className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-[#2C6BED]"
                      >
                        <Timer size={12} />{" "}
                        {timerBadge(chat.disappearing_timer_seconds)}
                      </span>
                    )}
                    {activeCalls[chat.id]?.participant_count > 0 && (
                      <span
                        title="Group call in progress"
                        className="ml-auto rounded-full bg-emerald-100 p-1 text-emerald-800"
                      >
                        {activeCalls[chat.id]?.call_type === "video" ? (
                          <Video size={12} />
                        ) : (
                          <Phone size={12} />
                        )}
                      </span>
                    )}
                    <time className="shrink-0 text-[11px] text-[#777]">
                      {time(chat.updated_at)}
                    </time>
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-[13px] text-[#777]">
                    {chat.last_message?.sender_id === user.id &&
                      chat.last_message.message_type !== "call" && (
                        <CheckCheck size={14} />
                      )}
                    <span className="truncate">
                      {preview(chat.last_message)}
                    </span>
                    {chat.unread_count > 0 && (
                      <span className="ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-[#2C6BED] px-1 text-[11px] text-white">
                        {chat.unread_count}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
