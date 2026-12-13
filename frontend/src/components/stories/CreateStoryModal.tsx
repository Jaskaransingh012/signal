"use client";

import { useEffect, useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import { api } from "@/lib/api";
import {
  storiesApi,
  storyBackgrounds,
  storyFonts,
  type StoryBackground,
  type StoryFont,
  type StoryPrivacy,
} from "@/lib/stories";
import type { User } from "@/types";
import { Modal } from "../Modal";

const audienceLabels = {
  contacts: "All Signal Connections",
  except: "Connections Except...",
  only: "Only Share With...",
};

export function CreateStoryModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"text" | "media">("text");
  const [text, setText] = useState("");
  const [background, setBackground] = useState<StoryBackground>("signal-blue");
  const [font, setFont] = useState<StoryFont>("sans");
  const [privacy, setPrivacy] = useState<StoryPrivacy>("contacts");
  const [contacts, setContacts] = useState<User[]>([]);
  const [targets, setTargets] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const video =
    file?.type.startsWith("video/") ||
    /\.(webm|mp4|mov)$/i.test(file?.name ?? "");
  useEffect(() => {
    let live = true;
    void api
      .contacts()
      .then((items) => {
        if (live) setContacts(items);
      })
      .catch(() => {
        if (live) setError("Could not load your connections.");
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  function choose(value?: File) {
    if (!value) return;
    const limit = Number(process.env.NEXT_PUBLIC_MAX_FILE_SIZE_MB || "25");
    if (
      !value.size ||
      value.size > limit * 1024 * 1024 ||
      !/\.(png|jpe?g|gif|webp|webm|mp4|mov)$/i.test(value.name)
    ) {
      setError(`Choose a supported photo or video up to ${limit} MB.`);
      return;
    }
    setFile(value);
    setError("");
  }
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await storiesApi.create(
        {
          story_type: mode === "text" ? "text" : video ? "video" : "image",
          text_content: text.trim(),
          background_style: background,
          font_style: font,
          privacy_mode: privacy,
          target_user_ids: privacy === "contacts" ? [] : targets,
        },
        mode === "media" ? file : undefined,
      );
      onCreated();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Add to your story"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="max-h-[75vh] space-y-4 overflow-auto"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex gap-2">
          {(["text", "media"] as const).map((item) => (
            <button
              type="button"
              aria-pressed={item === mode}
              key={item}
              className={`rounded-full px-4 py-1 text-sm ${item === mode ? "bg-[#2C6BED] text-white" : "bg-neutral-100"}`}
              onClick={() => setMode(item)}
            >
              {item === "text" ? "Text" : "Photo or video"}
            </button>
          ))}
        </div>
        {mode === "text" ? (
          <>
            <div
              className="grid min-h-52 place-items-center rounded-xl p-4"
              style={{ background: storyBackgrounds[background] }}
            >
              <textarea
                aria-label="Story text"
                placeholder="Type a story"
                value={text}
                maxLength={1000}
                onChange={(event) => setText(event.target.value)}
                className={`min-h-28 w-full resize-none bg-transparent text-center text-2xl text-white placeholder:text-white/70 ${storyFonts[font]}`}
              />
            </div>
            <div className="flex gap-2">
              {Object.entries(storyBackgrounds).map(([name, gradient]) => (
                <button
                  key={name}
                  type="button"
                  title={name}
                  aria-label={name}
                  aria-pressed={name === background}
                  className={`size-7 rounded-full ${name === background ? "ring-2 ring-[#2C6BED] ring-offset-2" : ""}`}
                  style={{ background: gradient }}
                  onClick={() => setBackground(name as StoryBackground)}
                />
              ))}
            </div>
            <label className="text-sm">
              Font{" "}
              <select
                className="ml-2 rounded border p-1"
                value={font}
                onChange={(event) => setFont(event.target.value as StoryFont)}
              >
                <option value="sans">Sans</option>
                <option value="serif">Serif</option>
                <option value="mono">Mono</option>
              </select>
            </label>
          </>
        ) : (
          <>
            <div
              className="rounded-xl border border-dashed bg-neutral-50 p-3"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                choose(event.dataTransfer.files[0]);
              }}
            >
              {file &&
                preview &&
                (video ? (
                  <video
                    src={preview}
                    key={preview}
                    controls
                    className="max-h-52 w-full"
                  />
                ) : (
                  <img
                    src={preview}
                    alt="Story preview"
                    className="max-h-52 w-full object-contain"
                  />
                ))}
              <button
                type="button"
                className="mx-auto flex items-center gap-2 py-2 text-sm text-[#2156b7]"
                onClick={() => input.current?.click()}
              >
                <ImagePlus size={18} />{" "}
                {file ? "Change file" : "Choose or drop a photo or video"}
              </button>
              <input
                ref={input}
                type="file"
                hidden
                accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime"
                onChange={(event) => choose(event.target.files?.[0])}
              />
            </div>
            <input
              className="w-full rounded-lg border p-2 text-sm"
              aria-label="Story caption"
              placeholder="Add a caption"
              value={text}
              maxLength={1000}
              onChange={(event) => setText(event.target.value)}
            />
          </>
        )}
        <label className="block text-sm font-medium">
          Audience
          <select
            className="mt-1 block w-full rounded-lg border p-2"
            value={privacy}
            onChange={(event) => {
              setPrivacy(event.target.value as StoryPrivacy);
              setTargets([]);
            }}
          >
            {Object.entries(audienceLabels).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {privacy !== "contacts" && (
          <div className="space-y-2">
            <input
              aria-label="Search connections"
              placeholder="Search connections"
              className="w-full rounded-lg border p-2 text-sm"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <div className="max-h-24 overflow-y-auto">
              {contacts
                .filter((contact) =>
                  [
                    contact.display_name,
                    contact.username,
                    contact.phone_number,
                    contact.demo_phone_number,
                  ].some((part) =>
                    part?.toLowerCase().includes(filter.toLowerCase()),
                  ),
                )
                .map((contact) => (
                  <label
                    className="flex gap-2 px-1 py-1 text-sm"
                    key={contact.id}
                  >
                    <input
                      type="checkbox"
                      checked={targets.includes(contact.id)}
                      onChange={(event) =>
                        setTargets(
                          event.target.checked
                            ? [...targets, contact.id]
                            : targets.filter((id) => id !== contact.id),
                        )
                      }
                    />
                    {contact.display_name}
                  </label>
                ))}
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={
            busy ||
            (mode === "text" ? !text.trim() : !file) ||
            (privacy !== "contacts" && !targets.length)
          }
          className="ml-auto block rounded-full bg-[#2C6BED] px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? "Posting…" : "Post story"}
        </button>
      </form>
    </Modal>
  );
}
