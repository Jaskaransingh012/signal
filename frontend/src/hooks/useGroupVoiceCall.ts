"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createCallAudio } from "@/lib/callAudio";
import { callIceServers } from "@/lib/calls";
import {
  answerCamera,
  cameraTrack,
  captureCallMedia,
  enableCamera,
  offerCamera,
} from "@/lib/callMedia";
import { useAuthStore } from "@/store/useAuthStore";
import { useCallStore } from "@/store/useCallStore";
import { useChatStore } from "@/store/useChatStore";
import type {
  ActiveGroupCall,
  ActiveGroupCallSummary,
  CallType,
  GroupCallSignal,
  GroupParticipant,
  GroupParticipantView,
  GroupRelay,
} from "@/types/calls";

type Transport = (event: Record<string, unknown>) => boolean;
type Meter = ReturnType<typeof createCallAudio<string>>;
type MeshPeer = {
  participant: GroupParticipant;
  firstRevision: number;
  pc?: RTCPeerConnection;
  iceQueue: RTCIceCandidateInit[];
  remoteReady: boolean;
  settingRemote: boolean;
};
type MeshSession = {
  iceServers?: RTCIceServer[];
  requestId: string;
  conversationId: string;
  callType: CallType;
  unified: boolean;
  updatingCamera?: boolean;
  callId?: string;
  self?: GroupParticipant;
  local?: MediaStream;
  meter?: Meter;
  peers: Map<string, MeshPeer>;
  retired: Set<string>;
  pendingSignals: GroupRelay[];
  roster?: ActiveGroupCall;
  timer?: ReturnType<typeof setTimeout>;
};

const view = useCallStore.getState;
const patch = useCallStore.setState;
const toast = (message: string) => useChatStore.getState().setToast(message);

