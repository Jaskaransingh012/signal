"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useChatStore } from "@/store/useChatStore";
import { Info } from "lucide-react";
import type { Conversation, Message, User } from "@/types";
import type { CallType } from "@/types/calls";
import { CallMessageBubble } from "./calls/CallMessageBubble";
import { MessageBubble } from "./MessageBubble";
import { ReactionBar } from "./ReactionBar";
import { pastDeadline, quoteFor } from "@/lib/messagePolish";
import { useMessageExpiration } from "@/hooks/useMessageExpiration";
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
import { presentMessage } from "@/lib/crypto/messagePresentation";

export function MessageList({
  chat,
  messages,
  user,
  typing,
  onCallBack,
  onReact,
  onRevealQuote,
}: {
  chat: Conversation;
  messages: Message[];
  user: User;
  typing: boolean;
  onCallBack: (type: CallType) => void;
  onReact: (id: string, emoji: string) => boolean;
  onRevealQuote: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [jump, setJump] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const now = useMessageExpiration(
    chat.id,
    useChatStore((s) => s.messages[chat.id]) ?? messages,
  );
  useEffect(() => {
    if (!jump) return;
    const node = scroll.current?.querySelector(
      `[data-message-id="${CSS.escape(jump)}"]`,
    );
    if (node) {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlight(jump);
    } else {
      useChatStore
        .getState()
        .setToast("Original message is not in the loaded history");
    }
    setJump(null);
  }, [jump]);
  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(null), 1500);
    return () => window.clearTimeout(timer);
  }, [highlight]);
  async function older() {
    const first = messages[0];
    if (!first || loading) return;
    setLoading(true);
    try {
      const raw = await api.messages(chat.id, first.id);
      const page = await Promise.all(
        raw.map((message) => presentMessage(message, user.id)),
      );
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
    <div ref={scroll} className="flex-1 overflow-y-auto px-8 pb-5">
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
      {messages
        .filter((m) => !pastDeadline(m.expires_at, now))
        .map((m) => {
          const currentDay = label(m.created_at);
          const divider = currentDay !== day;
          day = currentDay;
          const compact =
            !!previous &&
            previous.sender_id === m.sender_id &&
            Date.parse(m.created_at) - Date.parse(previous.created_at) < 300000;
          previous = m;
          const own = m.sender_id === user.id;
          const sender = chat.members.find(
            (person) => person.id === m.sender_id,
          );
          return (
            <div key={m.id}>
              {divider && (
                <div className="my-5 text-center text-xs font-medium text-[#888]">
                  {currentDay}
                </div>
              )}
              <div
                data-message-id={m.id}
                className={`rounded-xl transition-colors duration-300 ${highlight === m.id ? "bg-[#e4eeff] ring-2 ring-[#2C6BED]/65" : ""}`}
              >
                {m.message_type === "system" ? (
                  <div className="my-4 text-center">
                    <span className="rounded-full bg-[#f0f0f0] px-3 py-1 text-xs text-[#5e5e5e]">
                      {m.content}
                    </span>
                  </div>
                ) : (
                  <div
                    className={`flex ${own ? "justify-end" : "justify-start"}`}
                  >
                    <div className="group/message relative min-w-0 max-w-[65%]">
                      {m.message_type === "call" ? (
                        <CallMessageBubble
                          message={m}
                          own={own}
                          onCall={onCallBack}
                        />
                      ) : (
                        <MessageBubble
                          message={m}
                          own={own}
                          group={chat.type === "group"}
                          sender={sender}
                          compact={compact}
                          now={now}
                          onJump={(id) => {
                            onRevealQuote();
                            setJump(id);
                          }}
                        />
                      )}
                      {m.status !== "sending" && m.status !== "unconfirmed" && (
                        <ReactionBar
                          own={own}
                          userId={user.id}
                          reactions={m.reactions ?? []}
                          onReact={(emoji) => onReact(m.id, emoji)}
                          onReply={() =>
                            useChatStore
                              .getState()
                              .setReply(
                                quoteFor(
                                  m,
                                  sender?.display_name ?? "Former member",
                                ),
                              )
                          }
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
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
