"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useUserSearch } from "@/hooks/useUserSearch";
import { useChatStore } from "@/store/useChatStore";
import type { Conversation, User } from "@/types";
import { Modal } from "./Modal";
import { ContactIdentity } from "./ContactIdentity";

const lookupPlaceholder = "Phone number (e.g. +15550102) or username (@bob)";

export function AddContactModal({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (chat: Conversation) => void;
}) {
  const [query, setQuery] = useState("");
  const [nickname, setNickname] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedContact, setSavedContact] = useState<User | null>(null);
  const search = useUserSearch(query);

  async function add(result?: User) {
    if (busy || (!result && !query.trim())) return;
    setBusy(true);
    setError("");
    let contact = result?.is_contact ? result : savedContact;
    if (result && contact?.id !== result.id) contact = null;
    try {
      if (!contact) {
        contact = await api.addContact({
          ...(result ? { user_id: result.id } : { identifier: query.trim() }),
          nickname: nickname.trim() || undefined,
        });
        useChatStore
          .getState()
          .setToast(`${contact.display_name} added to contacts.`);
        setSavedContact(contact);
      }
      onOpen(await api.direct(contact.id));
      onClose();
    } catch (failure) {
      const detail = (failure as Error).message;
      setError(contact ? `Contact saved. Could not open chat. ${detail}` : detail);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add contact" onClose={onClose}>
      <p className="mb-4 text-sm text-[#666]">
        Enter a phone number with its country code, or a username.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <label className="block text-sm font-medium">
          Phone or username
          <input
            autoFocus
            value={query}
            disabled={busy}
            maxLength={120}
            onChange={(event) => {
              setQuery(event.target.value);
              setError("");
              setSavedContact(null);
            }}
            placeholder={lookupPlaceholder}
            className="mt-1 w-full rounded-xl border border-[#ddd] px-3 py-2.5 outline-none focus:border-[#2C6BED]"
          />
        </label>
        <label className="mt-3 block text-sm font-medium">
          Nickname <span className="font-normal text-[#666]">(optional)</span>
          <input
            value={nickname}
            maxLength={60}
            disabled={busy}
            onChange={(event) => setNickname(event.target.value)}
            className="mt-1 w-full rounded-xl border border-[#ddd] px-3 py-2.5 outline-none focus:border-[#2C6BED]"
          />
        </label>
        <div className="mt-3 max-h-52 space-y-1 overflow-y-auto">
          {search.loading && (
            <p role="status" className="px-1 py-2 text-sm text-[#666]">
              Searching…
            </p>
          )}
          {search.users.map((user) => (
            <div
              key={user.id}
              className="flex items-center gap-2 rounded-lg p-2 hover:bg-[#f2f2f2]"
            >
              <ContactIdentity user={user} />
              {user.is_contact && (
                <span className="rounded-full bg-[#e8e8e8] px-2 py-1 text-xs">
                  Saved
                </span>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void add(user)}
                className="shrink-0 rounded-full px-2.5 py-1.5 text-sm font-semibold text-[#2359bd] hover:bg-[#e3ebff] disabled:opacity-50"
              >
                {user.is_contact ? "Open chat" : "Add"}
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
          {savedContact ? "Open chat" : "Add Contact"}
        </button>
      </form>
    </Modal>
  );
}
