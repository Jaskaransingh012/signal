import type {
  CallDirection,
  CallMessage,
  CallStatus,
  CallType,
} from "@/types/calls";
import { api } from "@/lib/api";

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

export function callLabel(
  status: CallStatus,
  direction: CallDirection,
  type: CallType = "voice",
) {
  switch (status) {
    case "completed":
      return direction === "outgoing"
        ? `Outgoing ${type} call`
        : `Incoming ${type} call`;
    case "missed":
      return `Missed ${type} call`;
    case "declined":
      return `Declined ${type} call`;
    case "canceled":
      return `Canceled ${type} call`;
    case "busy":
      return "Busy";
  }
}

export async function callIceServers(): Promise<RTCIceServer[]> {
  try {
    return (await api.iceServers()).iceServers;
  } catch {
    return [
      {
        urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"],
      },
    ];
  }
}

export function groupCallLabel(status: CallStatus, type: CallType = "voice") {
  if (status === "missed") return `Missed group ${type} call`;
  if (status === "canceled") return `Canceled group ${type} call`;
  return `Group ${type} call`;
}
