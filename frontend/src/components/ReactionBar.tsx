"use client";

import { CornerUpLeft, Plus, SmilePlus, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "./Avatar";
import type { MessageReaction } from "@/types";

const quick = ["❤️", "👍", "👎", "😂", "😮", "😢"];
const more = [
  "😊",
  "😍",
  "🙌",
  "🔥",
  "🎉",
  "💯",
  "👏",
  "😅",
  "🤔",
  "🙏",
  "🥳",
  "🤩",
  "💙",
  "✨",
  "👀",
  "😎",
  "🤝",
  "💪",
  "🙃",
  "😬",
  "😴",
  "😭",
  "🤯",
  "✅",
];
const iconStyle =
  "grid h-8 w-8 place-items-center rounded-full hover:bg-[#edf3ff] focus-visible:bg-[#edf3ff]";

export function ReactionBar({
  reactions,
  userId,
  own,
  onReact,
  onReply,
}: {
  reactions: MessageReaction[];
  userId: string;
  own: boolean;
  onReact: (emoji: string) => void;
  onReply: () => void;
}) {
  const [panel, setPanel] = useState<"quick" | "more" | "who" | null>(null);
  const [tab, setTab] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!panel) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setPanel(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [panel]);
  const groups = new Map<string, MessageReaction[]>();
  for (const reaction of reactions)
    groups.set(reaction.emoji, [
      ...(groups.get(reaction.emoji) ?? []),
      reaction,
    ]);
  const edge = own ? "right-0" : "left-0";
  const apply = (emoji: string) => {
    onReact(emoji);
    setPanel(null);
  };
  const activeTab = tab && groups.has(tab) ? tab : null;
  return (
    <div
      ref={root}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !panel || event.defaultPrevented) return;
        event.preventDefault();
        setPanel(null);
        trigger.current?.focus();
      }}
    >
      <div
        className={`absolute top-0 z-10 flex rounded-full border border-[#dce3ef] bg-white p-0.5 text-[#41516a] shadow-sm ${own ? "right-full mr-1" : "left-full ml-1"} ${panel ? "" : "opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100"}`}
      >
        <button
          ref={trigger}
          type="button"
          aria-label="React to message"
          aria-expanded={panel === "quick" || panel === "more"}
          onClick={() =>
            setPanel(panel === "quick" || panel === "more" ? null : "quick")
          }
          className={iconStyle}
        >
          <SmilePlus size={17} />
        </button>
        <button
          type="button"
          aria-label="Reply to message"
          onClick={() => {
            setPanel(null);
            onReply();
          }}
          className={iconStyle}
        >
          <CornerUpLeft size={17} />
        </button>
      </div>
      {groups.size > 0 && (
        <div
          className={`flex flex-wrap gap-1 pt-1 ${own ? "justify-end" : ""}`}
        >
          {[...groups].map(([emoji, people]) => {
            const selected = people.some((person) => person.user_id === userId);
            return (
              <button
                key={emoji}
                type="button"
                aria-label={`${emoji} ${people.length} reactions`}
                aria-pressed={selected}
                className={`rounded-full border px-2 py-0.5 text-xs ${selected ? "border-[#2C6BED] bg-[#E8F0FE] text-[#1E5AD6]" : "border-[#dce3ef] bg-white text-[#41516a]"}`}
                onClick={() => onReact(emoji)}
              >
                {emoji} {people.length}
              </button>
            );
          })}
          <button
            type="button"
            title="Who reacted"
            aria-expanded={panel === "who"}
            onClick={() => {
              setTab(null);
              setPanel(panel === "who" ? null : "who");
            }}
            className="rounded-full border border-[#dce3ef] bg-white px-2 text-[#41516a] hover:bg-[#edf3ff]"
          >
            <Users size={13} />
          </button>
        </div>
      )}
      {(panel === "quick" || panel === "more") && (
        <div
          role="group"
          aria-label="Choose a reaction"
          className={`absolute ${edge} top-9 z-20 w-max rounded-2xl border border-[#dce3ef] bg-white p-1.5 text-base shadow-xl`}
        >
          <div className="flex">
            {quick.map((emoji) => (
              <button
                key={emoji}
                type="button"
                aria-label={`React ${emoji}`}
                className={iconStyle}
                onClick={() => apply(emoji)}
              >
                {emoji}
              </button>
            ))}
            <button
              type="button"
              aria-label="More emoji"
              aria-expanded={panel === "more"}
              className={iconStyle}
              onClick={() => setPanel(panel === "more" ? "quick" : "more")}
            >
              <Plus size={17} />
            </button>
          </div>
          {panel === "more" && (
            <div className="grid grid-cols-6 border-t border-[#e9eef6] pt-1">
              {more.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`React ${emoji}`}
                  className={iconStyle}
                  onClick={() => apply(emoji)}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {panel === "who" && (
        <div
          role="region"
          aria-label="Reactions"
          className={`absolute ${edge} top-full z-20 mt-1 w-56 rounded-2xl border border-[#dce3ef] bg-white p-2 text-[#263b60] shadow-xl`}
        >
          <div className="flex flex-wrap gap-1 border-b border-[#e9eef6] pb-1">
            {[null, ...groups.keys()].map((emoji) => (
              <button
                key={emoji ?? "all"}
                type="button"
                aria-pressed={activeTab === emoji}
                onClick={() => setTab(emoji)}
                className={`rounded-lg px-2 py-1 text-xs ${activeTab === emoji ? "bg-[#E8F0FE] text-[#1E5AD6]" : ""}`}
              >
                {emoji ? `${emoji} ${groups.get(emoji)?.length}` : "All"}
              </button>
            ))}
          </div>
          <ul className="max-h-52 overflow-auto">
            {(activeTab ? (groups.get(activeTab) ?? []) : reactions).map(
              (person) => (
                <li
                  key={person.user_id}
                  className="flex items-center gap-2 p-1.5 text-xs"
                >
                  <Avatar user={{ ...person, is_online: false }} size={24} />
                  <span className="flex-1 truncate">
                    {person.user_id === userId ? "You" : person.display_name}
                  </span>
                  {person.user_id === userId ? (
                    <button
                      type="button"
                      title="Remove your reaction"
                      onClick={() => apply(person.emoji)}
                    >
                      {person.emoji}
                    </button>
                  ) : (
                    person.emoji
                  )}
                </li>
              ),
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
