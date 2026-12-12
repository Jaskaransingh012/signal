import { validateApiOrigin } from "./envValidation.mjs";

export const API_URL = validateApiOrigin(
  process.env.NEXT_PUBLIC_API_URL,
  process.env.NODE_ENV === "production",
);

export function socketUrl(pageOrigin: string) {
  const url = new URL("/ws", API_URL || pageOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url;
}
