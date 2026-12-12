"use client";

import { commandKeyLabel } from "@/hooks/useKeyboardShortcuts";
import { Modal } from "./Modal";

export function KeyboardShortcutsModal({ onClose }: { onClose: () => void }) {
  const command = commandKeyLabel();
  const shortcuts = [
    ["Search conversations", command, "K"],
    ["Previous or next conversation", "Alt", "↑ / ↓"],
    ["Dismiss the top layer", "Esc"],
    ["New chat", command, "Shift", "N"],
    ["New group", command, "Shift", "G"],
    ["Mute or unmute the call", command, "Shift", "M"],
    ["Keyboard shortcuts", command, "/"],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} layer="shortcuts">
      <dl className="divide-y divide-[#e6edf6]">
        {shortcuts.map(([label, ...keys]) => (
          <div
            key={label}
            className="flex items-center justify-between gap-2 py-2.5 text-sm"
          >
            <dt>{label}</dt>
            <dd className="flex gap-1 text-xs text-[#30466c]">
              {keys.map((key) => (
                <kbd
                  key={key}
                  className="rounded-md border border-[#dce3ef] bg-[#f2f5fb] px-1.5 py-0.5"
                >
                  {key}
                </kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
