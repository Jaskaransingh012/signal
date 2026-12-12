"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useChatStore } from "@/store/useChatStore";
import { Info } from "lucide-react";
import type { Conversation, Message, User } from "@/types";
import { CallMessageBubble } from "./calls/CallMessageBubble";
import { MessageBubble } from "./MessageBubble";
const label = (date: string) => {
  const d = new Date(date),
    now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  return d.toDateString() === y.toDateString()
    ? "Yesterday"
    : d.toLocaleDateString();
};
export function MessageList({
  chat,
  messages,
  user,
  typing,
  onCallBack,
}: {
  chat: Conversation;
  messages: Message[];
  user: User;
  typing: boolean;
  onCallBack: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  async function older() {
    const first = messages[0];
    if (!first || loading) return;
    setLoading(true);
    try {
      const page = await api.messages(chat.id, first.id);
      const state = useChatStore.getState();
      if (state.activeId === chat.id) state.setMessages(chat.id, page);
      setComplete(page.length < 200);
    } catch {
      useChatStore.getState().setToast("Could not load older messages");
    } finally {
      setLoading(false);
    }
  }
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.at(-1)?.id, typing, chat.id]);
  let previous: Message | undefined,
    day = "";
  return (
    <div className="flex-1 overflow-y-auto px-8 pb-5">
      <div className="mx-auto my-7 flex max-w-sm items-center justify-center gap-2 rounded-full bg-[#f0f0f0] px-4 py-2 text-center text-[11px] text-[#5e5e5e]">
        <Info size={13} /> Messages are stored on the server
      </div>
      {!complete && messages.length >= 200 && (
        <button
          disabled={loading}
          onClick={older}
          className="mx-auto block text-sm font-medium text-blue-700"
        >
          {loading ? "Loading…" : "Load older messages"}
        </button>
      )}
      {messages.map((m) => {
        const currentDay = label(m.created_at);
        const divider = currentDay !== day;
        day = currentDay;
        const compact =
          !!previous &&
          previous.sender_id === m.sender_id &&
          Date.parse(m.created_at) - Date.parse(previous.created_at) < 300000;
        previous = m;
        return (
          <div key={m.id}>
            {divider && (
              <div className="my-5 text-center text-xs font-medium text-[#888]">
                {currentDay}
              </div>
            )}
            {m.message_type === "system" ? (
              <div className="my-4 text-center">
                <span className="rounded-full bg-[#f0f0f0] px-3 py-1 text-xs text-[#5e5e5e]">
                  {m.content}
                </span>
              </div>
            ) : m.message_type === "call" ? (
              <CallMessageBubble
                message={m}
                own={m.sender_id === user.id}
                onCall={onCallBack}
              />
            ) : (
              <MessageBubble
                message={m}
                own={m.sender_id === user.id}
                group={chat.type === "group"}
                sender={chat.members.find((u) => u.id === m.sender_id)}
                compact={compact}
              />
            )}
          </div>
        );
      })}
      {typing && (
        <div className="mt-3 w-fit rounded-full bg-[#e9e9e9] px-4 py-2 text-[#777]">
          <span className="animate-pulse">● ● ●</span>
        </div>
      )}
      <div ref={bottom} />
    </div>
  );
}
