"use client";
import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { api, hydrate } from "@/lib/api";
import {
  encryptAttachment,
  encryptMessage,
  ensureKeys,
} from "@/lib/crypto/e2ee";
import {
  clearDecryptedMessages,
  presentConversation,
  presentMessage,
} from "@/lib/crypto/messagePresentation";
import { useAuthStore, storageKey, savedSession } from "@/store/useAuthStore";
import { useChatStore } from "@/store/useChatStore";
import { useVoiceCall } from "@/hooks/useVoiceCall";
import { useCallStore } from "@/store/useCallStore";
import { callLabel, callMetadata, groupCallLabel } from "@/lib/calls";
import { ActiveCallOverlay } from "@/components/calls/ActiveCallOverlay";
import { IncomingCallModal } from "@/components/calls/IncomingCallModal";
import {
  GroupCallOverlay,
  IncomingGroupCallPrompt,
} from "@/components/calls/GroupCallOverlay";
import { GroupRemoteAudio } from "@/components/calls/GroupRemoteAudio";
import { CallsHistoryPanel } from "@/components/calls/CallsHistoryPanel";
import type { CallType } from "@/types/calls";
import type { Conversation, Message } from "@/types";
import { CreatePINScreen } from "@/components/CreatePINScreen";
import { AuthScreen } from "@/components/AuthScreen";
import { NavRail, type NavTab } from "@/components/NavRail";
import { StoriesPanel } from "@/components/stories/StoriesPanel";
import { changedContact } from "@/lib/crypto/e2ee";
import { ConversationList } from "@/components/ConversationList";
import { ChatHeader } from "@/components/ChatHeader";
import { MessageList } from "@/components/MessageList";
import { MessageComposer } from "@/components/MessageComposer";
import { AddContactModal } from "@/components/AddContactModal";
import { CreateGroupModal } from "@/components/CreateGroupModal";
import { SettingsModal } from "@/components/SettingsModal";
import { GroupInfoDrawer } from "@/components/GroupInfoDrawer";

