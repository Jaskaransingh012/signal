import { Clock3, CheckCircle2, Loader2, Timer } from "lucide-react";
import { ImageAttachmentBubble } from "./ImageAttachmentBubble";
import { FileAttachmentBubble } from "./FileAttachmentBubble";
import { VoiceNoteBubble } from "./VoiceNoteBubble";
import type { Message, User } from "@/types";
import { pastDeadline, quotePreview } from "@/lib/messagePolish";

export function MessageBubble({
  message,
  own,
  group,
  sender,
  compact,
  now,
  onJump,
}: {
  message: Message;
  own: boolean;
  group: boolean;
  sender?: User;
  compact: boolean;
  now: number;
  onJump: (id: string) => void;
}) {
  const sendingMedia =
    message.status === "sending" && message.message_type !== "text";
  const quote = message.reply_to;
  const quoteId =
    quote && !quote.is_unavailable && !pastDeadline(quote.expires_at, now)
      ? quote.id
      : null;
  const seconds = message.expires_at
    ? Math.max(0, Math.ceil((Date.parse(message.expires_at) - now) / 1000))
    : null;

  const checks =
    message.status === "unconfirmed" ? (
      <span>Unconfirmed</span>
    ) : message.status === "sending" ? (
      <Clock3 size={13} />
    ) : message.status === "sent" ? (
      <CheckCircle2 size={13} />
    ) : (
      <span className="flex -space-x-1">
        <CheckCircle2
          size={13}
          fill={message.status === "read" ? "currentColor" : "none"}
          stroke={message.status === "read" ? "#2C6BED" : "currentColor"}
        />
        <CheckCircle2
          size={13}
          fill={message.status === "read" ? "currentColor" : "none"}
          stroke={message.status === "read" ? "#2C6BED" : "currentColor"}
        />
      </span>
    );

  const metaContent = (
    <>
      {sendingMedia && <Loader2 size={11} className="animate-spin" />}
      {seconds !== null && (
        <span
          title={`Disappears in ${Math.floor(seconds / 60)}m ${seconds % 60}s`}
          aria-label="Disappearing message"
        >
          <Timer size={12} />
        </span>
      )}
      <time>
        {new Date(message.created_at).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        })}
      </time>
      {own && checks}
    </>
  );

  const singleCaptionlessImage =
    !message.content &&
    !quote &&
    message.attachments?.length === 1 &&
    message.attachments[0].attachment_type === "image";

  return (
    <div
      className={`flex ${own ? "justify-end" : "justify-start"} ${compact ? "mt-1" : "mt-3"}`}
    >
      <div
        className={`max-w-full break-words rounded-[18px] text-[14px] leading-[1.45] ${
          singleCaptionlessImage ? "p-1" : "px-3 py-2"
        } ${own ? "bg-[#2C6BED] text-white" : "bg-[#e9e9e9] text-[#1b1b1b]"} ${compact ? (own ? "rounded-tr-md" : "rounded-tl-md") : ""}`}
      >
        {group && !own && !compact && (
          <div
            className={`mb-1 text-xs font-semibold ${singleCaptionlessImage ? "px-2 pt-1" : ""}`}
            style={{ color: sender?.avatar_color }}
          >
            {sender?.display_name}
          </div>
        )}
        {quote && (
          <button
            type="button"
            disabled={!quoteId}
            aria-label={
              quoteId
                ? "Jump to original message"
                : "Original message disappeared"
            }
            aria-description={
              quoteId
                ? `${quote.sender_name}: ${quotePreview(quote)}`
                : undefined
            }
            onClick={() => quoteId && onJump(quoteId)}
            className={`mb-2 block w-full max-w-full rounded-lg border-l-[3px] px-2.5 py-1.5 text-left text-xs ${own ? "border-white/80 bg-white/15" : "border-[#2C6BED] bg-black/5"} ${quoteId ? "hover:brightness-90" : "italic opacity-80"}`}
          >
            {quoteId && (
              <span className="block truncate font-semibold">
                {quote.sender_name}
              </span>
            )}
            <span className="block truncate">{quotePreview(quote)}</span>
          </button>
        )}
        {singleCaptionlessImage ? (
          <ImageAttachmentBubble
            item={message.attachments[0]}
            own={own}
            overlay={metaContent}
          />
        ) : (
          <>
            {message.attachments?.map((item) =>
              item.attachment_type === "image" ? (
                <ImageAttachmentBubble
                  key={item.id}
                  item={item}
                  own={own}
                  captioned={!!message.content}
                />
              ) : item.attachment_type === "voice" ? (
                <VoiceNoteBubble key={item.id} item={item} own={own} />
              ) : (
                <FileAttachmentBubble key={item.id} item={item} own={own} />
              ),
            )}
            {message.story_reply_preview && (
              <div className="mb-1 max-w-xs rounded-md border-l-2 border-[#2C6BED] bg-black/5 px-2 py-1 text-xs">
                <div className="font-semibold">
                  Reply to {message.story_reply_preview.author_name}’s story
                </div>
                <div className="truncate opacity-75">
                  {message.story_reply_preview.snippet ||
                    (message.story_reply_preview.story_type === "text"
                      ? "Text story"
                      : message.story_reply_preview.story_type === "image"
                        ? "Photo story"
                        : "Video story")}
                </div>
              </div>
            )}
            {message.content && (
              <div className="whitespace-pre-wrap break-words">
                {message.content}
              </div>
            )}
            <div
              className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${own ? "text-white/80" : "text-[#777]"}`}
            >
              {metaContent}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
