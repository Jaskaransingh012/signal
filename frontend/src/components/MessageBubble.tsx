import { Clock3, CheckCircle2, Loader2 } from "lucide-react";
import { ImageAttachmentBubble } from "./ImageAttachmentBubble";
import { FileAttachmentBubble } from "./FileAttachmentBubble";
import { VoiceNoteBubble } from "./VoiceNoteBubble";
import type { Message, User } from "@/types";

export function MessageBubble({
  message,
  own,
  group,
  sender,
  compact,
}: {
  message: Message;
  own: boolean;
  group: boolean;
  sender?: User;
  compact: boolean;
}) {
  const sendingMedia =
    message.status === "sending" && message.message_type !== "text";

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
    message.attachments?.length === 1 &&
    message.attachments[0].attachment_type === "image";

  return (
    <div
      className={`flex ${own ? "justify-end" : "justify-start"} ${compact ? "mt-1" : "mt-3"}`}
    >
      <div
        className={`max-w-[65%] break-words rounded-[18px] text-[14px] leading-[1.45] ${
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
