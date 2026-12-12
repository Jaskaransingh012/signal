import { useAuthStore } from "./useAuthStore";
import { create } from "zustand";
import type { Conversation, Message } from "@/types";
const rank = { sending: 0, unconfirmed: 0.5, sent: 1, delivered: 2, read: 3 };
type State = {
  conversations: Conversation[];
  activeId: string | null;
  messages: Record<string, Message[]>;
  typing: Record<string, string[]>;
  connection: "connected" | "reconnecting";
  toast: string | null;
  setConversations: (chats: Conversation[]) => void;
  setActive: (id: string | null) => void;
  setMessages: (id: string, messages: Message[]) => void;
  addMessage: (message: Message) => void;
  removeMessage: (conversationId: string, messageId: string) => void;
  updateReceipt: (id: string, status: Message["status"]) => void;
  setTyping: (id: string, userId: string, active: boolean) => void;
  setConnection: (s: State["connection"]) => void;
  setToast: (s: string | null) => void;
  updateConversation: (chat: Conversation) => void;
};
export const useChatStore = create<State>((set) => ({
  conversations: [],
  activeId: null,
  messages: {},
  typing: {},
  connection: "reconnecting",
  toast: null,
  setConversations: (conversations) =>
    set((s) => {
      const ids = new Set(conversations.map((c) => c.id));
      return {
        conversations,
        activeId: s.activeId && ids.has(s.activeId) ? s.activeId : null,
        messages: Object.fromEntries(
          Object.entries(s.messages).filter(([id]) => ids.has(id)),
        ),
      };
    }),
  setActive: (activeId) => set({ activeId }),
  setMessages: (id, messages) =>
    set((s) => {
      const existing = s.messages[id] || [];
      const merged = [...messages];
      for (const item of existing) {
        const index = merged.findIndex(
          (m) =>
            m.id === item.id ||
            (m.sender_id === item.sender_id &&
              !!item.client_temp_id &&
              m.client_temp_id === item.client_temp_id),
        );
        if (index < 0) merged.push(item);
        else if (rank[item.status] > rank[merged[index].status])
          merged[index] = { ...merged[index], status: item.status };
      }
      return {
        messages: {
          ...s.messages,
          [id]: merged.sort(
            (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
          ),
        },
      };
    }),
  addMessage: (message) =>
    set((s) => {
      const id = message.conversation_id;
      const list = s.messages[id] || [];
      const index = list.findIndex(
        (m) =>
          m.id === message.id ||
          (m.sender_id === message.sender_id &&
            !!message.client_temp_id &&
            m.client_temp_id === message.client_temp_id),
      );
      const next = [...list];
      if (index >= 0)
        next[index] = {
          ...message,
          status:
            rank[list[index].status] > rank[message.status]
              ? list[index].status
              : message.status,
        };
      else next.push(message);
      const chats = s.conversations
        .map((c) =>
          c.id === id
            ? {
                ...c,
                last_message: message,
                updated_at: message.created_at,
                unread_count:
                  c.unread_count +
                  (index < 0 &&
                  message.sender_id !== useAuthStore.getState().user?.id &&
                  s.activeId !== id
                    ? 1
                    : 0),
              }
            : c,
        )
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
      return { messages: { ...s.messages, [id]: next }, conversations: chats };
    }),
  removeMessage: (conversationId, messageId) =>
    set((s) => {
      const next = (s.messages[conversationId] || []).filter(
        (m) => m.id !== messageId,
      );
      return {
        messages: { ...s.messages, [conversationId]: next },
        conversations: s.conversations.map((c) =>
          c.id === conversationId && c.last_message?.id === messageId
            ? {
                ...c,
                last_message: next.at(-1) || null,
                updated_at: next.at(-1)?.created_at || c.updated_at,
              }
            : c,
        ),
      };
    }),
  updateReceipt: (id, status) =>
    set((s) => ({
      messages: Object.fromEntries(
        Object.entries(s.messages).map(([key, list]) => [
          key,
          list.map((m) =>
            m.id === id && rank[status] > rank[m.status] ? { ...m, status } : m,
          ),
        ]),
      ),
    })),
  setTyping: (id, userId, active) =>
    set((s) => ({
      typing: {
        ...s.typing,
        [id]: active
          ? Array.from(new Set([...(s.typing[id] || []), userId]))
          : (s.typing[id] || []).filter((x) => x !== userId),
      },
    })),
  setConnection: (connection) => set({ connection }),
  setToast: (toast) => set({ toast }),
  updateConversation: (chat) =>
    set((s) => ({
      conversations: [
        chat,
        ...s.conversations.filter((c) => c.id !== chat.id),
      ].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)),
    })),
}));
