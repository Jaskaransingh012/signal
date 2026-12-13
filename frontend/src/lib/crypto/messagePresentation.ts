import type { Conversation, Message } from "@/types";
import { decryptMessage, safeAttachmentMime, type Envelope } from "./e2ee";

const unlocked = new Map<string, Awaited<ReturnType<typeof decryptMessage>>>();
const FALLBACK = "🔒 Encrypted for an earlier session";

export function clearDecryptedMessages() {
  unlocked.clear();
}

export function forgetDecryptedMessages(ids: string[]) {
  for (const key of unlocked.keys()) {
    if (ids.some((id) => key.startsWith(id + ":"))) unlocked.delete(key);
  }
}

async function open(
  id: string,
  user: string,
  chat: string,
  sender: string,
  content: string,
  envelope?: Envelope | null,
  expiresAt?: string | null,
) {
  if (!envelope || (expiresAt && Date.parse(expiresAt) <= Date.now()))
    return null;
  const key = id + ":" + user + ":" + envelope.sender_signature;
  const hit = unlocked.get(key);
  if (hit) return hit;
  try {
    const value = await decryptMessage(user, chat, sender, content, envelope);
    // Disappearing plaintext never extends the lifetime of the message in this cache.
    if (!expiresAt) {
      if (unlocked.size >= 300) unlocked.delete(unlocked.keys().next().value!);
      unlocked.set(key, value);
    }
    return value;
  } catch {
    return null;
  }
}

export async function presentMessage(
  message: Message,
  user: string,
): Promise<Message> {
  let result = message;
  if (message.is_encrypted) {
    const opened = await open(
      message.id,
      user,
      message.conversation_id,
      message.sender_id,
      message.content,
      message.encryption_metadata,
      message.expires_at,
    );
    const attachment = opened?.attachment;
    result = {
      ...message,
      content: opened?.text ?? FALLBACK,
      attachments: attachment
        ? message.attachments.map((item) => ({
            ...item,
            original_filename: attachment.name,
            mime_type: safeAttachmentMime(attachment.mime),
            waveform: attachment.waveform ?? null,
            decryption: attachment,
          }))
        : [],
      story_reply_preview: message.story_reply_preview
        ? {
            ...message.story_reply_preview,
            snippet: opened?.storySnippet,
          }
        : null,
    };
  }
  const quote = result.reply_to;
  if (quote?.is_encrypted && quote.id && quote.sender_id) {
    const opened = await open(
      quote.id,
      user,
      result.conversation_id,
      quote.sender_id,
      quote.content,
      quote.encryption_metadata,
      quote.expires_at,
    );
    result = {
      ...result,
      reply_to: {
        ...quote,
        content: opened?.text?.slice(0, 240) ?? FALLBACK,
        attachment_name: opened?.attachment?.name ?? null,
      },
    };
  }
  return result;
}

export async function presentConversation(
  chat: Conversation,
  user: string,
): Promise<Conversation> {
  return chat.last_message
    ? { ...chat, last_message: await presentMessage(chat.last_message, user) }
    : chat;
}
