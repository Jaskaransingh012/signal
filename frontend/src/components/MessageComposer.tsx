"use client";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  FileText,
  Image as ImageIcon,
  Mic,
  Paperclip,
  X,
} from "lucide-react";
import { VoiceRecorderBar } from "./VoiceRecorderBar";
import { useChatStore } from "@/store/useChatStore";
import { quotePreview } from "@/lib/messagePolish";

type Kind = "image" | "file";

const formatSize = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;

const isImageFile = (file: File) =>
  /^image\/(png|jpeg|gif|webp)$/.test(file.type) ||
  /\.(png|jpe?g|gif|webp)$/i.test(file.name);

const maxFileSizeMb = Number(process.env.NEXT_PUBLIC_MAX_FILE_SIZE_MB || "25");

export function MessageComposer({
  onSend,
  onMedia,
  onTyping,
}: {
  onSend: (text: string) => Promise<boolean>;
  onMedia: (
    file: File,
    type: Kind | "voice",
    caption: string,
    duration?: number,
    waveform?: number[],
  ) => Promise<boolean>;
  onTyping: (active: boolean) => void;
}) {
  const [text, setText] = useState(""),
    [staged, setStaged] = useState<{ file: File; type: Kind } | null>(null),
    [recording, setRecording] = useState(false),
    [busy, setBusy] = useState(false),
    [menu, setMenu] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null),
    menuContainer = useRef<HTMLDivElement>(null),
    textarea = useRef<HTMLTextAreaElement>(null),
    choice = useRef<Kind | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    typing = useRef(false),
    preview = useRef<string | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const reply = useChatStore((state) => state.replyingToMessage);
  useEffect(() => {
    if (reply) textarea.current?.focus();
  }, [reply]);

  useEffect(() => {
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current =
      staged?.type === "image" ? URL.createObjectURL(staged.file) : null;
    setImage(preview.current);
    return () => {
      if (preview.current) URL.revokeObjectURL(preview.current);
      preview.current = null;
    };
  }, [staged]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!menuContainer.current?.contains(e.target as Node)) setMenu(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menu]);

  const toast = (message: string) => useChatStore.getState().setToast(message);

  function choose(file: File, type?: Kind | null) {
    if (file.size > maxFileSizeMb * 1024 * 1024) {
      toast(`Attachment exceeds ${maxFileSizeMb} MB`);
      return;
    }
    if (!file.size) {
      toast("Empty attachment");
      return;
    }
    const inferred: Kind = isImageFile(file) ? "image" : "file";
    setStaged({
      file,
      type: type === "file" ? "file" : inferred,
    });
  }

  async function send() {
    if (busy) return;
    const trimmed = text.trim();
    if (staged) {
      setBusy(true);
      const success = await onMedia(staged.file, staged.type, trimmed);
      setBusy(false);
      if (success) {
        setStaged(null);
        setText("");
        if (textarea.current) textarea.current.style.height = "auto";
      }
      return;
    }
    if (!trimmed) return;
    setBusy(true);
    const sent = await onSend(trimmed);
    setBusy(false);
    if (sent) {
      setText("");
      if (textarea.current) textarea.current.style.height = "auto";
    }
    if (typing.current) onTyping(false);
    typing.current = false;
    if (timer.current) clearTimeout(timer.current);
  }

  return (
    <div className="shrink-0 border-t border-[#e2e2e2] px-5 py-3">
      {reply && (
        <div className="mb-2 flex min-w-0 items-center gap-3 rounded-lg border-l-4 border-[#2C6BED] bg-[#edf3ff] px-3 py-2">
          <div className="min-w-0 flex-1 text-xs">
            <div className="truncate font-semibold text-[#1e52ac]">
              Replying to {reply.sender_name}
            </div>
            <div className="truncate text-[#41516a]">{quotePreview(reply)}</div>
          </div>
          <button
            type="button"
            aria-label="Cancel reply"
            className="rounded-full p-1 hover:bg-white"
            onClick={() => {
              useChatStore.getState().setReply(null);
              textarea.current?.focus();
            }}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {staged && (
        <div className="mb-3 flex max-w-sm items-center gap-3 rounded-xl border border-[#e2e2e2] bg-white p-2 shadow-sm">
          {image ? (
            <img
              src={image}
              alt="Attachment preview"
              className="h-14 w-14 rounded-lg object-cover"
            />
          ) : (
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#dfe8ff] text-[#2C6BED]">
              <FileText size={20} />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-[#1b1b1b]">
              {staged.file.name}
            </p>
            <p className="text-xs text-[#666]">
              {formatSize(staged.file.size)}
            </p>
          </div>
          <button
            type="button"
            title="Remove attachment"
            onClick={() => setStaged(null)}
            className="rounded-full p-1 text-[#666] hover:bg-[#f0f0f0] hover:text-[#1b1b1b]"
          >
            <X size={17} />
          </button>
        </div>
      )}
      {recording ? (
        <VoiceRecorderBar
          onCancel={() => setRecording(false)}
          onError={toast}
          onSend={async (value) => {
            setRecording(false);
            setBusy(true);
            try {
              await onMedia(
                value.file,
                "voice",
                "",
                value.duration_ms,
                value.waveform,
              );
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : (
        <div className="flex items-end gap-3">
          <div
            ref={menuContainer}
            className="relative flex min-h-[48px] flex-1 items-end gap-3 rounded-[24px] bg-[#f0f0f0] px-4 py-3"
          >
            <button
              title="Attach file"
              type="button"
              onClick={() => setMenu((open) => !open)}
              className="text-[#555] transition hover:text-[#2C6BED]"
            >
              <Paperclip size={21} />
            </button>
            {menu && (
              <div className="absolute bottom-14 left-0 z-20 w-52 rounded-xl border border-[#e2e2e2] bg-white p-1 shadow-lg">
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 rounded-lg p-2.5 text-left text-sm text-[#1b1b1b] hover:bg-[#eef3ff]"
                  onClick={() => {
                    choice.current = "image";
                    if (fileInput.current) {
                      fileInput.current.accept =
                        "image/png,image/jpeg,image/gif,image/webp";
                      fileInput.current.click();
                    }
                    setMenu(false);
                  }}
                >
                  <ImageIcon size={18} className="text-[#2C6BED]" />
                  Photos
                </button>
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 rounded-lg p-2.5 text-left text-sm text-[#1b1b1b] hover:bg-[#eef3ff]"
                  onClick={() => {
                    choice.current = "file";
                    if (fileInput.current) {
                      fileInput.current.removeAttribute("accept");
                      fileInput.current.click();
                    }
                    setMenu(false);
                  }}
                >
                  <FileText size={18} className="text-[#2C6BED]" />
                  Files
                </button>
              </div>
            )}
            <input
              id="chat-drop-input"
              ref={fileInput}
              type="file"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                const picked = choice.current;
                choice.current = null;
                e.currentTarget.removeAttribute("accept");
                if (file) choose(file, picked);
                e.currentTarget.value = "";
              }}
            />
            <textarea
              ref={textarea}
              aria-label="Message"
              rows={1}
              maxLength={staged ? 2000 : 4000}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(e.target.scrollHeight, 128)}px`;
                if (!typing.current && e.target.value.trim()) {
                  onTyping(true);
                  typing.current = true;
                }
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(() => {
                  if (typing.current) onTyping(false);
                  typing.current = false;
                }, 2500);
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void send();
                }
              }}
              onPaste={(e) => {
                let file = Array.from(e.clipboardData.files).find((f) =>
                  isImageFile(f),
                );
                if (!file) {
                  const item = Array.from(e.clipboardData.items || []).find(
                    (i) => i.kind === "file" && i.type.startsWith("image/"),
                  );
                  file = item?.getAsFile() ?? undefined;
                }
                if (file) {
                  e.preventDefault();
                  const named =
                    file.name && /\.[a-z0-9]+$/i.test(file.name)
                      ? file
                      : new File(
                          [file],
                          `pasted-image.${file.type.split("/")[1]?.replace("jpeg", "jpg") || "png"}`,
                          { type: file.type || "image/png" },
                        );
                  choose(named, "image");
                }
              }}
              placeholder={staged ? "Add a caption…" : "Message"}
              className="max-h-32 min-h-6 w-full resize-none bg-transparent text-sm outline-none"
            />
          </div>
          {text.trim() || staged ? (
            <button
              type="button"
              title="Send message"
              disabled={busy}
              onClick={() => void send()}
              className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#2C6BED] text-white transition hover:bg-[#2359c8] disabled:opacity-50"
            >
              <ArrowUp size={23} />
            </button>
          ) : (
            <button
              type="button"
              title="Record voice note"
              disabled={busy}
              onClick={() => setRecording(true)}
              className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#2C6BED] text-white transition hover:bg-[#2359c8]"
            >
              <Mic size={21} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
