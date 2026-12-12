"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "@/lib/api";
import { useUserSearch } from "@/hooks/useUserSearch";
import { useChatStore } from "@/store/useChatStore";
import type { Conversation, GroupMemberInput, User } from "@/types";
import { Modal } from "./Modal";
import { ContactIdentity, formatContactPhone } from "./ContactIdentity";

export function AddGroupMemberModal({
  chat,
  onClose,
  onUpdate,
}: {
  chat: Conversation;
  onClose: () => void;
  onUpdate: (chat: Conversation) => void;
}) {
  const [tab, setTab] = useState<"saved" | "lookup">("saved");
  const [contacts, setContacts] = useState<User[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [save, setSave] = useState(true);
  const [error, setError] = useState("");
  const [contactError, setContactError] = useState("");
  const [busy, setBusy] = useState(false);
  const search = useUserSearch(tab === "lookup" ? query : "");
  const memberIds = new Set(chat.members.map((member) => member.id));
  const available =
    contacts?.filter((contact) => !memberIds.has(contact.id)) ?? [];
  const chosen = available.filter((contact) =>
    selectedIds.includes(contact.id),
  );
  const visible = available.filter((contact) => {
    const value = filter.trim().toLowerCase();
    const digits = value.replace(/[^0-9]/g, "");
    return (
      [
        contact.display_name,
        contact.nickname,
        contact.username,
        "@" + contact.username,
        formatContactPhone(contact.phone_number),
      ].some((text) => text?.toLowerCase().includes(value)) ||
      (digits.length > 0 &&
        contact.phone_number?.replace(/[^0-9]/g, "").includes(digits))
    );
  });

  useEffect(() => {
    let live = true;
    api
      .contacts()
      .then((users) => {
        if (live) setContacts(users);
      })
      .catch((failure: Error) => {
        if (live) setContactError(failure.message);
      });
    return () => {
      live = false;
    };
  }, []);

  async function submit(members: GroupMemberInput) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.addMember(chat.id, members);
      onUpdate(result);
      const count = result.added_members.length;
      const skipped = result.skipped_already_in_group.length;
      const missing = result.not_found_identifiers.length;
      if (count === 0) {
        setError(
          missing
            ? "No Signal user found with that phone number or username."
            : "Already in this group.",
        );
        return;
      }
      const summary = [`Added ${count} ${count === 1 ? "member" : "members"}.`];
      if (skipped) summary.push(`${skipped} already in the group.`);
      if (missing) summary.push(`${missing} could not be found.`);
      useChatStore.getState().setToast(summary.join(" "));
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add members" onClose={onClose}>
      <div className="mb-4 flex gap-2">
        {(
          [
            ["saved", "Saved contacts"],
            ["lookup", "Phone or username"],
          ] as const
        ).map(([id, title]) => (
          <button
            key={id}
            type="button"
            disabled={busy}
            aria-pressed={id === tab}
            onClick={() => {
              setTab(id);
              setError("");
            }}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${id === tab ? "bg-[#dfe8ff] text-[#2359bd]" : "text-[#555] hover:bg-[#f0f0f0]"}`}
          >
            {title}
          </button>
        ))}
      </div>
      {tab === "saved" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (chosen.length)
              void submit({ user_ids: chosen.map((user) => user.id) });
          }}
        >
          <input
            autoFocus
            aria-label="Search saved contacts"
            placeholder="Search saved contacts"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="w-full rounded-xl border border-[#ddd] px-3 py-2.5 outline-none focus:border-[#2C6BED]"
          />
          {chosen.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {chosen.map((user) => (
                <button
                  key={user.id}
                  type="button"
                  title={`Deselect ${user.display_name}`}
                  disabled={busy}
                  onClick={() =>
                    setSelectedIds((previous) =>
                      previous.filter((id) => id !== user.id),
                    )
                  }
                  className="flex items-center gap-1 rounded-full bg-[#e5edff] px-2.5 py-1 text-xs font-medium text-[#2359bd]"
                >
                  {user.nickname || user.display_name}
                  <X size={12} />
                </button>
              ))}
            </div>
          )}
          <div className="mt-3 max-h-60 overflow-y-auto">
            {contactError ? (
              <p role="alert" className="py-2 text-sm text-red-700">
                {contactError}
              </p>
            ) : !contacts ? (
              <p role="status" className="py-2 text-sm text-[#666]">
                Loading contacts…
              </p>
            ) : (
              visible.length === 0 && (
                <p className="py-2 text-sm text-[#666]">
                  No available contacts match.
                </p>
              )
            )}
            {visible.map((user) => (
              <label
                key={user.id}
                className="flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-[#f3f3f3]"
              >
                <ContactIdentity user={user} />
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[#2C6BED]"
                  disabled={busy}
                  aria-label={user.display_name}
                  checked={selectedIds.includes(user.id)}
                  onChange={(event) =>
                    setSelectedIds((previous) =>
                      event.target.checked
                        ? [...previous, user.id]
                        : previous.filter((id) => id !== user.id),
                    )
                  }
                />
              </label>
            ))}
          </div>
          {error && (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || !chosen.length}
            className="mt-3 w-full rounded-full bg-[#2C6BED] py-2.5 text-sm font-semibold text-white hover:bg-[#2359bd] disabled:opacity-50"
          >
            Add ({chosen.length})
          </button>
        </form>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (query.trim())
              void submit({ identifier: query.trim(), save_to_contacts: save });
          }}
        >
          <input
            autoFocus
            aria-label="Phone number or username"
            placeholder="+15550105 or @elena"
            value={query}
            maxLength={120}
            disabled={busy}
            onChange={(event) => {
              setQuery(event.target.value);
              setError("");
            }}
            className="w-full rounded-xl border border-[#ddd] px-3 py-2.5 outline-none focus:border-[#2C6BED]"
          />
          <label className="my-3 flex items-center gap-2 text-sm text-[#555]">
            <input
              type="checkbox"
              className="accent-[#2C6BED]"
              checked={save}
              disabled={busy}
              onChange={(event) => setSave(event.target.checked)}
            />
            Also save to my contacts
          </label>
          <div className="max-h-52 overflow-y-auto">
            {search.loading && (
              <p role="status" className="py-2 text-sm text-[#666]">
                Searching…
              </p>
            )}
            {search.users
              .filter((user) => !memberIds.has(user.id))
              .map((user) => (
                <div
                  key={user.id}
                  className="flex items-center gap-2 rounded-lg p-2 hover:bg-[#f3f3f3]"
                >
                  <ContactIdentity user={user} />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void submit({
                        user_id: user.id,
                        save_to_contacts: save && !user.is_contact,
                      })
                    }
                    className="shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold text-[#2359bd] hover:bg-[#e5edff]"
                  >
                    Add
                  </button>
                </div>
              ))}
          </div>
          {(error || search.error) && (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {error || search.error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || !query.trim()}
            className="mt-3 w-full rounded-full bg-[#2C6BED] py-2.5 text-sm font-semibold text-white hover:bg-[#2359bd] disabled:opacity-50"
          >
            Add member
          </button>
        </form>
      )}
    </Modal>
  );
}
