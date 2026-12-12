"use client";
import { useEffect, useState } from "react";
import { X, Info } from "lucide-react";
import { api } from "@/lib/api";
import type { Conversation, User } from "@/types";
import { Avatar } from "./Avatar";
export function GroupInfoDrawer({
  chat,
  user,
  onClose,
  onUpdate,
}: {
  chat: Conversation;
  user: User;
  onClose: () => void;
  onUpdate: (c: Conversation) => void;
}) {
  const [contacts, setContacts] = useState<User[]>([]),
    [error, setError] = useState("");
  const admin =
    chat.type === "group" &&
    chat.members.some((m) => m.id === user.id && m.role === "admin");
  useEffect(() => {
    if (admin)
      api
        .contacts()
        .then(setContacts)
        .catch(() => {});
  }, [admin]);
  const add = async (id: string) => {
    try {
      onUpdate(await api.addMember(chat.id, id));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async (id: string) => {
    try {
      onUpdate(await api.removeMember(chat.id, id));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <aside className="w-[300px] shrink-0 overflow-y-auto border-l border-[#e2e2e2] bg-white p-5">
      <div className="flex items-center justify-between">
        <h2 className="font-bold">Chat info</h2>
        <button onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      <div className="py-8 text-center">
        <div
          className="mx-auto grid h-16 w-16 place-items-center rounded-full text-xl font-bold text-white"
          style={{ background: chat.avatar_color }}
        >
          {chat.type === "group"
            ? Array.from(chat.name).slice(0, 2).join("").toUpperCase()
            : chat.name.slice(0, 2)}
        </div>
        <h3 className="mt-3 font-bold">{chat.name}</h3>
        <p className="text-sm text-[#777]">{chat.members.length} members</p>
      </div>
      <div className="rounded-lg bg-[#f5f5f5] p-3 text-xs text-[#666]">
        <Info size={16} className="mb-2" />
        Participants can see the full conversation history
      </div>
      <h4 className="mb-2 mt-6 text-sm font-bold">Members</h4>
      {chat.members.map((m) => (
        <div key={m.id} className="flex items-center gap-2 py-2">
          <Avatar user={m} size={34} />
          <span className="min-w-0 flex-1 truncate text-sm">
            {m.display_name}
          </span>
          {m.role === "admin" && (
            <span className="text-[10px] text-[#777]">Admin</span>
          )}
          {admin && m.id !== user.id && (
            <button
              onClick={() => remove(m.id)}
              className="text-xs text-red-600"
            >
              Remove
            </button>
          )}
        </div>
      ))}
      {admin && chat.type === "group" && (
        <>
          <h4 className="mt-6 text-sm font-bold">Add member</h4>
          <select
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) add(e.target.value);
              e.target.value = "";
            }}
            className="mt-2 w-full rounded-lg border p-2 text-sm"
          >
            <option value="">Choose contact</option>
            {contacts
              .filter((c) => !chat.members.some((m) => m.id === c.id))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.display_name}
                </option>
              ))}
          </select>
        </>
      )}
      {error && <p className="mt-3 text-xs text-red-600">{error}</p>}
    </aside>
  );
}
