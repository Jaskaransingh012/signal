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

export function callIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    {
      urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"],
    },
  ];
  const urls = process.env.NEXT_PUBLIC_TURN_URL;
  const username = process.env.NEXT_PUBLIC_TURN_USERNAME;
  const credential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL;
  if (urls && username && credential)
    servers.push({ urls, username, credential });
  return servers;
}

export function groupCallLabel(status: CallStatus) {
  if (status === "missed") return "Missed group voice call";
  if (status === "canceled") return "Canceled group voice call";
  return "Group voice call";
}
