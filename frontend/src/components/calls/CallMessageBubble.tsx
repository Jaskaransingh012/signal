import {
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Video,
  Timer,
} from "lucide-react";
import {
  callDuration,
  callLabel,
  callMetadata,
  groupCallLabel,
} from "@/lib/calls";
import type { Message } from "@/types";
import type { CallType } from "@/types/calls";

export function CallMessageBubble({
  message,
  own,
  onCall,
}: {
  message: Message;
  own: boolean;
  onCall: (type: CallType) => void;
}) {
  const call = callMetadata(message.content);
  const completed = call?.status === "completed";
  const type = call?.call_type ?? "voice";
  const Icon =
    type === "video"
      ? Video
      : completed
        ? own
          ? PhoneOutgoing
          : PhoneIncoming
        : PhoneMissed;
  const ActionIcon = type === "video" ? Video : Phone;
  return (
    <div className={`mt-3 flex ${own ? "justify-end" : "justify-start"}`}>
      <div className="flex max-w-full items-center gap-3 rounded-2xl border border-[#ddd] bg-[#f5f5f6] px-3 py-2.5 text-sm">
        <Icon
          size={19}
          className={completed ? "text-[#2C6BED]" : "text-red-700"}
        />
        <div>
          <p className="font-semibold">
            {call
              ? call.is_group
                ? groupCallLabel(call.status, type)
                : callLabel(call.status, own ? "outgoing" : "incoming", type)
              : "Voice call"}
          </p>
          <div className="text-xs text-[#666]">
            {call?.is_group &&
              `${call.participant_count ?? 0} ${call.participant_count === 1 ? "participant" : "participants"} · `}
            {completed && `${callDuration(call.duration_seconds)} · `}
            {message.expires_at && (
              <span
                title={`Disappears at ${new Date(message.expires_at).toLocaleTimeString()}`}
                className="mr-1 inline-flex align-middle"
              >
                <Timer size={12} />
              </span>
            )}
            <time dateTime={message.created_at}>
              {new Date(message.created_at).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
            </time>
          </div>
        </div>
        <button
          type="button"
          title={call?.is_group ? "Start or join group call" : "Call back"}
          onClick={() => onCall(type)}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#e2eaff] text-[#2359bd] hover:bg-[#d3e2ff]"
        >
          <ActionIcon size={16} />
        </button>
      </div>
    </div>
  );
}
