import { create } from "zustand";
import type { User } from "@/types";

export type Tokens = {
  user: User;
  access_token: string;
  refresh_token: string;
};
export const storageKey = "messenger.session.v2";
export function savedSession(): { id: string; refresh: string } | null {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    return typeof data?.id === "string" && typeof data?.refresh === "string"
      ? data
      : null;
  } catch {
    return null;
  }
}
type State = {
  expired: boolean;
  signingOut: boolean;
  user: User | null;
  access: string | null;
  session: string | null;
  setUser: (user: User | null) => void;
  accept: (result: Tokens, id?: string) => void;
  clear: (expired?: boolean) => void;
};
export const useAuthStore = create<State>((set, get) => ({
  expired: false,
  signingOut: false,
  user: null,
  access: null,
  session: null,
  setUser: (user) => set({ user }),
  accept: (result, id = crypto.randomUUID() as string) => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ id, refresh: result.refresh_token }),
    );
    set({
      expired: false,
      user: result.user,
      access: result.access_token,
      session: id,
    });
    if (location.pathname === "/login" && !result.user.requires_pin_setup)
      history.replaceState(null, "", "/");
  },
  clear: (expired = false) => {
    const current = get().session;
    if (current && savedSession()?.id === current)
      localStorage.removeItem(storageKey);
    set({
      expired,
      signingOut: false,
      user: null,
      access: null,
      session: null,
    });
    window.dispatchEvent(new Event("auth-cleared"));
    if (expired) history.replaceState(null, "", "/login");
  },
}));
