"use client";

import { useEffect, useState } from "react";
import { forgetAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { useChatStore } from "@/store/useChatStore";
import type { Message } from "@/types";
import { pastDeadline } from "@/lib/messagePolish";

export function expireCachedMessages(
  chatId: string,
  messageIds: string[] = [],
) {
  const state = useChatStore.getState();
  const ids = new Set(messageIds);
  const last = state.conversations.find(
    (chat) => chat.id === chatId,
  )?.last_message;
  for (const message of [
    ...(state.messages[chatId] ?? []),
    ...(last ? [last] : []),
  ]) {
    if (ids.has(message.id) || pastDeadline(message.expires_at)) {
      ids.add(message.id);
      message.attachments.forEach(({ url }) => forgetAuthenticatedMedia(url));
    }
  }
  state.expireMessages(chatId, [...ids]);
}

export function useMessageExpiration(chatId: string, messages: Message[]) {
  const [now, setNow] = useState(() => Date.now());
  let deadline = Infinity;
  for (const message of messages) {
    for (const date of [message.expires_at, message.reply_to?.expires_at])
      if (date) deadline = Math.min(deadline, Date.parse(date));
  }
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    function tick() {
      setNow(Date.now());
      const state = useChatStore.getState();
      if (
        state.messages[chatId]?.some(
          (m) =>
            pastDeadline(m.expires_at) || pastDeadline(m.reply_to?.expires_at),
        ) ||
        pastDeadline(state.replyingToMessage?.expires_at)
      )
        expireCachedMessages(chatId);
    }
    tick();
    const interval = window.setInterval(tick, 2000);
    const timeout = window.setTimeout(tick, Math.max(0, deadline - Date.now()));
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
    };
  }, [chatId, deadline]);
  return now;
}
