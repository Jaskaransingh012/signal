"use client";

import { useEffect, useState } from "react";
import {
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  UsersRound,
  Video,
} from "lucide-react";
import { api } from "@/lib/api";
import { callDuration, callLabel, groupCallLabel } from "@/lib/calls";
import { useCallStore } from "@/store/useCallStore";
import { useChatStore } from "@/store/useChatStore";
import { Avatar } from "@/components/Avatar";
import type { CallHistoryItem } from "@/types/calls";

export function CallsHistoryPanel({
  onCall,
  onSelect,
}: {
  onCall: (item: CallHistoryItem) => void;
  onSelect: (id: string) => void;
}) {
  const revision = useCallStore((state) => state.historyRevision);
  const connection = useChatStore((state) => state.connection);
  const [items, setItems] = useState<CallHistoryItem[] | null>(null);
  const [filter, setFilter] = useState<"All" | "Missed">("All");
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    api
      .calls()
      .then((history) => {
        if (current) {
          setItems(history);
          setError(false);
        }
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [revision, connection, retry]);

  const visible =
    filter === "Missed"
      ? items?.filter(
          (item) => item.status === "missed" && item.direction === "incoming",
        )
      : items;
  return (
    <aside className="flex w-[320px] shrink-0 flex-col border-r border-[#e2e2e2] bg-[#f6f6f6]">
      <h1 className="px-5 pb-4 pt-7 text-[22px] font-bold tracking-tight">
        Calls
      </h1>
      <div className="flex gap-2 px-4 pb-4">
        {(["All", "Missed"] as const).map((option) => (
          <button
            type="button"
            key={option}
            aria-pressed={option === filter}
            onClick={() => setFilter(option)}
            className={`rounded-full px-4 py-1 text-sm font-medium ${option === filter ? "bg-[#dfe8ff] text-[#2C6BED]" : "text-[#555] hover:bg-[#e9e9e9]"}`}
          >
            {option}
          </button>
        ))}
      </div>
      {error && (
        <p className="px-5 py-2 text-sm text-red-700">
          Could not load calls.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => setRetry((count) => count + 1)}
          >
            Retry
          </button>
        </p>
      )}
      {!error && !items && (
        <p role="status" className="px-5 py-4 text-sm text-[#666]">
          Loading calls…
        </p>
      )}
      {visible?.length === 0 && (
        <p className="px-5 py-5 text-sm text-[#666]">
          {filter === "Missed" ? "No missed calls" : "No calls yet"}
        </p>
      )}
      <ul className="flex-1 overflow-y-auto">
        {visible?.map((item) => {
          const completed = item.status === "completed";
          const name = item.is_group
            ? item.conversation_name
            : item.peer.display_name;
          const Icon =
            item.call_type === "video"
              ? Video
              : completed
                ? item.direction === "outgoing"
                  ? PhoneOutgoing
                  : PhoneIncoming
                : PhoneMissed;
          const ActionIcon = item.call_type === "video" ? Video : Phone;
          return (
            <li
              key={item.id}
              className="flex items-center gap-1 px-3 hover:bg-[#ededed]"
            >
              <button
                type="button"
                onClick={() => onSelect(item.conversation_id)}
                className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-3 pl-1 text-left"
              >
                {item.is_group ? (
                  <span className="grid h-[42px] w-[42px] shrink-0 place-items-center rounded-full bg-[#dfe8ff] text-[#2C6BED]">
                    <UsersRound size={20} />
                  </span>
                ) : (
                  <Avatar user={item.peer} size={42} />
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{name}</p>
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-[#555]">
                    <Icon
                      size={13}
                      className={completed ? "text-[#2C6BED]" : "text-red-700"}
                    />
                    {item.is_group
                      ? `${groupCallLabel(item.status, item.call_type)} · ${item.participant_count} ${item.participant_count === 1 ? "participant" : "participants"}`
                      : callLabel(item.status, item.direction, item.call_type)}
                    {completed && ` · ${callDuration(item.duration_seconds)}`}
                  </p>
                  <time
                    dateTime={item.started_at}
                    className="text-[11px] text-[#666]"
                  >
                    {new Date(item.started_at).toLocaleString([], {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                </div>
              </button>
              <button
                type="button"
                title={`Call ${name}`}
                onClick={() => onCall(item)}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#2C6BED] hover:bg-[#dfe8ff]"
              >
                <ActionIcon size={17} />
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
