import { create } from "zustand";
import type { User } from "@/types";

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
};

export const useCallStore = create<CallView & { historyRevision: number }>(
  () => ({
    ...initialCallView,
    historyRevision: 0,
  }),
);
