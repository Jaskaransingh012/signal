"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Conversation, User } from "@/types";
import { Modal } from "./Modal";
export function CreateGroupModal({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (chat: Conversation) => void;
}) {
  const [name, setName] = useState(""),
    [contacts, setContacts] = useState<User[]>([]),
    [selected, setSelected] = useState<string[]>([]),
    [error, setError] = useState("");
  useEffect(() => {
    api
      .contacts()
      .then(setContacts)
      .catch(() => {});
  }, []);
  const submit = async () => {
    try {
      onOpen(await api.group(name, selected));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title="New group" onClose={onClose}>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={80}
        placeholder="Group name"
        className="w-full rounded-xl border border-[#ddd] px-4 py-3 outline-none focus:border-[#2C6BED]"
      />
      <p className="mb-2 mt-5 text-sm font-semibold">Members</p>
      <div className="max-h-48 overflow-y-auto">
        {contacts.map((u) => (
          <label key={u.id} className="flex gap-2 py-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(u.id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...selected, u.id]
                    : selected.filter((x) => x !== u.id),
                )
              }
            />
            {u.display_name}
          </label>
        ))}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button
        onClick={submit}
        disabled={!name.trim() || !selected.length}
        className="mt-4 w-full rounded-xl bg-[#2C6BED] py-3 text-white disabled:opacity-50"
      >
        Create group
      </button>
    </Modal>
  );
}
