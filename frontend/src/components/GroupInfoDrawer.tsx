"use client";

import { useEffect, useRef, useState } from "react";
import {
  Info,
  MoreVertical,
  Shield,
  ShieldMinus,
  Timer,
  UserPlus,
  UserRoundMinus,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { timerOptions } from "@/lib/messagePolish";
import { useChatStore } from "@/store/useChatStore";
import type { Conversation, GroupRole, User } from "@/types";
import { AddGroupMemberModal } from "./AddGroupMemberModal";
import { ContactIdentity } from "./ContactIdentity";

import { SafetyNumberModal } from "./SafetyNumberModal";

export function GroupInfoDrawer({
  chat,
  user,
  onClose,
  onUpdate,
}: {
  chat: Conversation;
  user: User;
  onClose: () => void;
  onUpdate: (chat: Conversation) => void;
}) {
  const [safetyPeer, setSafetyPeer] = useState<User | null>(null);
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [savingTimer, setSavingTimer] = useState(false);
  const menuRoot = useRef<HTMLDivElement>(null);
  const isGroup = chat.type === "group";
  const admins = chat.members.filter((member) => member.role === "admin");
  const canManage = isGroup && admins.some((member) => member.id === user.id);
  const members = [...chat.members].sort(
    (a, b) =>
      Number(b.role === "admin") - Number(a.role === "admin") ||
      a.display_name.localeCompare(b.display_name),
  );

  useEffect(() => {
    if (!menu) return;
    const close = () => {
      setMenu(null);
      setConfirmRemoval(null);
    };
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !menuRoot.current?.contains(event.target)
      )
        close();
    };
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !document.querySelector("[data-escape-dialog]")
      ) {
        event.preventDefault();
        menuRoot.current?.querySelector("button")?.focus();
        close();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", keydown);
    };
  }, [menu]);

  useEffect(() => {
    if (!canManage) {
      setAdding(false);
      setMenu(null);
      setConfirmRemoval(null);
    }
  }, [canManage]);

  async function mutate(member: User, role?: GroupRole) {
    if (busy || !canManage) return;
    setBusy(true);
    setError("");
    setMenu(null);
    setConfirmRemoval(null);
    try {
      const updated = role
        ? await api.setMemberRole(chat.id, member.id, role)
        : await api.removeMember(chat.id, member.id);
      onUpdate(updated);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function changeTimer(value: string) {
    setSavingTimer(true);
    setError("");
    try {
      const result = await api.setDisappearingTimer(
        chat.id,
        Number(value) || null,
      );
      useChatStore
        .getState()
        .setDisappearingTimer(chat.id, result.disappearing_timer_seconds);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSavingTimer(false);
    }
  }

  return (
    <aside
      aria-label="Chat info"
      className="w-[300px] shrink-0 overflow-y-auto border-l border-[#e2e2e2] bg-white p-5"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-bold">Chat info</h2>
        <button type="button" aria-label="Close chat info" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      <div className="py-6 text-center">
        <div
          className="mx-auto grid h-16 w-16 place-items-center rounded-full text-xl font-bold text-white"
          style={{ background: chat.avatar_color }}
        >
          {Array.from(chat.name).slice(0, 2).join("").toUpperCase()}
        </div>
        <h3 className="mt-3 break-words font-bold">{chat.name}</h3>
        {isGroup && (
          <p className="text-sm text-[#666]">{members.length} members</p>
        )}
      </div>
      <div className="mb-4 space-y-1">
        {chat.members
          .filter((member) => member.id !== user.id)
          .map((member) => (
            <button
              key={member.id}
              type="button"
              className="block text-left text-sm font-medium text-[#2156b7]"
              onClick={() => setSafetyPeer(member)}
            >
              {isGroup
                ? `Safety number for ${member.display_name}`
                : "View safety number"}
            </button>
          ))}
      </div>
      {safetyPeer && (
        <SafetyNumberModal
          user={user}
          peer={safetyPeer}
          onClose={() => setSafetyPeer(null)}
        />
      )}
      <div className="mb-4 rounded-xl bg-[#f5f7fb] px-3 py-2.5">
        <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <Timer size={17} className="text-[#2C6BED]" /> Disappearing messages
          <select
            value={chat.disappearing_timer_seconds ?? 0}
            disabled={savingTimer || (isGroup && !canManage)}
            onChange={(event) => void changeTimer(event.target.value)}
            className="ml-auto rounded-lg border border-[#dce3ef] bg-white px-2 py-1 text-xs disabled:text-[#64748b]"
          >
            {timerOptions.map(([seconds, title]) => (
              <option key={seconds} value={seconds}>
                {title}
              </option>
            ))}
          </select>
        </label>
        {isGroup && !canManage && (
          <p className="mt-1 text-xs text-[#555]">
            Only admins can change this
          </p>
        )}
      </div>
      {canManage && (
        <button
          type="button"
          onClick={() => setAdding(true)}
          disabled={busy}
          className="mb-4 flex w-full items-center justify-center gap-2 rounded-full bg-[#e5edff] px-3 py-2 text-sm font-semibold text-[#2359bd] hover:bg-[#d8e5ff] disabled:opacity-50"
        >
          <UserPlus size={17} /> Add Members
        </button>
      )}
      <div className="flex items-start gap-2 rounded-lg bg-[#f5f5f5] p-3 text-xs text-[#555]">
        <Info size={16} className="shrink-0" /> Participants can see the full
        conversation history
      </div>
      <h4 className="mb-2 mt-5 text-sm font-bold">
        {isGroup ? "Members" : "Participants"}
      </h4>
      {members.map((member) => {
        const isAdmin = isGroup && member.role === "admin";
        const isSelf = member.id === user.id;
        const soleAdmin = isAdmin && admins.length === 1;
        const open = menu === member.id;
        const RoleIcon = isAdmin ? ShieldMinus : Shield;
        return (
          <div key={member.id} className="flex items-center gap-2 py-2">
            <ContactIdentity user={member} size={34} />
            {isAdmin && (
              <span className="shrink-0 rounded-full bg-[#e5edff] px-2 py-0.5 text-[11px] font-semibold text-[#2359bd]">
                Admin
              </span>
            )}
            {canManage && (!isSelf || !soleAdmin) && (
              <div
                className="relative shrink-0"
                ref={open ? menuRoot : undefined}
              >
                <button
                  type="button"
                  aria-label={`Actions for ${member.display_name}`}
                  aria-expanded={open}
                  disabled={busy}
                  onClick={() => {
                    setMenu(open ? null : member.id);
                    setConfirmRemoval(null);
                  }}
                  className="grid h-8 w-8 place-items-center rounded-full text-[#555] hover:bg-[#efefef] disabled:opacity-50"
                >
                  <MoreVertical size={18} />
                </button>
                {open && (
                  <div className="absolute right-0 top-9 z-20 w-52 rounded-xl border border-[#e1e1e1] bg-white p-1.5 shadow-lg">
                    {confirmRemoval === member.id ? (
                      <div className="p-2">
                        <p className="text-sm font-medium">
                          Remove {member.display_name}?
                        </p>
                        <div className="mt-2 flex justify-end gap-2 text-sm">
                          <button
                            type="button"
                            className="rounded-full px-2 py-1 hover:bg-[#f2f2f2]"
                            onClick={() => setConfirmRemoval(null)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="rounded-full bg-red-700 px-2.5 py-1 text-white"
                            onClick={() => void mutate(member)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={soleAdmin}
                          title={
                            soleAdmin ? "Assign another admin first" : undefined
                          }
                          onClick={() =>
                            void mutate(member, isAdmin ? "member" : "admin")
                          }
                          className="flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm hover:bg-[#f2f2f2] disabled:opacity-50"
                        >
                          <RoleIcon size={16} />
                          {isAdmin ? "Dismiss as Admin" : "Make Group Admin"}
                        </button>
                        {!isSelf && (
                          <button
                            type="button"
                            disabled={soleAdmin}
                            title={
                              soleAdmin
                                ? "Assign another admin first"
                                : undefined
                            }
                            onClick={() => setConfirmRemoval(member.id)}
                            className="flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            <UserRoundMinus size={16} /> Remove from Group
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {canManage && adding && (
        <AddGroupMemberModal
          chat={chat}
          onUpdate={onUpdate}
          onClose={() => setAdding(false)}
        />
      )}
    </aside>
  );
}
