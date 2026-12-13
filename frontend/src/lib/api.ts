import type { Envelope } from "@/lib/crypto/e2ee";
import type { ActiveGroupCall, CallHistoryItem } from "@/types/calls";
import type {
  Conversation,
  GroupMemberInput,
  GroupMemberResult,
  GroupRole,
  Message,
  User,
} from "@/types";
import { useAuthStore, savedSession, type Tokens } from "@/store/useAuthStore";
import { API_URL } from "./env";
export { API_URL } from "./env";
export type Device = {
  id: string;
  user_agent: string;
  ip_address: string;
  created_at: string;
  last_used_at: string;
  current: boolean;
};
export type LoginResult =
  | Tokens
  | { requires_pin: true; pin_challenge_token: string }
  | { requires_profile: true; profile_token: string };

export type DemoDeviceChallenge = {
  requires_device_proof: true;
  device_challenge: string;
  user_id: string;
};

export type DemoPINChallenge = {
  requires_demo_pin: true;
  demo_pin_challenge: string;
};

const auth = useAuthStore.getState;
const post = (data: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(data),
});
export const send = (
  path: string,
  options: RequestInit,
  access?: string | null,
) =>
  fetch(API_URL + path, {
    ...options,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: options.signal ?? AbortSignal.timeout(30000),
    headers: {
      ...(options.body && !(options.body instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {}),
      ...options.headers,
      ...(access ? { Authorization: "Bearer " + access } : {}),
    },
  });
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}
async function read<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const wait = response.headers.get("Retry-After");
    const detail = body?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : typeof detail?.message === "string"
          ? detail.message
          : `Request failed (HTTP ${response.status})`;
    throw new ApiError(
      message +
        (typeof detail?.remaining_attempts === "number" &&
        detail.remaining_attempts > 0
          ? ` ${detail.remaining_attempts} attempts remaining.`
          : "") +
        (wait && !message.includes("seconds")
          ? " Try again in " + wait + " seconds."
          : ""),
      response.status,
    );
  }
  if (!body) throw new Error("Invalid server response");
  return body;
}
function publicRequest<T>(path: string, data?: unknown) {
  return send("/api/auth/" + path, data ? post(data) : {}).then(read<T>);
}

