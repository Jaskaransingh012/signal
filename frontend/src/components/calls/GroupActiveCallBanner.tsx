import { UsersRound, Video } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import type { ActiveGroupCallSummary } from "@/types/calls";

export function GroupActiveCallBanner({
  room,
  joined,
  onJoin,
}: {
  room: ActiveGroupCallSummary;
  joined: boolean;
  onJoin: () => void;
}) {
  if (!room.participant_count) return null;
  const video = room.call_type === "video";
  return (
    <div className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center gap-3 border-b border-[#dfe8ff] bg-[#f1f6ff] px-4 py-2 text-sm text-[#263b60] sm:px-6">
      {video ? (
        <Video size={18} className="animate-pulse text-[#2C6BED]" />
      ) : (
        <UsersRound size={18} className="text-[#2C6BED]" />
      )}
      <span className="flex-1">
        {video ? "Group video call in progress" : "Group call in progress"} ·{" "}
        {room.participant_count}{" "}
        {room.participant_count === 1 ? "participant" : "participants"}
      </span>
      <div className="hidden -space-x-1.5 sm:flex" aria-hidden="true">
        {room.participants?.slice(0, 6).map((person) => (
          <div
            key={person.participant_id}
            className="rounded-full ring-2 ring-[#f1f6ff]"
          >
            <Avatar user={{ ...person, is_online: false }} size={25} />
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={onJoin}
        className="rounded-full bg-[#2C6BED] px-4 py-1.5 font-semibold text-white hover:bg-[#1E5AD6]"
      >
        {joined ? "Return to Call" : "Join"}
      </button>
    </div>
  );
}
