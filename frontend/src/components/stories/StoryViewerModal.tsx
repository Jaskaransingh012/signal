"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Pause,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { encryptMessage } from "@/lib/crypto/e2ee";
import {
  presentConversation,
  presentMessage,
} from "@/lib/crypto/messagePresentation";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import {
  storiesApi,
  storyBackgrounds,
  storyFonts,
  type StoryGroup,
  type StoryViewer,
} from "@/lib/stories";
import { useChatStore } from "@/store/useChatStore";
import type { User } from "@/types";
import { Avatar } from "../Avatar";

export function StoryViewerModal({
  group,
  storyId,
  user,
  onMove,
  onClose,
  onRefresh,
}: {
  group: StoryGroup;
  storyId: string;
  user: User;
  onMove: (id: string) => void;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const index = group.stories.findIndex((item) => item.id === storyId);
  const story = group.stories[index];
  const isOwn = group.author.id === user.id;
  const {
    blobUrl,
    loading,
    error: mediaError,
  } = useAuthenticatedMedia(story?.media_url ?? undefined);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [reply, setReply] = useState("");
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [viewersOpen, setViewersOpen] = useState(false);
  const [viewers, setViewers] = useState<StoryViewer[]>([]);
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const elapsed = useRef(0);
  const down = useRef(0);
  const stop = paused || held || editing || viewersOpen || confirmDelete;
  const advance = (offset: number) => {
    const target = group.stories[index + offset];
    if (target) onMove(target.id);
    else if (offset > 0) onClose();
  };
  const move = useEffectEvent(advance);
  const close = useEffectEvent(onClose);
  const refresh = useEffectEvent(onRefresh);

  useEffect(() => {
    if (!story || isOwn) return;
    let live = true;
    void storiesApi
      .view(story.id)
      .then(() => {
        if (live) refresh();
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [story?.id, isOwn]);
  useEffect(() => {
    if (!story) return;
    const remaining = Date.parse(story.expires_at) - Date.now();
    const timer = setTimeout(
      () => {
        refresh();
        close();
      },
      Math.max(0, remaining),
    );
    return () => clearTimeout(timer);
  }, [story?.id, story?.expires_at]);
  useEffect(() => {
    if (
      stop ||
      !story ||
      story.story_type === "video" ||
      (story.media_url && !blobUrl && !mediaError)
    )
      return;
    let previous = performance.now();
    let frame: number;
    function tick(time: number) {
      elapsed.current += Math.min(120, time - previous);
      previous = time;
      setProgress(Math.min(1, elapsed.current / 5000));
      if (elapsed.current >= 5000) move(1);
      else frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [stop, story?.id, blobUrl, mediaError]);
  useEffect(() => {
    const player = video.current;
    if (player && blobUrl) player.src = blobUrl;
    return () => {
      if (player) {
        player.pause();
        player.removeAttribute("src");
        player.load();
      }
    };
  }, [blobUrl]);
  useEffect(() => {
    if (stop) video.current?.pause();
    else void video.current?.play().catch(() => {});
  }, [blobUrl, stop]);
  useEffect(() => {
    if (!viewersOpen) return;
    let live = true;
    void storiesApi
      .viewers(storyId)
      .then((items) => {
        if (live) setViewers(items);
      })
      .catch((failure: Error) => {
        if (live) setError(failure.message);
      });
    return () => {
      live = false;
    };
  }, [storyId, viewersOpen, story?.view_count]);
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (
        event.key !== "Escape" &&
        (event.target instanceof HTMLInputElement ||
          (event.target instanceof HTMLButtonElement && event.key === " "))
      )
        return;
      if (!["ArrowLeft", "ArrowRight", " ", "Escape"].includes(event.key))
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") close();
      else if (event.key === " ") setPaused((before) => !before);
      else move(event.key === "ArrowLeft" ? -1 : 1);
    }
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, []);

  async function send(text: string) {
    if (!story || sending || !text.trim()) return;
    setSending(true);
    setError("");
    try {
      const chat = await api.direct(group.author.id);
      const envelope = await encryptMessage(
        user.id,
        chat.id,
        [group.author.id],
        {
          text: text.trim(),
          storySnippet: (story.text_content ?? "").slice(0, 120),
        },
      );
      const message = await storiesApi.reply(story.id, chat.id, envelope);
      const state = useChatStore.getState();
      state.updateConversation(await presentConversation(chat, user.id));
      state.addMessage(await presentMessage(message, user.id));
      state.setToast("Private reply sent.");
      setReply("");
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSending(false);
    }
  }
  async function remove() {
    if (sending) return;
    setSending(true);
    try {
      await storiesApi.delete(storyId);
      onRefresh();
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
      setSending(false);
    }
  }
  if (!story) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Story viewer"
      className="fixed inset-0 z-[105] grid place-items-center bg-[#111113] p-5 text-white"
    >
      <button
        autoFocus
        className="absolute right-5 top-5 grid size-10 place-items-center rounded-full bg-white/10"
        aria-label="Close story"
        onClick={onClose}
      >
        <X />
      </button>
      <div className="relative flex h-[min(88vh,780px)] w-full max-w-[480px] flex-col overflow-hidden rounded-2xl bg-[#212125] shadow-2xl">
        <div className="absolute inset-x-0 top-0 z-10 space-y-2 bg-gradient-to-b from-black/75 to-transparent p-3">
          <div className="flex gap-1">
            {group.stories.map((item, position) => (
              <div
                key={item.id}
                className="h-1 flex-1 overflow-hidden rounded bg-white/35"
              >
                <div
                  className="h-full bg-white"
                  style={{
                    width:
                      (position < index
                        ? 100
                        : position === index
                          ? progress * 100
                          : 0) + "%",
                  }}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 text-sm font-medium">
            <Avatar user={group.author} size={30} />
            {isOwn ? "My Story" : group.author.display_name}
            <button
              className="ml-auto p-1"
              aria-label={paused ? "Resume story" : "Pause story"}
              onClick={() => setPaused(!paused)}
            >
              {paused ? <Play size={20} /> : <Pause size={20} />}
            </button>
          </div>
        </div>
        <div
          className="relative flex min-h-0 flex-1 items-center justify-center"
          style={
            story.story_type === "text"
              ? {
                  background:
                    storyBackgrounds[story.background_style ?? "signal-blue"],
                }
              : undefined
          }
          onPointerDown={(event) => {
            down.current = performance.now();
            setHeld(true);
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerCancel={() => setHeld(false)}
          onPointerUp={(event) => {
            setHeld(false);
            if (performance.now() - down.current > 250) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            advance(event.clientX < bounds.left + bounds.width * 0.3 ? -1 : 1);
          }}
        >
          {story.story_type === "text" ? (
            <p
              className={`max-h-[75%] overflow-auto whitespace-pre-wrap break-words px-8 text-center text-3xl ${storyFonts[story.font_style]}`}
            >
              {story.text_content}
            </p>
          ) : story.story_type === "video" && blobUrl ? (
            <video
              ref={video}
              playsInline
              className="max-h-full w-full object-contain"
              onEnded={() => advance(1)}
              onTimeUpdate={(event) => {
                const { currentTime, duration } = event.currentTarget;
                if (Number.isFinite(duration) && duration > 0)
                  setProgress(currentTime / duration);
              }}
              onError={() => setError("This video could not be played.")}
            />
          ) : blobUrl ? (
            <img
              src={blobUrl}
              alt={story.text_content ?? "Story photo"}
              className="max-h-full w-full object-contain"
            />
          ) : (
            <p className="text-sm text-white/70">
              {loading ? "Loading media…" : (mediaError ?? "Media unavailable")}
            </p>
          )}
          {story.story_type !== "text" && story.text_content && (
            <p className="absolute inset-x-5 bottom-4 rounded-xl bg-black/60 p-3 text-center text-sm">
              {story.text_content}
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="px-3 py-2 text-sm text-red-300">
            {error}
          </p>
        )}
        <div className="flex shrink-0 items-center gap-3 p-3">
          <button
            aria-label="Previous story"
            disabled={index === 0}
            className="disabled:opacity-30"
            onClick={() => advance(-1)}
          >
            <ChevronLeft />
          </button>
          {isOwn ? (
            <>
              <button
                className="flex flex-1 items-center justify-center gap-2 text-sm"
                onClick={() => setViewersOpen(!viewersOpen)}
              >
                <Eye size={18} /> Viewed by {story.view_count ?? 0}
              </button>
              <button
                aria-label="Delete story"
                onClick={() => setConfirmDelete(!confirmDelete)}
              >
                <Trash2 size={18} />
              </button>
            </>
          ) : (
            <form
              className="flex flex-1 flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void send(reply);
              }}
            >
              <input
                aria-label={`Reply privately to ${group.author.display_name}`}
                placeholder={`Reply privately to ${group.author.display_name}…`}
                className="min-w-32 flex-1 rounded-full bg-white/10 px-3 py-1.5 text-sm"
                maxLength={4000}
                value={reply}
                onFocus={() => setEditing(true)}
                onBlur={() => setEditing(false)}
                onChange={(event) => setReply(event.target.value)}
              />
              {["❤️", "😂", "👏"].map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`Reply with ${emoji}`}
                  disabled={sending}
                  onClick={() => void send(emoji)}
                >
                  {emoji}
                </button>
              ))}
              <button
                className="text-sm text-blue-300"
                disabled={sending || !reply.trim()}
              >
                Send
              </button>
            </form>
          )}
          <button aria-label="Next story" onClick={() => advance(1)}>
            <ChevronRight />
          </button>
        </div>
        {confirmDelete && (
          <div className="absolute inset-x-0 bottom-0 z-20 space-x-3 rounded-t-xl bg-[#29292d] p-4 text-sm">
            Delete this story?{" "}
            <button onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button
              className="text-red-300"
              disabled={sending}
              onClick={() => void remove()}
            >
              Delete story
            </button>
          </div>
        )}
        {viewersOpen && (
          <div className="absolute inset-x-0 bottom-0 z-20 max-h-64 overflow-auto rounded-t-2xl bg-[#29292d] p-4">
            <div className="mb-3 flex justify-between">
              <h2>Viewers</h2>
              <button
                onClick={() => setViewersOpen(false)}
                aria-label="Close viewers"
              >
                <X size={18} />
              </button>
            </div>
            {viewers.length ? (
              viewers.map(({ viewer, viewed_at }) => (
                <div
                  className="flex items-center gap-2 py-1 text-sm"
                  key={viewer.id}
                >
                  <Avatar user={viewer} size={28} /> {viewer.display_name}
                  <time className="ml-auto text-white/65" dateTime={viewed_at}>
                    {new Date(viewed_at).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                </div>
              ))
            ) : (
              <p className="text-sm text-white/65">No views yet.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