// One rotation per tab. The browser lock also serializes tabs sharing this origin.
let pending: { session: string; promise: Promise<void> } | null = null;
function rotate(session: string) {
  if (pending?.session === session) return pending.promise;
  const run = async () => {
    const saved = savedSession();
    if (!saved || saved.id !== session || auth().session !== session)
      throw new Error("Session changed");
    const result = await publicRequest<Tokens>("refresh", {
      refresh_token: saved.refresh,
    });
    if (auth().session !== session || savedSession()?.id !== session)
      throw new Error("Session changed");
    auth().accept(result, session);
  };
  const serialized = async () => {
    if (navigator.locks)
      await navigator.locks.request("messenger-refresh", run);
    else await run();
  };
  const promise = serialized()
    .catch((e) => {
      if (auth().session === session) auth().clear(true);
      throw e;
    })
    .finally(() => {
      if (pending?.promise === promise) pending = null;
    });
  pending = { session, promise };
  return promise;
}
export async function hydrate() {
  const saved = savedSession();
  if (!saved || auth().access) return;
  useAuthStore.setState({ session: saved.id });
  await rotate(saved.id);
}
export async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const { access, session } = auth();
  if (!session || !access) throw new Error("Sign in required");
  let response = await send(path, options, access);
  if (response.status === 401 && session === auth().session) {
    // A late 401 for an old JWT may arrive after the shared promise has finished.
    if (auth().access === access) await rotate(session);
    if (auth().session !== session) throw new Error("Session changed");
    response = await send(path, options, auth().access);
    if (response.status === 401 && auth().session === session)
      auth().clear(true);
  }
  const result = await read<T>(response);
  if (auth().session !== session) throw new Error("Session changed");
  return result;
}
export async function mediaBlob(path: string): Promise<Blob> {
  const { access, session } = auth();
  if (!session || !access) throw new Error("Sign in required");
  const init: RequestInit = { signal: AbortSignal.timeout(60000) };
  let response = await send(path, init, access);
  if (response.status === 401 && session === auth().session) {
    if (auth().access === access) await rotate(session);
    if (auth().session !== session) throw new Error("Session changed");
    response = await send(path, init, auth().access);
    if (response.status === 401 && auth().session === session)
      auth().clear(true);
  }
  if (!response.ok)
    throw new Error(`Could not load attachment (HTTP ${response.status})`);
  const mimeType = response.headers.get("Content-Type") ?? "";
  const buf = await response.arrayBuffer();
  if (session !== auth().session) throw new Error("Session changed");
  return new Blob([buf], { type: mimeType });
}
export const api = {
  openRealtime: (id: string, signal: AbortSignal) =>
    request<{ cursor: number }>(`/api/realtime/connections/${id}`, {
      method: "POST",
      signal,
    }),
  closeRealtime: (id: string) => {
    const { access } = auth();
    if (access)
      void send(
        `/api/realtime/connections/${id}`,
        {
          method: "DELETE",
          keepalive: true,
        },
        access,
      ).catch(() => {});
  },
  pollRealtime: (id: string, cursor: number, signal: AbortSignal) =>
    request<{
      events: Record<string, unknown>[];
      cursor: number;
      more: boolean;
    }>(`/api/realtime/connections/${id}?cursor=${cursor}`, { signal }),
  sendRealtime: (
    id: string,
    event: Record<string, unknown>,
    signal: AbortSignal,
  ) =>
    request<{ ok: boolean }>(`/api/realtime/connections/${id}/events`, {
      ...post(event),
      signal,
    }),
  iceServers: () =>
    request<{ iceServers: RTCIceServer[] }>("/api/calls/ice-servers", {
      signal: AbortSignal.timeout(4000),
    }),
  calls: () => request<CallHistoryItem[]>("/api/calls"),
  activeCall: (conversationId: string, signal?: AbortSignal) =>
    request<{ active_call: ActiveGroupCall | null }>(
      `/api/conversations/${conversationId}/active-call`,
      { signal },
    ),
  upload: (
    id: string,
    file: File,
    attachment_type: "image" | "file" | "voice",
    content: string,
    client_temp_id: string,
    duration_ms?: number,
    waveform?: number[],
    replyTo?: string | null,
    envelope?: Envelope,
  ) => {
    const form = new FormData();
    form.set("file", file);
    form.set("attachment_type", attachment_type);
    form.set("content", content);
    if (envelope) form.set("encryption_metadata", JSON.stringify(envelope));
    form.set("client_temp_id", client_temp_id);
    if (duration_ms !== undefined) form.set("duration_ms", String(duration_ms));
    if (waveform) form.set("waveform", JSON.stringify(waveform));
    if (replyTo) form.set("reply_to_message_id", replyTo);
    return request<Message>(`/api/conversations/${id}/messages/media`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(120000),
    });
  },
  requestDemoOtp: (phone_number: string) =>
    publicRequest<{ requires_profile: boolean; pin_available?: boolean }>(
      "demo-otp/request",
      {
        phone_number,
      },
    ),
  demoOtp: (phone_number: string, code: string) =>
    publicRequest<LoginResult | DemoDeviceChallenge | DemoPINChallenge>(
      "demo-otp",
      {
        phone_number,
        code,
      },
    ),
  verifyDemoDevice: (challenge: string, signature: string) =>
    publicRequest<LoginResult>("demo-device", { challenge, signature }),
  verifyDemoPIN: (challenge: string, pin: string) =>
    publicRequest<LoginResult>("demo-pin", { challenge, pin }),
  otp: (identifier: string, mode?: "login" | "register") =>
    publicRequest<{ expires_in_seconds: number; message: string }>(
      "request-otp",
      {
        identifier,
        mode,
      },
    ),
  verify: (identifier: string, code: string) =>
    publicRequest<LoginResult>("verify-otp", { identifier, code }),
  password: (register: boolean, data: FormData) =>
    publicRequest<LoginResult>(
      register ? "register" : "login",
      Object.fromEntries(data),
    ),
  verifyPin: (pin_challenge_token: string, pin: string) =>
    publicRequest<Tokens>("verify-pin", { pin_challenge_token, pin }),
  complete: (
    profile_token: string,
    display_name: string,
    avatar_color: string,
    username: string,
  ) =>
    publicRequest<Tokens>("complete-profile", {
      profile_token,
      display_name,
      avatar_color,
      username,
    }),
  setPin: (pin: string, current_pin?: string) =>
    request<{ has_pin: boolean; user: User }>(
      "/api/auth/pin",
      post({ pin, current_pin }),
    ).then(({ user }) => user),
  removePin: (current_pin: string) =>
    request<User>("/api/auth/pin", {
      ...post({ current_pin }),
      method: "DELETE",
    }),
  devices: () => request<Device[]>("/api/auth/sessions"),
  revoke: (id: string) =>
    request("/api/auth/sessions/" + encodeURIComponent(id), {
      method: "DELETE",
    }),
  ticket: () =>
    request<{ ticket: string }>("/api/auth/ws-ticket", { method: "POST" }),
  logout: (all = false) =>
    request(all ? "/api/auth/logout-all" : "/api/auth/logout", {
      method: "POST",
    }),
  me: () => request<User>("/api/auth/me"),
  profile: (data: Partial<User>) =>
    request<User>("/api/auth/me", {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  conversations: () => request<Conversation[]>("/api/conversations"),
  setDisappearingTimer: (id: string, timer_seconds: number | null) =>
    request<{ disappearing_timer_seconds: number | null }>(
      `/api/conversations/${id}/disappearing-timer`,
      { method: "PATCH", body: JSON.stringify({ timer_seconds }) },
    ),
  messages: (id: string, before?: string) =>
    request<Message[]>(
      `/api/conversations/${id}/messages${before ? "?before=" + encodeURIComponent(before) : ""}`,
    ),
  read: (id: string) =>
    request<{ updated: number }>(`/api/conversations/${id}/read`, {
      method: "POST",
    }),
  contacts: () => request<User[]>("/api/contacts"),
  searchUsers: (q: string, signal?: AbortSignal) =>
    request<User[]>(`/api/users/search?q=${encodeURIComponent(q)}`, { signal }),
  addContact: (
    contact:
      string | { user_id?: string; identifier?: string; nickname?: string },
  ) =>
    request<User>("/api/contacts", {
      method: "POST",
      body: JSON.stringify(
        typeof contact === "string" ? { user_id: contact } : contact,
      ),
    }),
  direct: (user_id: string) =>
    request<Conversation>("/api/conversations/direct", {
      method: "POST",
      body: JSON.stringify({ user_id }),
    }),
  group: (name: string, member_ids: string[]) =>
    request<Conversation>("/api/conversations/group", {
      method: "POST",
      body: JSON.stringify({ name, member_ids }),
    }),
  addMember: (id: string, members: GroupMemberInput | string) =>
    request<GroupMemberResult>(`/api/conversations/${id}/members`, {
      method: "POST",
      body: JSON.stringify(
        typeof members === "string" ? { user_id: members } : members,
      ),
    }),
  setMemberRole: (id: string, user_id: string, role: GroupRole) =>
    request<Conversation>(`/api/conversations/${id}/members/${user_id}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),
  removeMember: (id: string, user_id: string) =>
    request<Conversation>(`/api/conversations/${id}/members/${user_id}`, {
      method: "DELETE",
    }),
};
