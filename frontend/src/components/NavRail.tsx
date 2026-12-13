"use client";
import { CirclePlay, MessageCircle, Phone, Settings } from "lucide-react";
import type { User } from "@/types";
import { Avatar } from "./Avatar";
export type NavTab = "chats" | "calls" | "stories";
export function NavRail({
  user,
  onSettings,
  tab,
  onTab,
  storiesUnread,
}: {
  user: User;
  onSettings: () => void;
  tab: NavTab;
  onTab: (tab: NavTab) => void;
  storiesUnread: boolean;
}) {
  return (
    <nav className="flex w-16 shrink-0 flex-col items-center gap-5 border-r border-[#e2e2e2] bg-[#efefef] py-5">
      <button onClick={onSettings} title="Profile">
        <Avatar user={user} size={38} />
      </button>
      <div className="my-1 h-px w-8 bg-[#d5d5d5]" />
      {(
        [
          ["chats", "Chats", MessageCircle],
          ["calls", "Calls", Phone],
          ["stories", "Stories", CirclePlay],
        ] as const
      ).map(([id, label, Icon]) => (
        <button
          key={id}
          title={label}
          aria-pressed={tab === id}
          className={`relative ${tab === id ? "text-[#2C6BED]" : "text-[#626262] hover:text-[#2C6BED]"}`}
          onClick={() => onTab(id)}
        >
          {tab === id && (
            <span className="absolute -left-[22px] top-0 h-7 w-[3px] rounded-r bg-[#2C6BED]" />
          )}
          <Icon size={25} />
          {id === "stories" && storiesUnread && (
            <span
              aria-label="Unviewed stories"
              className="absolute -right-1 -top-1 size-2.5 rounded-full bg-[#2C6BED] ring-2 ring-[#efefef]"
            />
          )}
        </button>
      ))}

      <button
        title="Settings"
        onClick={onSettings}
        className="mt-auto text-[#626262] hover:text-[#2C6BED]"
      >
        <Settings size={24} />
      </button>
    </nav>
  );
}
