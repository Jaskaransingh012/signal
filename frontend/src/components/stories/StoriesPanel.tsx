"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import type { User } from "@/types";
import { forgetAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { storiesApi, type StoryFeed, type StoryGroup } from "@/lib/stories";
import { Avatar } from "../Avatar";
import { CreateStoryModal } from "./CreateStoryModal";
import { StoryViewerModal } from "./StoryViewerModal";

const empty: StoryFeed = { my_stories: [], contact_stories: [] };
const unseen = (group: StoryGroup) =>
  group.stories.some((item) => !item.is_viewed);
const active = (group: StoryGroup) => ({
  ...group,
  stories: group.stories.filter(
    (item) => Date.parse(item.expires_at) > Date.now(),
  ),
});

export function StoriesPanel({
  user,
  visible,
  onUnread,
}: {
  user: User;
  visible: boolean;
  onUnread: (value: boolean) => void;
}) {
  const [feed, setFeed] = useState(empty);
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<{ author: string; story: string }>();
  const [error, setError] = useState("");
  const [revision, revise] = useState(0);
  const refresh = () => revise((value) => value + 1);
  const own = active({ author: user, stories: feed.my_stories });
  const groups = feed.contact_stories
    .map(active)
    .filter((group) => group.stories.length);
  const selection = [own, ...groups].find(
    (group) => group.author.id === viewing?.author,
  );
  useEffect(() => {
    let live = true;
    void storiesApi
      .feed()
      .then((result) => {
        if (!live) return;
        setFeed(result);
        setError("");
        onUnread(result.contact_stories.map(active).some(unseen));
      })
      .catch((failure: Error) => {
        if (live) setError(failure.message);
      });
    return () => {
      live = false;
    };
  }, [revision, user.id, onUnread]);
  useEffect(() => {
    const receive = (event: Event) => {
      const data = (event as CustomEvent<{ type: string; story_id?: string }>)
        .detail;
      if (
        data.story_id &&
        ["story:expired", "story:deleted"].includes(data.type)
      )
        forgetAuthenticatedMedia("/api/stories/" + data.story_id + "/media");
      revise((value) => value + 1);
    };
    const interval = setInterval(() => revise((value) => value + 1), 30000);
    window.addEventListener("signal-story-event", receive);
    return () => {
      clearInterval(interval);
      window.removeEventListener("signal-story-event", receive);
    };
  }, []);
  useEffect(() => {
    const items = [
      ...feed.my_stories,
      ...feed.contact_stories.flatMap((group) => group.stories),
    ];
    const deadline = Math.min(
      ...items
        .map((item) => Date.parse(item.expires_at))
        .filter((time) => time > Date.now()),
    );
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () => {
        for (const item of items)
          if (item.media_url && Date.parse(item.expires_at) <= Date.now())
            forgetAuthenticatedMedia(item.media_url);
        revise((value) => value + 1);
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [feed]);
  if (!visible) return null;
  function open(group: StoryGroup) {
    const story =
      group.stories.find((item) => !item.is_viewed) ?? group.stories[0];
    if (story) setViewing({ author: group.author.id, story: story.id });
  }
  return (
    <aside
      className="w-[340px] shrink-0 overflow-y-auto border-r border-[#e2e2e2] bg-white p-4"
      aria-label="Stories"
    >
      <header className="mb-5 flex items-center justify-between">
        <h1 className="text-xl font-bold">Stories</h1>
        <button
          className="grid size-9 place-items-center rounded-full bg-[#edf3ff] text-[#2C6BED]"
          aria-label="Add story"
          onClick={() => setCreating(true)}
        >
          <Plus size={20} />
        </button>
      </header>
      <button
        className="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-neutral-100"
        onClick={() => (own.stories.length ? open(own) : setCreating(true))}
      >
        <span
          className={`rounded-full p-0.5 ${own.stories.length ? "ring-2 ring-[#2C6BED]" : ""}`}
        >
          <Avatar user={user} size={42} />
        </span>
        <span>
          <strong className="block text-sm">My Story</strong>
          <small className="text-[#626262]">
            {own.stories.length
              ? `${own.stories.reduce((sum, story) => sum + (story.view_count ?? 0), 0)} views`
              : "+ Add to your story"}
          </small>
        </span>
      </button>
      {error && (
        <p role="alert" className="p-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {[true, false].map((showUnseen) => {
        const list = groups.filter((group) => unseen(group) === showUnseen);
        return list.length ? (
          <section key={String(showUnseen)} className="mt-5">
            <h2 className="mb-2 px-2 text-sm font-semibold text-[#626262]">
              {showUnseen ? "Recent Updates" : "Viewed Updates"}
            </h2>
            {list.map((group) => (
              <button
                key={group.author.id}
                onClick={() => open(group)}
                className="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-neutral-100"
              >
                <span
                  className={`rounded-full p-0.5 ring-2 ${showUnseen ? "ring-[#2C6BED]" : "ring-neutral-300"}`}
                >
                  <Avatar user={group.author} size={42} />
                </span>
                <span className="truncate text-sm font-semibold">
                  {group.author.display_name}
                </span>
              </button>
            ))}
          </section>
        ) : null;
      })}
      {!groups.length && !error && (
        <p className="mt-4 px-2 text-sm text-[#626262]">
          Your connections’ stories will appear here.
        </p>
      )}
      {creating && (
        <CreateStoryModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            refresh();
          }}
        />
      )}
      {selection &&
        viewing &&
        selection.stories.some((item) => item.id === viewing.story) && (
          <StoryViewerModal
            key={viewing.story}
            group={selection}
            storyId={viewing.story}
            user={user}
            onMove={(story) =>
              setViewing({ author: selection.author.id, story })
            }
            onClose={() => setViewing(undefined)}
            onRefresh={refresh}
          />
        )}
    </aside>
  );
}