import { ToastContainer } from "@/components/ToastContainer";
import { KeyboardShortcutsModal } from "@/components/KeyboardShortcutsModal";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
export default function Home() {
  const account = useAuthStore((s) => s.user);
  const user = account?.requires_pin_setup ? null : account,
    setUser = useAuthStore((s) => s.setUser),
    chats = useChatStore((s) => s.conversations),
    activeId = useChatStore((s) => s.activeId),
    messages = useChatStore((s) => s.messages),
    typing = useChatStore((s) => s.typing),
    connection = useChatStore((s) => s.connection);
  const [loading, setLoading] = useState(true),
    [tab, setTab] = useState<NavTab>("chats"),
    [storiesUnread, setStoriesUnread] = useState(false),
    [changedPeer, setChangedPeer] = useState<string | null>(null),
    [modal, setModal] = useState<"add" | "group" | "settings" | null>(null),
    [info, setInfo] = useState(false),
    [search, setSearch] = useState(false),
    [searchText, setSearchText] = useState(""),
    [sidebarQuery, setSidebarQuery] = useState(""),
    [shortcuts, setShortcuts] = useState(false),
    [dragging, setDragging] = useState(false);
  const voice = useVoiceCall();
  const phase = useCallStore((s) => s.phase);
  const caller = useCallStore((s) => s.peer);
  const joining = useCallStore((s) => s.joining);
  const callType = useCallStore((s) => s.callType);
  const groupPrompt = useCallStore((s) => s.groupPrompt);
  const groupSession = useCallStore((s) => s.groupSession);
  const activeGroupCall = useCallStore((s) =>
    activeId ? s.activeGroupCalls[activeId] : undefined,
  );
  const sendEvent = voice.sendEvent,
    state = useChatStore.getState(),
    active = chats.find((c) => c.id === activeId);
  useEffect(() => {
    let disposed = false;
    localStorage.removeItem("signal-token");
    localStorage.removeItem("signal-user-id");
    const clear = () => {
      setUser(null);
      clearDecryptedMessages();
      useChatStore.setState(useChatStore.getInitialState());
      setModal(null);
      setTab("chats");
      setStoriesUnread(false);
      setChangedPeer(null);
      setInfo(false);
      setSearch(false);
      setSearchText("");
      setSidebarQuery("");
      setShortcuts(false);
    };
    const sync = (event: StorageEvent) => {
      if (
        event.key === storageKey &&
        savedSession()?.id !== useAuthStore.getState().session
      )
        window.location.reload();
    };
    window.addEventListener("auth-cleared", clear);
    window.addEventListener("storage", sync);
    hydrate()
      .catch(() => {})
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
      window.removeEventListener("auth-cleared", clear);
      window.removeEventListener("storage", sync);
    };
  }, [setUser]);
  useEffect(() => {
    if (!user) return;
    const prepare = () => ensureKeys(user.id).catch(() => {});
    void prepare();
    const update = setInterval(() => void prepare(), 60000);
    return () => clearInterval(update);
  }, [user?.id]);
  useEffect(() => {
    if (!user) return;
    let disposed = false;
    const { conversations, groupChanges } = useChatStore.getState();
    const previousIds = new Set(conversations.map((chat) => chat.id));
    const groupsBeforeRequest = useCallStore.getState().activeGroupCalls;
    api
      .conversations()
      .then(async (raw) => {
        const cs = await Promise.all(
          raw.map((chat) => presentConversation(chat, user.id)),
        );
        if (disposed) return;
        state.setConversations(cs, groupChanges, previousIds);
        const callState = useCallStore.getState();
        for (const chat of cs) {
          if (chat.active_call) callState.syncGroupCall(chat.active_call);
          else if (
            chat.active_call === null &&
            callState.activeGroupCalls[chat.id] === groupsBeforeRequest[chat.id]
          )
            callState.forgetGroup(chat.id);
        }
        if (!useChatStore.getState().activeId && cs[0])
          state.setActive(useChatStore.getState().conversations[0]?.id ?? null);
      })
      .catch(() => {
        if (!disposed)
          state.setToast("Could not load conversations. Try reloading.");
      });
    return () => {
      disposed = true;
    };
  }, [user?.id, connection]);
  useEffect(() => {
    if (!activeId || !user) return;
    let disposed = false;
    api
      .messages(activeId)
      .then(async (list) => {
        if (disposed) return;
        const ready = await Promise.all(
          list.map((message) => presentMessage(message, user.id)),
        );
        if (disposed) return;
        state.setMessages(activeId, ready);
        await api.read(activeId);
        if (!disposed)
          useChatStore.setState((s) => ({
            conversations: s.conversations.map((c) =>
              c.id === activeId ? { ...c, unread_count: 0 } : c,
            ),
          }));
      })
      .catch(() => {
        if (!disposed) state.setToast("Could not sync messages");
      });
    return () => {
      disposed = true;
    };
  }, [activeId, user?.id, connection]);
  useEffect(() => {
    if (!user || !active) return;
    let disposed = false;
    const find = async () => {
      const ids = active.members
        .filter((member) => member.id !== user.id)
        .map((member) => member.id);
      const changes = await Promise.all(
        ids.map((id) => changedContact(user.id, id)),
      );
      if (!disposed) setChangedPeer(ids.find((_, i) => changes[i]) ?? null);
    };
    const refresh = () => void find().catch(() => {});
    refresh();
    window.addEventListener("signal-key-change", refresh);
    return () => {
      disposed = true;
      window.removeEventListener("signal-key-change", refresh);
    };
  }, [user?.id, activeId, active?.members]);
  const activeGroupId = active?.type === "group" ? active.id : undefined;
  useEffect(() => {
    if (!activeGroupId || !user || connection !== "connected") return;
    const controller = new AbortController();
    const before = useCallStore.getState().activeGroupCalls[activeGroupId];
    api
      .activeCall(activeGroupId, controller.signal)
      .then(({ active_call }) => {
        if (controller.signal.aborted) return;
        const store = useCallStore.getState();
        if (active_call) store.syncGroupCall(active_call);
        else if (store.activeGroupCalls[activeGroupId] === before)
          store.forgetGroup(activeGroupId);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [activeGroupId, user?.id, connection]);
  const logout = async (all = false) => {
    const session = useAuthStore.getState().session;
    useAuthStore.setState({ signingOut: true });
    try {
      await api.logout(all);
      if (useAuthStore.getState().session === session)
        useAuthStore.getState().clear();
    } catch {
      useAuthStore.setState({ signingOut: false });
      if (useAuthStore.getState().session === session)
        state.setToast("Logout failed. Try again.");
    }
  };
  const select = (id: string) => {
    state.setActive(id);
    setSearchText("");
    setInfo(false);
    setSearch(false);
  };
  const openChat = (chat: Conversation) => {
    if (!user) return;
    const opening = chat.last_message?.is_encrypted
      ? { ...chat, last_message: null }
      : chat;
    state.updateConversation(opening);
    select(chat.id);
    setTab("chats");
    if (opening === chat) return;
    void presentConversation(chat, user.id)
      .then((ready) => {
        if (
          useAuthStore.getState().user?.id === user.id &&
          useChatStore.getState().conversations.find((item) => item.id === chat.id) ===
            opening
        )
          state.updateConversation(ready);
      })
      .catch(() => {
        if (useAuthStore.getState().user?.id === user.id)
          state.setToast("Could not load the conversation preview.");
      });
  };
  useKeyboardShortcuts(!!user && !loading, {
    search: () => {
      setTab("chats");
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLInputElement>("[data-sidebar-search]")
          ?.focus(),
      );
    },
    navigate: (offset) => {
      if (!chats.length) return;
      const index = chats.findIndex((chat) => chat.id === activeId);
      const next =
        index < 0 ? 0 : (index + offset + chats.length) % chats.length;
      setTab("chats");
      select(chats[next].id);
    },
    escape: () => {
      if (useChatStore.getState().replyingToMessage) state.setReply(null);
      else if (info) setInfo(false);
      else if (search || searchText) {
        setSearch(false);
        setSearchText("");
      } else if (sidebarQuery) setSidebarQuery("");
      else return false;
      return true;
    },
    newChat: () => setModal("add"),
    newGroup: () => setModal("group"),
    mute: () => {
      if (groupSession?.startedAt) voice.group.toggleMute();
      else if (phase === "connected") voice.toggleMute();
      else return false;
      return true;
    },
    help: () => setShortcuts((show) => !show),
  });
  const startActiveCall = (type: CallType = "voice") => {
    if (!active || !user) return;
    if (active.type === "group") {
      void voice.group.start(
        active.id,
        active.name,
        useCallStore.getState().activeGroupCalls[active.id],
        type,
      );
      return;
    }
    const peer = active.members.find((member) => member.id !== user.id);
    if (peer) voice.startVoiceCall(active.id, peer, type);
  };
  const sendMedia = async (
    file: File,
    type: "image" | "file" | "voice",
    caption: string,
    duration?: number,
    waveform?: number[],
  ) => {
    if (!active || !user) return false;
    const reply = useChatStore.getState().replyingToMessage;
    const id = crypto.randomUUID();
    const localUrl = URL.createObjectURL(file);
    const optimistic: Message = {
      id,
      conversation_id: active.id,
      sender_id: user.id,
      content: caption,
      message_type: type,
      attachments: [
        {
          id: `temp-${id}`,
          url: localUrl,
          original_filename: file.name,
          mime_type: file.type || "application/octet-stream",
          attachment_type: type,
          size_bytes: file.size,
          duration_ms: duration ?? null,
          waveform: waveform ?? null,
        },
      ],
      client_temp_id: id,
      created_at: new Date().toISOString(),
      status: "sending",
      reply_to: reply,
    };
    state.addMessage(optimistic);
    try {
      const encrypted = await encryptAttachment(file, waveform);
      const envelope = await encryptMessage(
        user.id,
        active.id,
        active.members.map((member) => member.id),
        {
          text: caption,
          attachment: encrypted.secret,
        },
      );
      if (useAuthStore.getState().user?.id !== user.id) return false;
      const result = await api.upload(
        active.id,
        encrypted.file,
        type,
        envelope.content,
        id,
        duration,
        undefined,
        reply?.id,
        envelope.encryption_metadata,
      );
      state.addMessage(await presentMessage(result, user.id));
      if (useChatStore.getState().replyingToMessage === reply)
        state.setReply(null);
      return true;
    } catch (e) {
      state.removeMessage(active.id, id);
      state.setToast((e as Error).message);
      return false;
    } finally {
      URL.revokeObjectURL(localUrl);
    }
  };
  const send = async (content: string) => {
    if (!active || !user) return false;
    const reply = useChatStore.getState().replyingToMessage;
    const temp = crypto.randomUUID();
    const optimistic: Message = {
      id: temp,
      conversation_id: active.id,
      sender_id: user.id,
      content,
      message_type: "text",
      client_temp_id: temp,
      attachments: [],
      created_at: new Date().toISOString(),
      status: "sending",
      reply_to: reply,
    };
    let encrypted;
    try {
      encrypted = await encryptMessage(
        user.id,
        active.id,
        active.members.map((member) => member.id),
        { text: content },
      );
    } catch (error) {
      state.setToast((error as Error).message);
      return false;
    }
    if (useAuthStore.getState().user?.id !== user.id) return false;
    if (
      !sendEvent({
        type: "message:send",
        conversation_id: active.id,
        ...encrypted,
        client_temp_id: temp,
        reply_to_message_id: reply?.id,
        attachments: [],
      })
    )
      return false;
    state.addMessage(optimistic);
    state.setReply(null);
    setTimeout(() => {
      const store = useChatStore.getState();
      if (
        store.messages[active.id]?.some(
          (m) => m.id === temp && m.status === "sending",
        )
      ) {
        store.updateReceipt(temp, "unconfirmed");
        store.setToast("Send unconfirmed. Check the chat before resending.");
      }
    }, 15000);
    return true;
  };
  if (loading)
    return (
      <div className="grid h-screen place-items-center bg-[#f6f6f6]">
        <div className="h-12 w-12 animate-pulse rounded-full bg-[#2C6BED]" />
      </div>
    );
  if (account?.requires_pin_setup && !account.has_pin)
    return <CreatePINScreen user={account} />;
  if (!user) return <AuthScreen />;
  return (
    <main className="flex h-screen min-w-[720px] overflow-hidden text-[#1b1b1b]">
      <audio ref={voice.remoteAudioRef} autoPlay playsInline />
      {Array.from(voice.group.remoteStreams, ([id, stream]) => (
        <GroupRemoteAudio
          key={id}
          userId={id}
          stream={stream}
          players={voice.group.players}
          onBlocked={voice.group.audioBlocked}
        />
      ))}
      <NavRail
        user={user}
        onSettings={() => setModal("settings")}
        tab={tab}
        onTab={setTab}
        storiesUnread={storiesUnread}
      />
      <StoriesPanel
        key={user.id}
        user={user}
        visible={tab === "stories"}
        onUnread={setStoriesUnread}
      />
      {tab === "calls" ? (
        <CallsHistoryPanel
          onSelect={(id) => {
            if (chats.some((chat) => chat.id === id)) select(id);
            else state.setToast("This conversation is no longer available.");
          }}
          onCall={(item) => {
            if (item.is_group) {
              const chat = chats.find(
                (itemChat) => itemChat.id === item.conversation_id,
              );
              if (!chat) {
                state.setToast("You are no longer in this group.");
                return;
              }
              select(chat.id);
              void voice.group.start(
                chat.id,
                chat.name,
                useCallStore.getState().activeGroupCalls[chat.id],
                item.call_type,
              );
            } else {
              select(item.conversation_id);
              voice.startVoiceCall(
                item.conversation_id,
                item.peer,
                item.call_type,
              );
            }
          }}
        />
      ) : tab === "chats" ? (
        <ConversationList
          chats={chats}
          activeId={activeId}
          user={user}
          onSelect={select}
          onAdd={() => setModal("add")}
          onGroup={() => setModal("group")}
          query={sidebarQuery}
          setQuery={setSidebarQuery}
        />
      ) : null}
      {tab === "stories" ? (
        <div className="grid flex-1 place-items-center bg-[#f6f6f6] text-sm text-[#626262]">
          Select a story to view it.
        </div>
      ) : (
        <section
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node))
              setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files[0];
            if (file) {
              const input =
                document.querySelector<HTMLInputElement>("#chat-drop-input");
              if (input) {
                const transfer = new DataTransfer();
                transfer.items.add(file);
                input.files = transfer.files;
                input.dispatchEvent(new Event("change", { bubbles: true }));
              }
            }
          }}
          className="relative flex min-w-0 flex-1 flex-col bg-white"
        >
          {dragging && active && (
            <div className="pointer-events-none absolute inset-3 z-40 grid place-items-center rounded-2xl border-2 border-dashed border-blue-600 bg-blue-50/90 text-lg font-semibold text-blue-700">
              Drop to attach
            </div>
          )}
          {connection === "reconnecting" && (
            <div className="bg-[#fff3d6] px-4 py-1 text-center text-xs text-[#775500]">
              Live updates disconnected. Reconnecting…
            </div>
          )}
          {active ? (
            <>
              {changedPeer &&
                active.members.some((member) => member.id === changedPeer) && (
                  <button
                    className="bg-amber-50 px-3 py-2 text-left text-sm text-amber-900"
                    onClick={() => setInfo(true)}
                  >
                    Your safety number with{" "}
                    {
                      active.members.find((member) => member.id === changedPeer)
                        ?.display_name
                    }{" "}
                    has changed. Tap to verify.
                  </button>
                )}
              <ChatHeader
                chat={active}
                user={user}
                typing={(typing[active.id] || []).some((id) => id !== user.id)}
                onInfo={() => setInfo(!info)}
                onVoiceCall={() => startActiveCall("voice")}
                activeGroupCall={activeGroupCall}
                joinedGroupCall={groupSession?.conversationId === active.id}
                onVideoCall={() => startActiveCall("video")}
                onSearch={() => {
                  setSearch(!search);
                  setSearchText("");
                }}
              />
              {search && (
                <div className="border-b px-6 py-2">
                  <input
                    autoFocus
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Search loaded messages"
                    className="w-full rounded-full bg-[#f1f1f1] px-4 py-2 text-sm outline-none"
                  />
                </div>
              )}
              <MessageList
                key={"list-" + active.id}
                chat={active}
                messages={(messages[active.id] || []).filter((message) => {
                  if (!searchText) return true;
                  const call =
                    message.message_type === "call"
                      ? callMetadata(message.content)
                      : null;
                  const text = call?.is_group
                    ? groupCallLabel(call.status, call.call_type)
                    : call
                      ? callLabel(
                          call.status,
                          message.sender_id === user.id
                            ? "outgoing"
                            : "incoming",
                          call.call_type,
                        )
                      : message.content;
                  const query = searchText.toLowerCase();
                  return (
                    text.toLowerCase().includes(query) ||
                    message.attachments?.some((item) =>
                      item.original_filename.toLowerCase().includes(query),
                    )
                  );
                })}
                onCallBack={startActiveCall}
                onReact={(id, emoji) =>
                  sendEvent({
                    type: "message:react",
                    conversation_id: active.id,
                    message_id: id,
                    emoji,
                  })
                }
                onRevealQuote={() => setSearchText("")}
                user={user}
                typing={(typing[active.id] || []).some((id) => id !== user.id)}
              />
              <MessageComposer
                key={active.id}
                onSend={send}
                onMedia={sendMedia}
                onTyping={(active) =>
                  sendEvent({
                    type: active ? "typing:start" : "typing:stop",
                    conversation_id: activeId,
                  })
                }
              />
            </>
          ) : (
            <div className="grid h-full place-items-center text-center text-[#777]">
              <div>
                <MessageCircle
                  size={56}
                  className="mx-auto mb-4 text-[#2C6BED]"
                />
                <h2 className="text-xl font-semibold text-[#333]">
                  Select a conversation
                </h2>
                <p className="mt-1 text-sm">Your messages will appear here.</p>
              </div>
            </div>
          )}
        </section>
      )}
      {tab !== "stories" && info && active && (
        <GroupInfoDrawer
          key={active.id}
          chat={active}
          user={user}
          onClose={() => setInfo(false)}
          onUpdate={state.syncGroup}
        />
      )}
      {modal === "add" && (
        <AddContactModal onClose={() => setModal(null)} onOpen={openChat} />
      )}
      {modal === "group" && (
        <CreateGroupModal onClose={() => setModal(null)} onOpen={openChat} />
      )}
      {modal === "settings" && (
        <SettingsModal
          user={user}
          onClose={() => setModal(null)}
          onUpdate={setUser}
          onLogout={logout}
          onShortcuts={() => setShortcuts(true)}
        />
      )}
      {phase === "incoming_ringing" && caller && (
        <IncomingCallModal
          caller={caller}
          callType={callType}
          joining={joining}
          onAccept={voice.accept}
          onDecline={() => voice.hangup()}
        />
      )}
      {(phase === "outgoing_ringing" ||
        phase === "connecting" ||
        phase === "connected") && (
        <ActiveCallOverlay
          self={user}
          onMute={voice.toggleMute}
          onCamera={voice.toggleVideo}
          onHangup={() => voice.hangup()}
          onPlayAudio={() => void voice.playRemote()}
        />
      )}
      {groupPrompt &&
        !groupSession &&
        phase !== "incoming_ringing" &&
        phase !== "outgoing_ringing" &&
        phase !== "connecting" &&
        phase !== "connected" && (
          <IncomingGroupCallPrompt
            room={groupPrompt}
            onJoin={() =>
              void voice.group.start(
                groupPrompt.conversation_id,
                groupPrompt.conversation_name,
                groupPrompt,
              )
            }
            onDismiss={() => voice.group.dismiss(groupPrompt)}
          />
        )}
      {groupSession && (
        <GroupCallOverlay
          self={user}
          onMute={voice.group.toggleMute}
          onCamera={voice.group.toggleVideo}
          remoteVideos={voice.group.remoteVideos}
          onLeave={() => voice.group.leave()}
          onEnableAudio={() => void voice.group.enableAudio()}
        />
      )}
      {shortcuts && (
        <KeyboardShortcutsModal onClose={() => setShortcuts(false)} />
      )}
      <ToastContainer />
    </main>
  );
}
