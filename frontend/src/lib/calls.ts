import type { CallDirection, CallMessage, CallStatus } from "@/types/calls";

export function callMetadata(content: string): CallMessage | null {
  try {
    const value = JSON.parse(content) as CallMessage;
    return value && typeof value.call_id === "string" ? value : null;
  } catch {
    return null;
  }
}

export const callClock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

export const callDuration = (seconds: number) =>
  [
    Math.floor(seconds / 60) ? `${Math.floor(seconds / 60)}m` : "",
    `${seconds % 60}s`,
  ]
    .filter(Boolean)
    .join(" ");

export function callLabel(status: CallStatus, direction: CallDirection) {
  switch (status) {
    case "completed":
      return direction === "outgoing"
        ? "Outgoing voice call"
        : "Incoming voice call";
    case "missed":
      return "Missed voice call";
    case "declined":
      return "Declined voice call";
    case "canceled":
      return "Canceled voice call";
    case "busy":
      return "Busy";
  }
}
