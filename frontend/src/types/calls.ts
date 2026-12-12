import type { User } from "@/types";

export type CallStatus =
  "completed" | "missed" | "declined" | "canceled" | "busy";
export type CallDirection = "incoming" | "outgoing";
export type CallType = "voice" | "video";

type CallHistoryBase = {
  id: string;
  conversation_id: string;
  direction: CallDirection;
  call_type: CallType;
  status: CallStatus;
  started_at: string;
  duration_seconds: number;
};

export type CallHistoryItem = CallHistoryBase &
  (
    | {
        is_group: true;
        conversation_name: string;
        participant_count: number;
        participants: GroupIdentity[];
        peer: null;
      }
    | { is_group?: false; peer: User }
  );

export type CallMessage = {
  call_id: string;
  caller_id: string;
  call_type?: CallType;
  is_group?: boolean;
  participant_count?: number;
  status: CallStatus;
  duration_seconds: number;
};

type CallSignalBase = {
  call_id: string;
  conversation_id: string;
  call_type?: CallType;
};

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
  | (CallSignalBase & {
      type: "call:accepted" | "call:dismiss";
      is_video_off?: boolean;
    })
  | (CallSignalBase & {
      type: "call:ended";
      reason: CallStatus | "disconnected";
      status: CallStatus;
    })
  | (CallSignalBase & { type: "call:offer" | "call:answer"; sdp: string })
  | (CallSignalBase & { type: "call:ice"; candidate: RTCIceCandidateInit })
  | (CallSignalBase & { type: "call:mute_state"; is_muted: boolean })
  | (CallSignalBase & {
      type: "call:media_state";
      is_muted?: boolean;
      is_video_off?: boolean;
    })
  | {
      type: "call:error";
      action: string;
      message: string;
      request_id: string | null;
      call_id: string | null;
    };

export type GroupIdentity = {
  user_id: string;
  display_name: string;
  avatar_initials: string;
  avatar_color: string;
};

export type GroupParticipant = GroupIdentity & {
  participant_id: string;
  joined_at: string;
  is_muted: boolean;
  is_video_off: boolean;
};

export type ActiveGroupCallSummary = {
  call_id: string;
  conversation_id: string;
  conversation_name: string;
  started_by: string;
  starter_name: string;
  started_at: string;
  participant_count: number;
  revision: number;
  call_type: CallType;
  participants?: GroupParticipant[];
};

export type ActiveGroupCall = ActiveGroupCallSummary & {
  participants: GroupParticipant[];
};

export type GroupRelay = CallSignalBase & {
  from_user_id: string;
  from_participant: GroupParticipant;
  target_participant_id: string;
  room_revision: number;
} & (
    | { type: "group_call:offer" | "group_call:answer"; sdp: string }
    | { type: "group_call:ice"; candidate: RTCIceCandidateInit }
  );

export type GroupCallSignal =
  | (ActiveGroupCall & {
      type: "group_call:state";
      request_id: string | null;
      offer_to: string[];
    })
  | (ActiveGroupCall & {
      type:
        | "group_call:started"
        | "group_call:participant_joined"
        | "group_call:participant_left"
        | "group_call:update"
        | "group_call:mute_state";
    })
  | (ActiveGroupCall & {
      type: "group_call:ended";
      reason: string;
      status: CallStatus;
    })
  | (CallSignalBase & { type: "group_call:dismiss" })
  | {
      type: "group_call:error";
      request_id?: string;
      call_id?: string;
      conversation_id?: string;
      code: string;
      message: string;
    }
  | GroupRelay;

export type GroupParticipantView = GroupParticipant & {
  connection_state: RTCPeerConnectionState;
  is_speaking: boolean;
};
