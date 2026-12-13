import { useAuthStore } from "./useAuthStore";
import { create } from "zustand";
import type {
  Conversation,
  Message,
  MessageQuote,
  MessageReaction,
} from "@/types";
import { pastDeadline, unavailableQuote } from "@/lib/messagePolish";
const rank = { sending: 0, unconfirmed: 0.5, sent: 1, delivered: 2, read: 3 };
type GroupChange = { updatedAt: string; removed: boolean };
type GroupSnapshot = Omit<Conversation, "unread_count"> & {
  unread_count?: number;
};
const newestFirst = (a: Conversation, b: Conversation) =>
  Date.parse(b.updated_at) - Date.parse(a.updated_at);
const later = (a: string, b: string) =>
  Date.parse(a) > Date.parse(b) || (Date.parse(a) === Date.parse(b) && a > b);
const redactQuote = (message: Message, ids?: Set<string>): Message =>
  message.reply_to &&
  (pastDeadline(message.reply_to.expires_at) ||
    (message.reply_to.id && ids?.has(message.reply_to.id)))
    ? { ...message, reply_to: unavailableQuote }
    : message;

type State = {
  conversations: Conversation[];
  activeId: string | null;
  messages: Record<string, Message[]>;
  typing: Record<string, string[]>;
  connection: "connected" | "reconnecting";
  toast: string | null;
  groupChanges: Record<string, GroupChange>;
  replyingToMessage: MessageQuote | null;
  setReply: (quote: MessageQuote | null) => void;
  updateReactions: (
    chatId: string,
    id: string,
    reactions: MessageReaction[],
  ) => void;
  setDisappearingTimer: (chatId: string, seconds: number | null) => void;
  expireMessages: (chatId: string, ids: string[]) => void;
  setConversations: (
    chats: Conversation[],
    before: Record<string, GroupChange>,
    previousIds: ReadonlySet<string>,
  ) => void;
  syncGroup: (chat: GroupSnapshot) => void;
  removeGroup: (id: string, updatedAt: string) => void;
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
  groupChanges: {},
  replyingToMessage: null,
  setReply: (replyingToMessage) => set({ replyingToMessage }),
  updateReactions: (chatId, id, reactions) =>
    set((s) => {
      const apply = (message: Message) =>
        message.id === id ? { ...message, reactions } : message;
      return {
        messages: {
          ...s.messages,
          [chatId]: (s.messages[chatId] ?? []).map(apply),
        },
        conversations: s.conversations.map((chat) =>
          chat.id === chatId && chat.last_message?.id === id
            ? { ...chat, last_message: apply(chat.last_message) }
            : chat,
        ),
      };
    }),
  setDisappearingTimer: (chatId, seconds) =>
    set((s) => ({
      conversations: s.conversations.map((chat) =>
        chat.id === chatId
          ? { ...chat, disappearing_timer_seconds: seconds }
          : chat,
      ),
    })),
  expireMessages: (chatId, ids) =>
    set((s) => {
      const removed = new Set(ids);
      const clear = (posts: Message[]) =>
        posts
          .filter(
            (message) =>
              !removed.has(message.id) && !pastDeadline(message.expires_at),
          )
          .map((message) => redactQuote(message, removed));
      const remaining = clear(s.messages[chatId] ?? []);
      const reply = s.replyingToMessage;
      return {
        replyingToMessage:
          s.activeId === chatId &&
          reply &&
          (pastDeadline(reply.expires_at) ||
            (reply.id && removed.has(reply.id)))
            ? null
            : reply,
        messages: { ...s.messages, [chatId]: remaining },
        conversations: s.conversations.map((chat) => {
          const last = chat.last_message;
          if (chat.id !== chatId || !last) return chat;
          return {
            ...chat,
            last_message:
              removed.has(last.id) || pastDeadline(last.expires_at)
                ? (remaining
                    .filter((message) => message.status !== "sending")
                    .at(-1) ?? null)
                : redactQuote(last, removed),
          };
        }),
      };
    }),
  setConversations: (chats, before, previousIds) =>
    set((s) => {
      const next = new Map(
        chats
          .filter((chat) => {
            const change = s.groupChanges[chat.id];
            return !change?.removed || later(chat.updated_at, change.updatedAt);
          })
          .map((chat) => [
            chat.id,
            {
              ...chat,
              last_message:
                chat.last_message && !pastDeadline(chat.last_message.expires_at)
                  ? redactQuote(chat.last_message)
                  : null,
            },
          ]),
      );
      for (const chat of s.conversations) {
        const change = s.groupChanges[chat.id];
        const incoming = next.get(chat.id);
        // A direct chat may have opened after the list request started.
        if (chat.type === "direct" && !incoming && !previousIds.has(chat.id))
          next.set(chat.id, chat);
        if (
          change &&
          !change.removed &&
          ((incoming && later(change.updatedAt, incoming.updated_at)) ||
            (!incoming && before[chat.id] !== change))
        )
          next.set(chat.id, chat);
      }
      const groupChanges = { ...s.groupChanges };
      for (const id of next.keys()) {
        if (groupChanges[id]?.removed) delete groupChanges[id];
      }
      return {
        groupChanges,
        conversations: [...next.values()].sort(newestFirst),
        activeId: s.activeId && next.has(s.activeId) ? s.activeId : null,
        messages: Object.fromEntries(
          Object.entries(s.messages).filter(([id]) => next.has(id)),
        ),
      };
    }),
  syncGroup: (chat) =>
    set((s) => {
      const change = s.groupChanges[chat.id];
      if (change && !later(chat.updated_at, change.updatedAt)) return s;
      const current = s.conversations.find((item) => item.id === chat.id);
      const newerTimeline =
        current && later(current.updated_at, chat.updated_at);
      const updated = {
        ...chat,
        updated_at: newerTimeline ? current.updated_at : chat.updated_at,
        last_message: newerTimeline ? current.last_message : chat.last_message,
        unread_count: current?.unread_count ?? chat.unread_count ?? 0,
      };
      return {
        groupChanges: {
          ...s.groupChanges,
          [chat.id]: { updatedAt: chat.updated_at, removed: false },
        },
        conversations: [
          updated,
          ...s.conversations.filter((item) => item.id !== chat.id),
        ].sort(newestFirst),
      };
    }),
  removeGroup: (id, updatedAt) =>
    set((s) => {
      const change = s.groupChanges[id];
      if (change && !later(updatedAt, change.updatedAt)) return s;
      const messages = { ...s.messages };
      const typing = { ...s.typing };
      delete messages[id];
      delete typing[id];
      return {
        groupChanges: { ...s.groupChanges, [id]: { updatedAt, removed: true } },
        conversations: s.conversations.filter((chat) => chat.id !== id),
        activeId: s.activeId === id ? null : s.activeId,
        replyingToMessage: s.activeId === id ? null : s.replyingToMessage,
        messages,
        typing,
      };
    }),
  setActive: (activeId) =>
    set((s) =>
      activeId === s.activeId ? s : { activeId, replyingToMessage: null },
    ),
  setMessages: (id, messages) =>
    set((s) => {
      if (s.groupChanges[id]?.removed) return s;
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
          [id]: merged
            .filter((message) => !pastDeadline(message.expires_at))
            .map((message) => redactQuote(message))
            .sort(
              (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
            ),
        },
      };
    }),
  addMessage: (message) =>
    set((s) => {
      if (pastDeadline(message.expires_at)) return s;
      message = redactQuote(message);
      const id = message.conversation_id;
      if (s.groupChanges[id]?.removed) return s;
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
      else {
        next.push(message);
        next.sort(
          (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
        );
      }
      const chats = s.conversations
        .map((c) =>
          c.id === id
            ? {
                ...c,
                last_message:
                  c.last_message &&
                  later(c.last_message.created_at, message.created_at)
                    ? c.last_message
                    : message,
                updated_at: later(c.updated_at, message.created_at)
                  ? c.updated_at
                  : message.created_at,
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
        .sort(newestFirst);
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
      ].sort(newestFirst),
    })),
}));
