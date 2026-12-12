import type { Message, MessageQuote } from "@/types";

export const timerOptions = [
  [0, "Off", ""],
  [30, "30 seconds", "30s"],
  [300, "5 minutes", "5m"],
  [3600, "1 hour", "1h"],
  [86400, "1 day", "1d"],
  [604800, "1 week", "7d"],
] as const;

export const timerBadge = (seconds?: number | null) =>
  timerOptions.find(([value]) => value === seconds)?.[2];

export const pastDeadline = (expiresAt?: string | null, now = Date.now()) =>
  !!expiresAt && Date.parse(expiresAt) <= now;

export function quotePreview(quote: MessageQuote) {
  if (quote.is_unavailable || pastDeadline(quote.expires_at))
    return "Original message disappeared";
  if (quote.message_type === "image") return "📷 Photo";
  if (quote.message_type === "voice") return "🎤 Voice message";
  if (quote.message_type === "file")
    return `📄 ${quote.attachment_name ?? "File"}`;
  if (quote.message_type === "call") return "Call";
  return quote.content;
}

export function quoteFor(message: Message, sender: string): MessageQuote {
  return {
    id: message.id,
    sender_id: message.sender_id,
    sender_name: sender,
    content: message.content.slice(0, 240),
    message_type: message.message_type,
    attachment_name: message.attachments[0]?.original_filename ?? null,
    expires_at: message.expires_at,
    is_unavailable: false,
  };
}

export const unavailableQuote: MessageQuote = {
  id: null,
  sender_id: null,
  sender_name: null,
  content: "",
  message_type: null,
  attachment_name: null,
  is_unavailable: true,
};
