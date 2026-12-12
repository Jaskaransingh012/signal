"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Conversation, User } from "@/types";
import { Modal } from "./Modal";
import { Avatar } from "./Avatar";
export function AddContactModal({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (chat: Conversation) => void;
}) {
  const [query, setQuery] = useState(""),
    [results, setResults] = useState<User[]>([]),
    [error, setError] = useState("");
  const search = async (v: string) => {
    setQuery(v);
    setResults(v.trim() ? await api.searchUsers(v).catch(() => []) : []);
  };
  const choose = async (u: User) => {
    try {
      await api.addContact(u.id).catch(() => {});
      onOpen(await api.direct(u.id));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title="New conversation" onClose={onClose}>
      <input
        autoFocus
        value={query}
        onChange={(e) => search(e.target.value)}
        placeholder="Enter exact username"
        className="w-full rounded-xl border border-[#ddd] px-4 py-3 outline-none focus:border-[#2C6BED]"
      />
      <div className="mt-4 max-h-72 overflow-y-auto">
        {results.map((u) => (
          <button
            key={u.id}
            onClick={() => choose(u)}
            className="flex w-full items-center gap-3 rounded-lg p-2 hover:bg-[#f2f2f2]"
          >
            <Avatar user={u} />
            <span className="text-left">
              <strong>{u.display_name}</strong>
              <small className="block text-[#777]">@{u.username}</small>
            </span>
          </button>
        ))}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  );
}
