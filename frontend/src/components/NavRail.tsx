"use client";
import { MessageCircle, Settings } from "lucide-react";
import type { User } from "@/types";
import { Avatar } from "./Avatar";
export function NavRail({
  user,
  onSettings,
}: {
  user: User;
  onSettings: () => void;
}) {
  return (
    <nav className="flex w-16 shrink-0 flex-col items-center gap-5 border-r border-[#e2e2e2] bg-[#efefef] py-5">
      <button onClick={onSettings} title="Profile">
        <Avatar user={user} size={38} />
      </button>
      <div className="my-1 h-px w-8 bg-[#d5d5d5]" />
      <button className="relative text-[#2C6BED]" title="Chats">
        <span className="absolute -left-[22px] top-0 h-7 w-[3px] rounded-r bg-[#2C6BED]" />
        <MessageCircle size={25} fill="currentColor" stroke="white" />
      </button>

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