export function useGroupVoiceCall(send: Transport, directBusy: () => boolean) {
  const userId = useAuthStore((state) => state.user?.id);
  const session = useRef<MeshSession | null>(null);
  const ringtone = useRef<Meter | null>(null);
  const dismissed = useRef(new Map<string, string>());
  const players = useRef(new Map<string, HTMLAudioElement>());
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(
    () => new Map(),
  );
  const [remoteVideos, setRemoteVideos] = useState<Map<string, MediaStream>>(
    () => new Map(),
  );

  function stopRingtone() {
    ringtone.current?.close();
    ringtone.current = null;
  }

  function hidePrompt() {
    stopRingtone();
    patch({ groupPrompt: null });
  }

  function closePeer(call: MeshSession, peer: MeshPeer) {
    peer.iceQueue.length = 0;
    if (peer.pc) {
      peer.pc.onicecandidate = null;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.close();
    }
    call.meter?.unmonitor(peer.participant.participant_id);
  }

  function release() {
    const call = session.current;
    session.current = null;
    if (call) {
      clearTimeout(call.timer);
      for (const peer of call.peers.values()) closePeer(call, peer);
      call.peers.clear();
      call.pendingSignals.length = 0;
      call.local?.getTracks().forEach((track) => track.stop());
      call.meter?.close();
    }
    for (const player of players.current.values()) {
      player.pause();
      player.srcObject = null;
    }
    players.current.clear();
    setRemoteStreams(new Map());
    setRemoteVideos(new Map());
    patch({ groupSession: null, groupParticipants: {} });
    hidePrompt();
  }

  function leave(message?: string) {
    const call = session.current;
    if (call?.callId)
      send({
        type: call.unified ? "call:group_leave" : "group_call:leave",
        call_id: call.callId,
        participant_id: call.self?.participant_id,
      });
    release();
    if (message) toast(message);
  }

  function disconnected() {
    const wasInCall = session.current !== null;
    release();
    patch({ activeGroupCalls: {} });
    if (wasInCall) toast("Group call disconnected.");
  }

  useEffect(() => {
    const clear = () => {
      release();
      dismissed.current.clear();
      patch({ activeGroupCalls: {}, endedGroupCalls: {} });
    };
    const unload = () => leave();
    const unsubscribe = useCallStore.subscribe((state, previous) => {
      if (!state.groupPrompt && previous.groupPrompt) stopRingtone();
    });
    window.addEventListener("auth-cleared", clear);
    window.addEventListener("beforeunload", unload);
    return () => {
      unsubscribe();
      window.removeEventListener("auth-cleared", clear);
      window.removeEventListener("beforeunload", unload);
      clear();
    };
  }, [userId]);

  function updateParticipant(
    id: string,
    fields: Partial<
      Pick<GroupParticipantView, "connection_state" | "is_speaking">
    >,
  ) {
    const current = view().groupParticipants[id];
    if (current)
      patch({
        groupParticipants: {
          ...view().groupParticipants,
          [id]: { ...current, ...fields },
        },
      });
  }

  function monitor(
    call: MeshSession,
    participantId: string,
    stream: MediaStream,
  ) {
    try {
      call.meter?.monitor(participantId, stream);
    } catch {
      // Metering is optional.
    }
  }

  async function start(
    conversationId: string,
    name: string,
    room?: ActiveGroupCallSummary,
    callType: CallType = "voice",
  ) {
    if (directBusy() || session.current) {
      if (session.current?.conversationId === conversationId)
        patch((s) => ({
          groupSession: s.groupSession && {
            ...s.groupSession,
            minimized: false,
          },
        }));
      else toast("There is already a call in progress.");
      return;
    }
    if (useChatStore.getState().connection !== "connected") {
      toast("Reconnecting. Please try again.");
      return;
    }
    if (
      typeof RTCPeerConnection === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      toast("Group calls require a browser with microphone access.");
      return;
    }
    hidePrompt();
    const call: MeshSession = {
      requestId: crypto.randomUUID(),
      conversationId,
      callType: room?.call_type ?? callType,
      unified: (room?.call_type ?? callType) === "video",
      peers: new Map(),
      retired: new Set(),
      pendingSignals: [],
    };
    session.current = call;
    const ice = callIceServers();
    patch({
      groupSession: {
        conversationId,
        name,
        startedAt: null,
        minimized: false,
        muted: false,
        audioBlocked: false,
        callType: call.callType,
        isVideoOff: true,
        localVideo: null,
      },
    });
    try {
      call.meter = createCallAudio<string>((participantId, speaking) => {
        if (session.current !== call) return;
        const participant = Object.values(view().groupParticipants).find(
          (person) => person.participant_id === participantId,
        );
        if (participant)
          updateParticipant(participant.user_id, { is_speaking: speaking });
      });
      call.meter.resume();
    } catch {
      // The call can run without Web Audio metering.
    }
    try {
      const local = await captureCallMedia(call.callType, () => {
        if (session.current === call)
          toast("Camera unavailable — using audio only");
      });
      if (session.current !== call) {
        local.getTracks().forEach((track) => track.stop());
        return;
      }
      call.local = local;
      const track = local.getAudioTracks()[0];
      if (!track) throw new Error("No microphone track");
      track.onended = () => {
        if (session.current === call) leave("Microphone disconnected.");
      };
      const video = cameraTrack(local);
      updateGroupCamera(call, !video, false);
      watchCamera(call);
    } catch (error) {
      if (session.current === call) {
        release();
        toast(
          error instanceof DOMException && error.name === "NotAllowedError"
            ? "Microphone permission was denied."
            : "Could not access a microphone for this call.",
        );
      }
      return;
    }
    call.iceServers = await ice;
    if (session.current !== call) return;
    const sent = send({
      type: call.unified
        ? room
          ? "call:group_join"
          : "call:group_start"
        : room
          ? "group_call:join"
          : "group_call:start",
      conversation_id: conversationId,
      call_id: room?.call_id,
      request_id: call.requestId,
      call_type: call.callType,
      is_video_off: view().groupSession?.isVideoOff,
    });
    if (!sent) {
      release();
      return;
    }
    call.timer = setTimeout(() => {
      if (session.current === call) leave("Could not join the group call.");
    }, 12000);
  }

  function dismiss(room: ActiveGroupCallSummary) {
    dismissed.current.set(room.conversation_id, room.call_id);
    hidePrompt();
    send({ type: "group_call:decline", call_id: room.call_id });
  }

  function sendPeer(
    call: MeshSession,
    peer: MeshPeer,
    type: string,
    payload: Record<string, unknown>,
  ) {
    if (
      session.current !== call ||
      call.peers.get(peer.participant.user_id) !== peer
    )
      return;
    send({
      type: (call.unified ? "call:" : "group_call:") + type,
      call_id: call.callId,
      target_user_id: peer.participant.user_id,
      target_participant_id: peer.participant.participant_id,
      ...payload,
    });
  }

  function peerFor(
    call: MeshSession,
    participant: GroupParticipant,
    firstRevision: number,
  ): MeshPeer | null {
    if (call.retired.has(participant.participant_id)) return null;
    const peer = call.peers.get(participant.user_id);
    if (peer) {
      if (peer.participant.participant_id === participant.participant_id)
        return peer;
      if (peer.participant.joined_at >= participant.joined_at) return null;
      retirePeer(call, peer);
      removeRemote([participant.user_id]);
    }
    const entry: MeshPeer = {
      participant,
      firstRevision,
      iceQueue: [],
      remoteReady: false,
      settingRemote: false,
    };
    call.peers.set(participant.user_id, entry);
    return entry;
  }

  function retirePeer(call: MeshSession, peer: MeshPeer) {
    call.retired.add(peer.participant.participant_id);
    closePeer(call, peer);
    call.peers.delete(peer.participant.user_id);
  }

  function removeRemote(users: string[]) {
    const remove = (streams: Map<string, MediaStream>) => {
      const remaining = new Map(streams);
      users.forEach((id) => remaining.delete(id));
      return remaining;
    };
    setRemoteStreams(remove);
    setRemoteVideos(remove);
  }

  function connectPeer(call: MeshSession, peer: MeshPeer) {
    if (peer.pc) return peer.pc;
    const pc = new RTCPeerConnection({ iceServers: call.iceServers });
    const user = peer.participant.user_id;
    const isCurrent = () =>
      session.current === call && call.peers.get(user) === peer;
    peer.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate?.candidate)
        sendPeer(call, peer, "ice", { candidate: candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (isCurrent())
        updateParticipant(user, { connection_state: pc.connectionState });
    };
    pc.ontrack = ({ track }) => {
      if (!isCurrent()) return;
      const stream = new MediaStream([track]);
      if (track.kind === "video") {
        setRemoteVideos((previous) => new Map(previous).set(user, stream));
        return;
      }
      monitor(call, peer.participant.participant_id, stream);
      setRemoteStreams((previous) => new Map(previous).set(user, stream));
    };
    if (call.local) {
      for (const track of call.local.getAudioTracks())
        pc.addTrack(track, call.local);
    }
    updateParticipant(user, { connection_state: "connecting" });
    return pc;
  }

  function failedPeer(call: MeshSession, peer: MeshPeer) {
    if (
      session.current !== call ||
      call.peers.get(peer.participant.user_id) !== peer
    )
      return;
    closePeer(call, peer);
    removeRemote([peer.participant.user_id]);
    updateParticipant(peer.participant.user_id, {
      connection_state: "failed",
      is_speaking: false,
    });
  }

  async function offer(call: MeshSession, participant: GroupParticipant) {
    const peer = peerFor(call, participant, call.roster?.revision ?? 0);
    if (!peer || peer.pc || session.current !== call) return;
    try {
      const pc = connectPeer(call, peer);
      if (call.callType === "video") offerCamera(pc, call.local);
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.localDescription)
        sendPeer(call, peer, "offer", { sdp: pc.localDescription.sdp });
    } catch {
      failedPeer(call, peer);
    }
  }

  async function addIce(pc: RTCPeerConnection, candidate: RTCIceCandidateInit) {
    try {
      await pc.addIceCandidate(candidate);
    } catch {
      // A candidate can become obsolete while a participant is leaving.
    }
  }

  async function relay(call: MeshSession, event: GroupRelay) {
    if (
      event.call_id !== call.callId ||
      event.target_participant_id !== call.self?.participant_id
    )
      return;
    const peer = peerFor(call, event.from_participant, event.room_revision);
    if (!peer) return;
    if (event.type === "group_call:ice") {
      if (peer.pc && peer.remoteReady) await addIce(peer.pc, event.candidate);
      else if (peer.iceQueue.length < 256) peer.iceQueue.push(event.candidate);
      return;
    }
    if (peer.settingRemote || peer.remoteReady) return;
    const isOffer = event.type === "group_call:offer";
    if (!isOffer && peer.pc?.signalingState !== "have-local-offer") return;
    peer.settingRemote = true;
    try {
      const pc = connectPeer(call, peer);
      await pc.setRemoteDescription({
        type: isOffer ? "offer" : "answer",
        sdp: event.sdp,
      });
      while (
        peer.iceQueue.length &&
        session.current === call &&
        call.peers.get(event.from_user_id) === peer
      ) {
        const candidate = peer.iceQueue.shift();
        if (candidate) await addIce(pc, candidate);
      }
      peer.remoteReady = true;
      if (
        isOffer &&
        session.current === call &&
        call.peers.get(event.from_user_id) === peer
      ) {
        if (call.callType === "video") await answerCamera(pc, call.local);
        if (
          session.current !== call ||
          call.peers.get(event.from_user_id) !== peer
        )
          return;
        await pc.setLocalDescription(await pc.createAnswer());
        if (pc.localDescription)
          sendPeer(call, peer, "answer", { sdp: pc.localDescription.sdp });
      }
    } catch {
      failedPeer(call, peer);
    } finally {
      peer.settingRemote = false;
    }
  }

  function roster(call: MeshSession, snapshot: ActiveGroupCall) {
    const latest = call.roster;
    if (
      latest?.call_id === snapshot.call_id &&
      latest.revision > snapshot.revision
    )
      return;
    call.roster = snapshot;
    if (!call.self || call.callId !== snapshot.call_id) return;
    if (
      !snapshot.participants.some(
        (person) => person.participant_id === call.self?.participant_id,
      )
    ) {
      release();
      return;
    }
    const previous = view().groupParticipants;
    const next = Object.fromEntries(
      snapshot.participants.map((participant) => {
        const known = previous[participant.user_id];
        const samePeer = known?.participant_id === participant.participant_id;
        return [
          participant.user_id,
          {
            ...participant,
            connection_state:
              participant.user_id === userId
                ? "connected"
                : samePeer
                  ? known.connection_state
                  : (call.peers.get(participant.user_id)?.pc?.connectionState ??
                    "new"),
            is_speaking: samePeer && known.is_speaking,
          } satisfies GroupParticipantView,
        ];
      }),
    );
    const removed: string[] = [];
    for (const [user, peer] of call.peers) {
      if (next[user]?.participant_id === peer.participant.participant_id)
        continue;
      if (snapshot.revision < peer.firstRevision) continue;
      retirePeer(call, peer);
      removed.push(user);
    }
    for (const person of Object.values(previous)) {
      if (next[person.user_id]?.participant_id !== person.participant_id)
        call.retired.add(person.participant_id);
    }
    if (removed.length) removeRemote(removed);
    patch({ groupParticipants: next });
  }

  function onSignal(event: GroupCallSignal) {
    const call = session.current;
    if (event.type === "group_call:error") {
      if (event.request_id && event.request_id === call?.requestId) {
        release();
        toast(event.message);
      } else if (
        event.code === "CALL_ENDED" &&
        call &&
        event.call_id === call.callId
      ) {
        release();
        toast(event.message);
      }
      return;
    }
    if (event.type === "group_call:dismiss") {
      dismissed.current.set(event.conversation_id, event.call_id);
      if (view().groupPrompt?.call_id === event.call_id) hidePrompt();
      return;
    }
    if (event.type === "group_call:ended") {
      if (event.reason === "removed_from_group")
        view().forgetGroup(event.conversation_id);
      else view().endGroupCall(event);
      patch((s) => ({ historyRevision: s.historyRevision + 1 }));
      if (!view().groupPrompt) stopRingtone();
      if (
        call &&
        (call.callId === event.call_id ||
          (event.reason === "removed_from_group" &&
            call.conversationId === event.conversation_id))
      ) {
        release();
        if (event.reason === "removed_from_group")
          toast("You were removed from the group call.");
        else if (event.reason === "timeout")
          toast("No one joined the group call.");
      }
      return;
    }
    if ("from_participant" in event) {
      if (!call || call.conversationId !== event.conversation_id) return;
      if (call.callId) void relay(call, event);
      else if (call.pendingSignals.length < 512)
        call.pendingSignals.push(event);
      return;
    }
    if (useChatStore.getState().groupChanges[event.conversation_id]?.removed)
      return;
    const synced = view().syncGroupCall(event);
    if (event.type === "group_call:state") {
      const self = event.participants.find(
        (participant) => participant.user_id === userId,
      );
      if (!call || call.requestId !== event.request_id) {
        if (self && call?.callId !== event.call_id)
          send({
            type: "group_call:leave",
            call_id: event.call_id,
            participant_id: self.participant_id,
          });
        return;
      }
      if (!self || call.callId) return;
      clearTimeout(call.timer);
      call.callId = event.call_id;
      call.self = self;
      call.callType = event.call_type;
      if (call.callType === "voice" && call.local?.getVideoTracks().length) {
        for (const track of call.local.getVideoTracks()) {
          track.stop();
          call.local.removeTrack(track);
        }
        updateGroupCamera(call, true);
      }
      patch((s) => ({
        groupSession: s.groupSession && {
          ...s.groupSession,
          name: event.conversation_name,
          startedAt: event.started_at,
          callType: event.call_type,
        },
      }));
      if (call.local) monitor(call, self.participant_id, call.local);
      const newest =
        call.roster?.call_id === event.call_id &&
        call.roster.revision > event.revision
          ? call.roster
          : event;
      roster(call, newest);
      const offered = new Set(event.offer_to);
      for (const peer of event.participants) {
        if (
          offered.has(peer.user_id) &&
          newest.participants.some(
            (p) => p.participant_id === peer.participant_id,
          )
        )
          void offer(call, peer);
      }
      for (const pending of call.pendingSignals.splice(0))
        void relay(call, pending);
      return;
    }
    if (!synced) return;
    if (
      call?.conversationId === event.conversation_id &&
      (!call.callId || call.callId === event.call_id)
    )
      roster(call, event);
    const prompt = view().groupPrompt;
    if (prompt?.call_id === event.call_id) patch({ groupPrompt: event });
    if (
      event.type === "group_call:started" &&
      event.started_by !== userId &&
      !call &&
      !directBusy() &&
      dismissed.current.get(event.conversation_id) !== event.call_id &&
      !prompt
    ) {
      patch({ groupPrompt: event });
      try {
        ringtone.current = createCallAudio<string>(() => {});
        ringtone.current.resume();
        ringtone.current.ring("incoming");
      } catch {
        // The invitation remains visible when ringtone audio is unavailable.
      }
    }
  }

  function toggleMute() {
    const call = session.current;
    const track = call?.local?.getAudioTracks()[0];
    const group = view().groupSession;
    if (!call?.callId || !track || !group) return;
    track.enabled = !track.enabled;
    patch({ groupSession: { ...group, muted: !track.enabled } });
    send({
      type: call.unified ? "call:media_state" : "group_call:mute_state",
      call_id: call.callId,
      is_muted: !track.enabled,
    });
  }

  function updateGroupCamera(call: MeshSession, off: boolean, relay = true) {
    patch((s) => ({
      groupSession: s.groupSession && {
        ...s.groupSession,
        isVideoOff: off,
        localVideo: off ? null : (call.local ?? null),
      },
    }));
    if (relay && call.callId)
      send({
        type: call.unified ? "call:media_state" : "group_call:media_state",
        call_id: call.callId,
        is_video_off: off,
      });
  }

  function watchCamera(call: MeshSession) {
    const track = cameraTrack(call.local);
    if (track)
      track.onended = () => {
        if (session.current === call) updateGroupCamera(call, true);
      };
  }

  async function toggleVideo() {
    const call = session.current;
    if (
      !call?.callId ||
      !call.local ||
      call.callType !== "video" ||
      call.updatingCamera
    )
      return;
    const track = cameraTrack(call.local);
    if (!view().groupSession?.isVideoOff && track) {
      track.enabled = false;
      updateGroupCamera(call, true);
      return;
    }
    call.updatingCamera = true;
    try {
      const pcs = () =>
        [...call.peers.values()].flatMap(({ pc }) =>
          pc && pc.connectionState !== "closed" ? [pc] : [],
        );
      if (await enableCamera(call.local, pcs, () => session.current === call)) {
        watchCamera(call);
        updateGroupCamera(call, false);
      }
    } catch {
      if (session.current === call)
        toast("Camera unavailable — using audio only");
    } finally {
      call.updatingCamera = false;
    }
  }

  const audioBlocked = useCallback(() => {
    patch((s) => ({
      groupSession: s.groupSession && { ...s.groupSession, audioBlocked: true },
    }));
  }, []);

  async function enableAudio() {
    const call = session.current;
    const results = await Promise.allSettled(
      [...players.current.values()].map((player) => player.play()),
    );
    if (
      session.current === call &&
      results.every((result) => result.status === "fulfilled")
    )
      patch((s) => ({
        groupSession: s.groupSession && {
          ...s.groupSession,
          audioBlocked: false,
        },
      }));
  }

  return {
    start,
    leave,
    dismiss,
    hidePrompt,
    disconnected,
    onSignal,
    toggleMute,
    toggleVideo,
    isBusy: () => session.current !== null,
    remoteStreams,
    remoteVideos,
    players,
    audioBlocked,
    enableAudio,
  };
}
