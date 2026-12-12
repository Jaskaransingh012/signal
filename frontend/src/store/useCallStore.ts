import { create } from "zustand";
import type { User } from "@/types";
import type {
  ActiveGroupCallSummary,
  CallType,
  GroupParticipantView,
} from "@/types/calls";

export type CallPhase =
  | "idle"
  | "outgoing_ringing"
  | "incoming_ringing"
  | "connecting"
  | "connected"
  | "ended";

type CallView = {
  phase: CallPhase;
  peer: User | null;
  minimized: boolean;
  joining: boolean;
  muted: boolean;
  peerMuted: boolean;
  localSpeaking: boolean;
  peerSpeaking: boolean;
  audioBlocked: boolean;
  connectedAt: number | null;
  callType: CallType;
  isVideoOff: boolean;
  peerVideoOff: boolean;
  localVideo: MediaStream | null;
  remoteVideo: MediaStream | null;
};

export const initialCallView: CallView = {
  phase: "idle",
  peer: null,
  minimized: false,
  joining: false,
  muted: false,
  peerMuted: false,
  localSpeaking: false,
  peerSpeaking: false,
  audioBlocked: false,
  connectedAt: null,
  callType: "voice",
  isVideoOff: true,
  peerVideoOff: true,
  localVideo: null,
  remoteVideo: null,
};

type GroupView = {
  conversationId: string;
  name: string;
  startedAt: string | null;
  minimized: boolean;
  muted: boolean;
  audioBlocked: boolean;
  callType: CallType;
  isVideoOff: boolean;
  localVideo: MediaStream | null;
};

type CallStore = CallView & {
  historyRevision: number;
  groupSession: GroupView | null;
  groupParticipants: Record<string, GroupParticipantView>;
  groupPrompt: ActiveGroupCallSummary | null;
  activeGroupCalls: Record<string, ActiveGroupCallSummary>;
  endedGroupCalls: Record<string, ActiveGroupCallSummary>;
  syncGroupCall: (room: ActiveGroupCallSummary) => boolean;
  endGroupCall: (room: ActiveGroupCallSummary) => void;
  forgetGroup: (id: string) => void;
};

const isOlder = (a: ActiveGroupCallSummary, b: ActiveGroupCallSummary) =>
  a.call_id === b.call_id
    ? a.revision < b.revision
    : a.started_at < b.started_at;

export const useCallStore = create<CallStore>((set, get) => ({
  ...initialCallView,
  historyRevision: 0,
  groupSession: null,
  groupParticipants: {},
  groupPrompt: null,
  activeGroupCalls: {},
  endedGroupCalls: {},
  syncGroupCall: (room) => {
    const { activeGroupCalls, endedGroupCalls } = get();
    const previous = activeGroupCalls[room.conversation_id];
    const ended = endedGroupCalls[room.conversation_id];
    if (
      (previous && isOlder(room, previous)) ||
      (ended && (room.call_id === ended.call_id || isOlder(room, ended)))
    )
      return false;
    set({
      activeGroupCalls: { ...activeGroupCalls, [room.conversation_id]: room },
    });
    return true;
  },
  endGroupCall: (room) =>
    set((s) => {
      const id = room.conversation_id;
      const previous = s.activeGroupCalls[id];
      const ended = s.endedGroupCalls[id];
      if (ended && isOlder(room, ended)) return s;
      const activeGroupCalls = { ...s.activeGroupCalls };
      if (previous?.call_id === room.call_id) delete activeGroupCalls[id];
      return {
        activeGroupCalls,
        endedGroupCalls: { ...s.endedGroupCalls, [id]: room },
        groupPrompt:
          s.groupPrompt?.call_id === room.call_id ? null : s.groupPrompt,
      };
    }),
  forgetGroup: (id) =>
    set((s) => {
      if (!s.activeGroupCalls[id] && s.groupPrompt?.conversation_id !== id)
        return s;
      const activeGroupCalls = { ...s.activeGroupCalls };
      delete activeGroupCalls[id];
      return {
        activeGroupCalls,
        groupPrompt:
          s.groupPrompt?.conversation_id === id ? null : s.groupPrompt,
      };
    }),
}));
