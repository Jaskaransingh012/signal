import type { ActiveGroupCallSummary } from "./calls";

export type User = {
  pin_enabled?: boolean;
  id: string;
  username: string;
  display_name: string;
  avatar_color: string;
  avatar_initials: string;
  bio: string;
  is_online: boolean;
  last_seen: string | null;
  role?: GroupRole;
  phone_number?: string | null;
  nickname?: string | null;
  is_contact?: boolean;
};
export type Message = {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  message_type: "text" | "system" | "image" | "file" | "voice" | "call";
  attachments: Attachment[];
  client_temp_id: string | null;
  created_at: string;
  status: "unconfirmed" | "sending" | "sent" | "delivered" | "read";
};
export type Conversation = {
  id: string;
  type: "direct" | "group";
  name: string;
  avatar_color: string;
  updated_at: string;
  members: User[];
  last_message: Message | null;
  unread_count: number;
  active_call?: ActiveGroupCallSummary | null;
};
export type SocketEvent = { type: string; [key: string]: unknown };
export type Attachment = {
  id: string;
  url: string;
  original_filename: string;
  mime_type: string;
  attachment_type: "image" | "file" | "voice";
  size_bytes: number;
  duration_ms: number | null;
  waveform: number[] | null;
};

export type GroupRole = "admin" | "member";
export type GroupMemberInput = {
  user_id?: string;
  identifier?: string;
  user_ids?: string[];
  identifiers?: string[];
  save_to_contacts?: boolean;
};
export type GroupMemberResult = Conversation & {
  added_members: User[];
  skipped_already_in_group: User[];
  not_found_identifiers: string[];
};
