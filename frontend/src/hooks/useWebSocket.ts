"use client";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import { expireCachedMessages } from "@/hooks/useMessageExpiration";
import { api } from "@/lib/api";
import { refreshContact } from "@/lib/crypto/e2ee";
import {
  forgetDecryptedMessages,
  presentConversation,
  presentMessage,
} from "@/lib/crypto/messagePresentation";
import { socketUrl } from "@/lib/env";
import { useAuthStore } from "@/store/useAuthStore";
import { useChatStore } from "@/store/useChatStore";
import { useCallStore } from "@/store/useCallStore";
import type { CallSignal, GroupCallSignal } from "@/types/calls";
import type { Conversation, Message, MessageReaction } from "@/types";

type ChatEvent =
  | {
      type: "error";
      message: string;
      conversation_id?: string;
      client_temp_id?: string;
    }
  | {
      type: "message:reaction_updated";
      conversation_id: string;
      message_id: string;
      reactions: MessageReaction[];
    }
  | {
      type: "conversation:timer_updated";
      conversation_id: string;
      disappearing_timer_seconds: number | null;
    }
  | { type: "messages:expired"; conversation_id: string; message_ids: string[] }
  | {
      type: "group:updated";
      conversation: Omit<Conversation, "unread_count">;
      added_user_ids?: string[];
    }
  | {
      type: "group:removed";
      conversation_id: string;
      updated_at: string;
      name: string;
    }
  | { type: "message:new"; message: Message }
  | { type: "receipt:update"; message_id: string; status: Message["status"] }
  | {
      type: "typing:start" | "typing:stop";
      conversation_id: string;
      user_id: string;
    }
  | { type: "presence:update"; user_id: string; is_online: boolean };
export function useWebSocket(
  onCall: (signal: CallSignal) => void,
  onDisconnect: () => void,
  onGroupCall: (signal: GroupCallSignal) => void,
) {
  const dispatchGroupCall = useEffectEvent(onGroupCall);
  const dispatchCall = useEffectEvent(onCall);
  const disconnectCall = useEffectEvent(onDisconnect);
  const user = useAuthStore((s) =>
    s.user?.requires_pin_setup ? null : s.user,
  );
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
        if (!disposed && retry === 0)
          console.warn("Could not obtain a live chat connection ticket.");
        reconnect();
        return;
      }
      if (disposed || useAuthStore.getState().user?.id !== user.id) return;

      let ws: WebSocket;
      try {
        ws = new WebSocket(socketUrl(window.location.origin), [
          "signal",
          `ticket.${ticket}`,
        ]);
      } catch {
        if (retry === 0)
          console.warn("Could not start the live chat connection.");
        reconnect();
        return;
      }
      socket.current = ws;
      ws.onopen = () => {
        if (disposed) return;
        retry = 0;
        useChatStore.getState().setConnection("connected");
      };
      ws.onmessage = async (e) => {
        if (disposed) return;
        let payload: Record<string, unknown> & { type: string };
        try {
          payload = JSON.parse(e.data);
        } catch {
          return;
        }
        if (!payload || typeof payload.type !== "string") return;
        if (payload.is_group && payload.type.startsWith("call:")) {
          const action = payload.type.slice("call:".length);
          if (["offer", "answer", "ice"].includes(action))
            dispatchGroupCall({
              ...payload,
              type: "group_call:" + action,
            } as GroupCallSignal);
          else if (action === "room_state")
            dispatchGroupCall({
              ...payload,
              type: "group_call:state",
            } as GroupCallSignal);
          else if (["error", "busy", "room_full"].includes(action))
            dispatchGroupCall({
              ...payload,
              type: "group_call:error",
            } as GroupCallSignal);
          else if (payload.call_type === "video") {
            const rosterType = {
              group_started: "group_call:started",
              group_update: "group_call:update",
              ended: "group_call:ended",
            }[action];
            if (rosterType)
              dispatchGroupCall({
                ...payload,
                type: rosterType,
              } as GroupCallSignal);
          }
          return;
        }
        if (payload.type.startsWith("group_call:")) {
          if (
            payload.call_type === "video" &&
            [
              "group_call:started",
              "group_call:participant_joined",
              "group_call:participant_left",
              "group_call:ended",
            ].includes(payload.type)
          )
            return;
          dispatchGroupCall(payload as unknown as GroupCallSignal);
          return;
        }
        if (payload.type.startsWith("call:")) {
          dispatchCall(payload as unknown as CallSignal);
          return;
        }
        if (payload.type.startsWith("story:")) {
          window.dispatchEvent(
            new CustomEvent("signal-story-event", { detail: payload }),
          );
          return;
        }
        if (
          payload.type === "keys:updated" &&
          typeof payload.user_id === "string" &&
          payload.user_id !== user.id
        ) {
          void refreshContact(user.id, payload.user_id).catch(() => {});
          return;
        }
        const data = payload as unknown as ChatEvent;
        const state = useChatStore.getState();
        if (data.type === "error") {
          state.setToast(data.message);
          if (data.client_temp_id && data.conversation_id)
            state.removeMessage(data.conversation_id, data.client_temp_id);
        }
        if (data.type === "message:reaction_updated") {
          state.updateReactions(
            data.conversation_id,
            data.message_id,
            data.reactions,
          );
          return;
        }
        if (data.type === "conversation:timer_updated") {
          state.setDisappearingTimer(
            data.conversation_id,
            data.disappearing_timer_seconds,
          );
          return;
        }
        if (data.type === "messages:expired") {
          const id = data.conversation_id;
          expireCachedMessages(id, data.message_ids);
          forgetDecryptedMessages(data.message_ids);
          const before = useChatStore
            .getState()
            .conversations.find((chat) => chat.id === id);
          if (before)
            void api
              .conversations()
              .then((chats) => {
                if (disposed) return;
                const fresh = chats.find((chat) => chat.id === id);
                const latest = useChatStore.getState();
                if (
                  fresh &&
                  latest.conversations.find((chat) => chat.id === id) === before
                )
                  latest.updateConversation({
                    ...before,
                    last_message: fresh.last_message,
                    unread_count:
                      latest.activeId === id ? 0 : fresh.unread_count,
                  });
              })
              .catch(() => {});
          return;
        }
        if (data.type === "group:updated" && data.conversation) {
          const chat = data.conversation;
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
          const msg = await presentMessage(data.message, user.id);
          if (disposed) return;
          if (state.groupChanges[msg.conversation_id]?.removed) return;
          state.addMessage(msg);
          if (!state.conversations.some((c) => c.id === msg.conversation_id)) {
            const previousIds = new Set(state.conversations.map((chat) => chat.id));
            api
              .conversations()
              .then(async (cs) => {
                const ready = await Promise.all(
                  cs.map((chat) => presentConversation(chat, user.id)),
                );
                if (!disposed)
                  state.setConversations(ready, state.groupChanges, previousIds);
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
        if (retry === 0)
          console.warn(`Live chat connection closed (code ${e.code}). Reconnecting.`);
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
