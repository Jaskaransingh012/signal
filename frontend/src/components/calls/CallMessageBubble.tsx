import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import {
  callDuration,
  callLabel,
  callMetadata,
  groupCallLabel,
} from "@/lib/calls";
import type { Message } from "@/types";

export function CallMessageBubble({
  message,
  own,
  onCall,
}: {
  message: Message;
  own: boolean;
  onCall: () => void;
}) {
  const call = callMetadata(message.content);
  const completed = call?.status === "completed";
  const Icon = completed ? (own ? PhoneOutgoing : PhoneIncoming) : PhoneMissed;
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
                ? groupCallLabel(call.status)
                : callLabel(call.status, own ? "outgoing" : "incoming")
              : "Voice call"}
          </p>
          <div className="text-xs text-[#666]">
            {call?.is_group &&
              `${call.participant_count ?? 0} ${call.participant_count === 1 ? "participant" : "participants"} · `}
            {completed && `${callDuration(call.duration_seconds)} · `}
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
          title="Call back"
          onClick={onCall}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#e2eaff] text-[#2359bd] hover:bg-[#d3e2ff]"
        >
          <Phone size={16} />
        </button>
      </div>
    </div>
  );
}
