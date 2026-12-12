import type { User } from "@/types";

export type CallStatus =
  "completed" | "missed" | "declined" | "canceled" | "busy";
export type CallDirection = "incoming" | "outgoing";

export type CallHistoryItem = {
  id: string;
  conversation_id: string;
  peer: User;
  direction: CallDirection;
  call_type: "voice";
  status: CallStatus;
  started_at: string;
  duration_seconds: number;
};

export type CallMessage = {
  call_id: string;
  caller_id: string;
  status: CallStatus;
  duration_seconds: number;
};

type CallSignalBase = { call_id: string; conversation_id: string };

export type CallSignal =
  | (CallSignalBase & { type: "call:incoming"; caller: User })
  | (CallSignalBase & {
      type: "call:ringing";
      callee: User;
      request_id: string | null;
    })
  | (CallSignalBase & {
      type: "call:busy" | "call:unavailable";
      request_id: string | null;
    })
  | (CallSignalBase & { type: "call:accepted" | "call:dismiss" })
  | (CallSignalBase & {
      type: "call:ended";
      reason: CallStatus | "disconnected";
      status: CallStatus;
    })
  | (CallSignalBase & { type: "call:offer" | "call:answer"; sdp: string })
  | (CallSignalBase & { type: "call:ice"; candidate: RTCIceCandidateInit })
  | (CallSignalBase & { type: "call:mute_state"; is_muted: boolean })
  | {
      type: "call:error";
      action: string;
      message: string;
      request_id: string | null;
      call_id: string | null;
    };
