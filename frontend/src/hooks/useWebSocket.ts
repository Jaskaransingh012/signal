"use client";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import { expireCachedMessages } from "@/hooks/useMessageExpiration";
import { api, ApiError } from "@/lib/api";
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
  const sendRef = useRef<((event: Record<string, unknown>) => void) | null>(
    null,
  );
  useEffect(() => {
    if (!user) return;
    let disposed = false,
      retry = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const controller = new AbortController();
    const fail = () => {
      useChatStore.getState().setConnection("reconnecting");
    };
    const connected = () => {
      retry = 0;
      useChatStore.getState().setConnection("connected");
    };
    const later = (run: () => void) => {
      if (!disposed)
        timer = setTimeout(run, Math.min(8000, 500 * 2 ** retry++));
    };
    const receive = async (value: Record<string, unknown>) => {
      if (disposed || typeof value.type !== "string") return;
      const payload = value as Record<string, unknown> & { type: string };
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
                  unread_count: latest.activeId === id ? 0 : fresh.unread_count,
                });
            })
            .catch(() => {});
        return;
      }
      if (data.type === "group:updated" && data.conversation) {
        const chat = data.conversation;
        const isNew = !state.conversations.some((item) => item.id === chat.id);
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
          const previousIds = new Set(
            state.conversations.map((chat) => chat.id),
          );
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
            sendRef.current?.({
              type: "message:read",
              conversation_id: msg.conversation_id,
            });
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
    let received = Promise.resolve();
    const queueIncoming = (value: Record<string, unknown>) => {
      received = received
        .then(() => receive(value))
        .catch(() => {
          if (!disposed)
            useChatStore.getState().setToast("Could not apply a chat update.");
        });
    };

    const http =
      process.env.NEXT_PUBLIC_REALTIME_TRANSPORT === "http" ||
      (process.env.NODE_ENV === "production" &&
        process.env.NEXT_PUBLIC_REALTIME_TRANSPORT !== "websocket");
    let ws: WebSocket | undefined;
    let closeLease: (() => void) | undefined;
    if (http) {
      let id = crypto.randomUUID();
      let cursor: number | null = null;
      let outgoing = Promise.resolve();
      closeLease = () => {
        if (cursor !== null) api.closeRealtime(id);
      };
      window.addEventListener("pagehide", closeLease);
      const requestSignal = () =>
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      const reconnectExpired = (error: unknown) => {
        if (!(error instanceof ApiError) || error.status !== 409) return false;
        sendRef.current = null;
        cursor = null;
        id = crypto.randomUUID();
        disconnectCall();
        return true;
      };
      const sync = async () => {
        if (disposed) return;
        try {
          if (cursor === null) {
            cursor = (await api.openRealtime(id, requestSignal())).cursor;
          }
          const batch = await api.pollRealtime(id, cursor, requestSignal());
          if (disposed) return;
          if (sendRef.current === null) {
            sendRef.current = (event) => {
              const connectionId = id;
              outgoing = outgoing
                .then(async () => {
                  if (disposed || connectionId !== id) return;
                  await api.sendRealtime(connectionId, event, requestSignal());
                })
                .catch((error: unknown) => {
                  if (disposed) return;
                  if (connectionId === id) reconnectExpired(error);
                  const text =
                    error instanceof Error
                      ? error.message
                      : "Could not send chat update.";
                  if (
                    typeof event.type === "string" &&
                    (event.type.startsWith("call:") ||
                      event.type.startsWith("group_call:"))
                  ) {
                    queueIncoming({
                      type: event.type.startsWith("group_call:")
                        ? "group_call:error"
                        : "call:error",
                      action: event.type,
                      call_id: event.call_id,
                      request_id: event.request_id,
                      conversation_id: event.conversation_id,
                      code: "UNAVAILABLE",
                      message: text,
                    });
                  } else {
                    // The request may have committed before its response was lost.
                    // Let the normal acknowledgment timeout reconcile optimistic sends.
                    useChatStore.getState().setToast(text);
                  }
                });
            };
          }
          cursor = batch.cursor;
          for (const event of batch.events) queueIncoming(event);
          connected();
          timer = setTimeout(
            sync,
            batch.more ? 0 : document.hidden ? 2500 : 800,
          );
        } catch (error) {
          if (disposed) return;
          reconnectExpired(error);
          sendRef.current = null;
          fail();
          later(sync);
        }
      };
      void sync();
    } else {
      const connect = async () => {
        if (disposed) return;
        try {
          const { ticket } = await api.ticket();
          if (disposed) return;
          ws = new WebSocket(socketUrl(window.location.origin), [
            "signal",
            `ticket.${ticket}`,
          ]);
          ws.onopen = () => {
            if (disposed || !ws) return;
            const openSocket = ws;
            sendRef.current = (event) => openSocket.send(JSON.stringify(event));
            connected();
          };
          ws.onmessage = (event) => {
            try {
              queueIncoming(JSON.parse(event.data));
            } catch {
              // A malformed frame must not interrupt subsequent messages.
            }
          };
          ws.onclose = (event) => {
            if (disposed) return;
            sendRef.current = null;
            disconnectCall();
            if (event.code === 4401) {
              if (!useAuthStore.getState().signingOut)
                useAuthStore.getState().clear(true);
              return;
            }
            fail();
            later(connect);
          };
        } catch {
          if (!disposed) {
            fail();
            later(connect);
          }
        }
      };
      void connect();
    }
    return () => {
      disposed = true;
      controller.abort();
      if (closeLease) {
        window.removeEventListener("pagehide", closeLease);
        closeLease();
      }
      clearTimeout(timer);
      typingTimers.forEach((t) => clearTimeout(t));
      sendRef.current = null;
      ws?.close();
    };
  }, [user?.id]);
  return useCallback((event: Record<string, unknown>) => {
    if (sendRef.current) {
      sendRef.current(event);
      return true;
    }
    useChatStore.getState().setToast("Reconnecting. Please try again.");
    return false;
  }, []);
}
