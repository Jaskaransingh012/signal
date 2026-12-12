"use client";

import { useEffect, useEffectEvent } from "react";

export function commandKeyLabel() {
  return typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘"
    : "Ctrl";
}

export function useKeyboardShortcuts(
  enabled: boolean,
  actions: {
    search: () => void;
    navigate: (offset: number) => void;
    escape: () => boolean;
    newChat: () => void;
    newGroup: () => void;
    mute: () => boolean;
    help: () => void;
  },
) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || (event.isComposing && event.key !== "Escape"))
      return;
    const key = event.key.toLowerCase();
    const command = (event.metaKey || event.ctrlKey) && !event.altKey;
    const target = document.activeElement;
    const editing =
      target instanceof HTMLElement &&
      (target.matches("input, textarea, select") || target.isContentEditable);
    let handled = true;
    if (key === "escape") {
      const layers = [
        ...document.querySelectorAll<HTMLElement>("[data-escape-dialog]"),
      ];
      const top =
        layers.find((el) => el.dataset.escapeDialog === "shortcuts") ??
        layers.find((el) => el.dataset.escapeDialog === "image") ??
        layers.at(-1);
      const close = top?.querySelector<HTMLButtonElement>(
        "[data-escape-close]",
      );
      if (close) close.click();
      else handled = actions.escape();
    } else if (command && !event.shiftKey && key === "k") actions.search();
    else if (command && (key === "/" || event.code === "Slash")) actions.help();
    else if (command && event.shiftKey && key === "n") actions.newChat();
    else if (command && event.shiftKey && key === "g") actions.newGroup();
    else if (command && event.shiftKey && key === "m") handled = actions.mute();
    else if (
      !editing &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.altKey &&
      (key === "arrowup" || key === "arrowdown") &&
      !document.querySelector("[data-escape-dialog]")
    ) {
      actions.navigate(key === "arrowup" ? -1 : 1);
    } else if (
      !editing &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      key === "?"
    )
      actions.help();
    else handled = false;
    if (handled) event.preventDefault();
  });
  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [enabled]);
}
