"use client";

import { useEffect, useRef } from "react";

export function GroupRemoteAudio({
  userId,
  stream,
  players,
  onBlocked,
}: {
  userId: string;
  stream: MediaStream;
  players: { current: Map<string, HTMLAudioElement> };
  onBlocked: () => void;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    const registry = players.current;
    let current = true;
    registry.set(userId, audio);
    audio.srcObject = stream;
    void audio.play().catch(() => {
      if (current) onBlocked();
    });
    return () => {
      current = false;
      audio.pause();
      audio.srcObject = null;
      if (registry.get(userId) === audio) registry.delete(userId);
    };
  }, [userId, players, stream, onBlocked]);
  return <audio ref={ref} autoPlay playsInline data-group-peer={userId} />;
}
