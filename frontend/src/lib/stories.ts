import { request } from "@/lib/api";
import type { Envelope } from "@/lib/crypto/e2ee";
import type { Message, User } from "@/types";

export const storyBackgrounds = {
  "signal-blue": "linear-gradient(145deg,#2C6BED,#172977)",
  sunset: "linear-gradient(145deg,#e35652,#9a315f)",
  emerald: "linear-gradient(145deg,#109e76,#074e41)",
  midnight: "linear-gradient(145deg,#414479,#141827)",
  amber: "linear-gradient(145deg,#bd7318,#7b3912)",
  berry: "linear-gradient(145deg,#984fc8,#632568)",
} as const;

export type StoryType = "text" | "image" | "video";
export type StoryBackground = keyof typeof storyBackgrounds;
export type StoryFont = "sans" | "serif" | "mono";
export type StoryPrivacy = "contacts" | "except" | "only";
export type Story = {
  id: string;
  author_id: string;
  story_type: StoryType;
  text_content: string | null;
  background_style: StoryBackground | null;
  font_style: StoryFont;
  created_at: string;
  expires_at: string;
  media_url: string | null;
  mime_type: string | null;
  is_viewed: boolean;
  view_count?: number;
};
export type StoryGroup = { author: User; stories: Story[] };
export type StoryFeed = { my_stories: Story[]; contact_stories: StoryGroup[] };
export type StoryViewer = { viewer: User; viewed_at: string };

type Item = {
  story_type: StoryType;
  text_content: string;
  background_style: StoryBackground;
  font_style: StoryFont;
  privacy_mode: StoryPrivacy;
  target_user_ids: string[];
};

export const storyFonts: Record<StoryFont, string> = {
  sans: "font-sans",
  serif: "font-serif",
  mono: "font-mono",
};
const path = (id: string) => "/api/stories/" + encodeURIComponent(id);
export const storiesApi = {
  feed: () => request<StoryFeed>("/api/stories/feed"),
  create: (item: Item, file?: File) => {
    if (!file)
      return request<Story>("/api/stories", {
        method: "POST",
        body: JSON.stringify(item),
      });
    const form = new FormData();
    for (const [key, value] of Object.entries(item))
      form.set(key, typeof value === "string" ? value : JSON.stringify(value));
    form.set("file", file);
    return request<Story>("/api/stories", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(120000),
    });
  },
  view: (id: string) =>
    request<{ viewed: boolean }>(path(id) + "/view", { method: "POST" }),
  viewers: (id: string) => request<StoryViewer[]>(path(id) + "/viewers"),
  delete: (id: string) =>
    request<{ deleted: boolean }>(path(id), { method: "DELETE" }),
  reply: (
    id: string,
    chat: string,
    reply: {
      content: string;
      is_encrypted: true;
      encryption_metadata: Envelope;
    },
  ) =>
    request<Message>(path(id) + "/reply", {
      method: "POST",
      body: JSON.stringify({
        ...reply,
        conversation_id: chat,
        client_temp_id: crypto.randomUUID(),
      }),
    }),
};
