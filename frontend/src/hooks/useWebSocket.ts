"use client";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import { API_URL, api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { useChatStore } from "@/store/useChatStore";
import { useCallStore } from "@/store/useCallStore";
import type { CallSignal, GroupCallSignal } from "@/types/calls";
import type { Conversation, Message } from "@/types";
export function useWebSocket(
  onCall: (signal: CallSignal) => void,
  onDisconnect: () => void,
  onGroupCall: (signal: GroupCallSignal) => void,
) {
  const dispatchGroupCall = useEffectEvent(onGroupCall);
  const dispatchCall = useEffectEvent(onCall);
  const disconnectCall = useEffectEvent(onDisconnect);
  const user = useAuthStore((s) => s.user);
  const socket = useRef<WebSocket | null>(null);
  useEffect(() => {
    if (!user) return;
    let disposed = false,
      retry = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const reconnect = () => {
      if (disposed || !useAuthStore.getState().user) return;
      useChatStore.getState().setConnection("reconnecting");
      timer = setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++));
    };
    const connect = async () => {
      if (disposed) return;
      let ticket: string;
      try {
        ticket = (await api.ticket()).ticket;
      } catch {
        reconnect();
        return;
      }
      if (disposed || useAuthStore.getState().user?.id !== user.id) return;

      const url = new URL(API_URL || window.location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.pathname = "/ws";

      url.searchParams.set("ticket", ticket);
      const ws = new WebSocket(url);
      socket.current = ws;
      ws.onopen = () => {
        if (disposed) return;
        retry = 0;
        useChatStore.getState().setConnection("connected");
      };
      ws.onmessage = async (e) => {
        if (disposed) return;
        let data: Record<string, any>;
        try {
          data = JSON.parse(e.data);
        } catch {
          return;
        }
        if (!data || typeof data.type !== "string") return;
        if (data.type.startsWith("group_call:")) {
          dispatchGroupCall(data as GroupCallSignal);
          return;
        }
        if (data.type.startsWith("call:")) {
          dispatchCall(data as CallSignal);
          return;
        }
        const state = useChatStore.getState();
        if (data.type === "error") state.setToast(data.message);
        if (data.type === "group:updated" && data.conversation) {
          const chat = data.conversation as Omit<Conversation, "unread_count">;
          const isNew = !state.conversations.some(
            (item) => item.id === chat.id,
          );
          state.syncGroup(chat);
          if (
            chat.active_call &&
            !useChatStore.getState().groupChanges[chat.id]?.removed
          )
            useCallStore.getState().syncGroupCall(chat.active_call);
          const applied = useChatStore.getState().groupChanges[chat.id];
          if (
            isNew &&
            applied?.updatedAt === chat.updated_at &&
            !applied.removed &&
            data.added_user_ids?.includes(user.id)
          ) {
            state.setToast(`You were added to ${chat.name}`);
          }
          return;
        }
        if (data.type === "group:removed") {
          state.removeGroup(data.conversation_id, data.updated_at);
          const applied =
            useChatStore.getState().groupChanges[data.conversation_id];
          if (applied?.removed && applied.updatedAt === data.updated_at) {
            for (const [key, timer] of typingTimers) {
              if (key.startsWith(data.conversation_id + ":")) {
                clearTimeout(timer);
                typingTimers.delete(key);
              }
            }
            useCallStore.getState().forgetGroup(data.conversation_id);
            state.setToast(`You were removed from ${data.name}`);
          }
          return;
        }
        if (data.type === "message:new") {
          const msg = data.message as Message;
          if (state.groupChanges[msg.conversation_id]?.removed) return;
          state.addMessage(msg);
          if (!state.conversations.some((c) => c.id === msg.conversation_id)) {
            api
              .conversations()
              .then((cs) => {
                if (!disposed) state.setConversations(cs, state.groupChanges);
              })
              .catch(() => {
                if (!disposed) state.setToast("Could not sync chats");
              });
          }
          if (msg.sender_id !== user.id) {
            if (state.activeId === msg.conversation_id) {
              ws.send(
                JSON.stringify({
                  type: "message:read",
                  conversation_id: msg.conversation_id,
                }),
              );
            } else if (
              msg.message_type !== "call" &&
              msg.message_type !== "system"
            )
              state.setToast("New message in another chat");
          }
        }
        if (data.type === "receipt:update")
          state.updateReceipt(data.message_id, data.status);
        if (data.type === "typing:start" || data.type === "typing:stop") {
          if (state.groupChanges[data.conversation_id]?.removed) return;
          state.setTyping(
            data.conversation_id,
            data.user_id,
            data.type === "typing:start",
          );
          const key = data.conversation_id + ":" + data.user_id;
          clearTimeout(typingTimers.get(key));
          typingTimers.delete(key);
          if (data.type === "typing:start")
            typingTimers.set(
              key,
              setTimeout(() => {
                typingTimers.delete(key);
                if (!disposed)
                  state.setTyping(data.conversation_id, data.user_id, false);
              }, 3000),
            );
        }
        if (data.type === "presence:update") {
          const chats = state.conversations.map((c) => ({
            ...c,
            members: c.members.map((m) =>
              m.id === data.user_id ? { ...m, is_online: data.is_online } : m,
            ),
          }));
          useChatStore.setState({ conversations: chats });
          if (!data.is_online)
            for (const c of chats) state.setTyping(c.id, data.user_id, false);
        }
      };
      ws.onclose = (e) => {
        if (disposed) return;
        socket.current = null;
        disconnectCall();
        if (e.code === 4401) {
          // A local logout may have closed the socket before its HTTP response arrived.
          if (!useAuthStore.getState().signingOut)
            useAuthStore.getState().clear(true);
          return;
        }
        reconnect();
      };
    };
    connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      typingTimers.forEach((t) => clearTimeout(t));
      socket.current?.close();
      socket.current = null;
    };
  }, [user?.id]);
  return useCallback((event: Record<string, unknown>) => {
    if (socket.current?.readyState === WebSocket.OPEN) {
      socket.current.send(JSON.stringify(event));
      return true;
    }
    useChatStore.getState().setToast("Reconnecting. Please try again.");
    return false;
  }, []);
}
