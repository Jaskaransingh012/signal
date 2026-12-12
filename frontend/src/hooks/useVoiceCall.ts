"use client";

import { useEffect, useRef } from "react";
import { callIceServers } from "@/lib/calls";
import { createCallAudio } from "@/lib/callAudio";
import {
  answerCamera,
  cameraTrack,
  captureCallMedia,
  enableCamera,
  offerCamera,
} from "@/lib/callMedia";
import { useAuthStore } from "@/store/useAuthStore";
import { initialCallView, useCallStore } from "@/store/useCallStore";
import { useChatStore } from "@/store/useChatStore";
import type { User } from "@/types";
import type { CallDirection, CallSignal, CallType } from "@/types/calls";
import { useGroupVoiceCall } from "./useGroupVoiceCall";
import { useWebSocket } from "./useWebSocket";

type Session = {
  ice: Promise<RTCIceServer[]>;
  iceServers?: RTCIceServer[];
  id?: string;
  requestId?: string;
  direction: CallDirection;
  callType: CallType;
  conversationId: string;
  peerId: string;
  pc?: RTCPeerConnection;
  local?: MediaStream;
  microphone?: Promise<boolean>;
  audio?: ReturnType<typeof createCallAudio>;
  pendingIceCandidates: RTCIceCandidateInit[];
  remoteReady: boolean;
  updatingCamera?: boolean;
  timeout?: ReturnType<typeof setTimeout>;
};

const patch = useCallStore.setState;
const view = useCallStore.getState;
const toast = (message: string) => useChatStore.getState().setToast(message);

export function useVoiceCall() {
  const userId = useAuthStore((state) => state.user?.id);
  const session = useRef<Session | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const endedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  function cleanupCall() {
    const call = session.current;
    session.current = null;
    if (call) {
      clearTimeout(call.timeout);
      call.pendingIceCandidates.length = 0;
      if (call.pc) {
        call.pc.ontrack = null;
        call.pc.onicecandidate = null;
        call.pc.onconnectionstatechange = null;
        call.pc.close();
      }
      for (const track of call.local?.getTracks() ?? []) track.stop();
      call.audio?.close();
    }
    const player = remoteAudioRef.current;
    if (player) {
      player.pause();
      player.srcObject = null;
    }
  }

  function finish(message?: string) {
    cleanupCall();
    clearTimeout(endedTimer.current);
    patch({ ...initialCallView, phase: "ended" });
    endedTimer.current = setTimeout(() => patch(initialCallView), 1500);
    if (message) toast(message);
  }

  useEffect(() => {
    const clear = () => {
      clearTimeout(endedTimer.current);
      cleanupCall();
      patch(initialCallView);
    };
    window.addEventListener("auth-cleared", clear);
    return () => {
      window.removeEventListener("auth-cleared", clear);
      clear();
    };
  }, [userId]);

  function begin(
    direction: CallDirection,
    conversationId: string,
    peer: User,
    callType: CallType,
  ) {
    clearTimeout(endedTimer.current);
    const call: Session = {
      ice: callIceServers(),
      direction,
      conversationId,
      callType,
      peerId: peer.id,
      pendingIceCandidates: [],
      remoteReady: false,
    };
    session.current = call;
    patch({
      ...initialCallView,
      peer,
      callType,
      phase: direction === "incoming" ? "incoming_ringing" : "outgoing_ringing",
    });
    try {
      call.audio = createCallAudio((speaker, speaking) => {
        if (session.current !== call) return;
        if (speaker === "local") patch({ localSpeaking: speaking });
        else patch({ peerSpeaking: speaking });
      });
      call.audio.resume();
    } catch {
      // Calling remains available on browsers without Web Audio support.
    }
    return call;
  }

  function hangup(message?: string) {
    const call = session.current;
    if (!call) return;
    if (call.id) {
      const type =
        view().phase === "incoming_ringing" ? "call:reject" : "call:end";
      sendEvent({ type, call_id: call.id });
    }
    finish(message);
  }

  async function capture(call: Session, audioOnly = false): Promise<boolean> {
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error("Microphone unavailable");
      const stream = await captureCallMedia(
        audioOnly ? "voice" : call.callType,
        () => {
          if (session.current === call)
            toast("Camera unavailable — using audio only");
        },
      );
      if (session.current !== call) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      call.local = stream;
      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error("Microphone unavailable");
      track.onended = () => {
        if (session.current === call) hangup("Microphone disconnected.");
      };
      monitor(call, "local", stream);
      const video = cameraTrack(stream);
      patch({ localVideo: video ? stream : null, isVideoOff: !video });
      watchCamera(call);
      return true;
    } catch (error) {
      if (session.current === call) {
        const denied =
          error instanceof DOMException && error.name === "NotAllowedError";
        hangup(
          denied
            ? "Microphone permission was denied. Allow microphone access to make calls."
            : "Could not access a microphone for this call.",
        );
      }
      return false;
    }
  }

  function monitor(
    call: Session,
    speaker: "local" | "peer",
    stream: MediaStream,
  ) {
    try {
      call.audio?.monitor(speaker, stream);
    } catch {
      // Measuring audio levels is optional.
    }
  }

  function startVoiceCall(
    conversationId: string,
    peer: User,
    callType: CallType = "voice",
  ) {
    if (session.current || group.isBusy()) {
      toast("There is already a call in progress.");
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
      toast("Calls require a browser with microphone access.");
      return;
    }
    group.hidePrompt();
    const call = begin("outgoing", conversationId, peer, callType);
    call.requestId = crypto.randomUUID();
    if (
      !sendEvent({
        type: "call:invite",
        conversation_id: conversationId,
        request_id: call.requestId,
        call_type: callType,
      })
    ) {
      finish();
      return;
    }
    call.timeout = setTimeout(
      () => failure(call, new Error("Invitation timed out")),
      10000,
    );
    call.microphone = capture(call);
  }

  async function accept(audioOnly = false) {
    const call = session.current;
    if (!call?.id || view().phase !== "incoming_ringing" || view().joining)
      return;
    patch({ joining: true });
    call.audio?.resume();
    call.audio?.stopRingtone();
    call.microphone = capture(call, audioOnly);
    if (!(await call.microphone) || session.current !== call) return;
    call.iceServers = await call.ice;
    if (session.current !== call) return;
    patch({ phase: "connecting", joining: false });
    if (
      !sendEvent({
        type: "call:accept",
        call_id: call.id,
        is_video_off: view().isVideoOff,
      })
    ) {
      finish();
      return;
    }
    call.timeout = setTimeout(
      () => failure(call, new Error("Acceptance timed out")),
      10000,
    );
  }

  function toggleMute() {
    const call = session.current;
    const track = call?.local?.getAudioTracks()[0];
    if (!call?.id || !track || !call.pc) return;
    track.enabled = !track.enabled;
    patch({ muted: !track.enabled, localSpeaking: false });
    sendEvent({
      type: call.callType === "video" ? "call:media_state" : "call:mute_state",
      call_id: call.id,
      is_muted: !track.enabled,
    });
  }

  function announceCamera(call: Session, off: boolean) {
    patch({ isVideoOff: off, localVideo: off ? null : (call.local ?? null) });
    if (call.id)
      sendEvent({
        type: "call:media_state",
        call_id: call.id,
        is_video_off: off,
      });
  }

  function watchCamera(call: Session) {
    const video = cameraTrack(call.local);
    if (video)
      video.onended = () => {
        if (session.current === call) announceCamera(call, true);
      };
  }

  async function toggleVideo() {
    const call = session.current;
    if (
      !call?.local ||
      !call.pc ||
      call.callType !== "video" ||
      call.updatingCamera
    )
      return;
    const track = cameraTrack(call.local);
    if (!view().isVideoOff && track) {
      track.enabled = false;
      announceCamera(call, true);
      return;
    }
    call.updatingCamera = true;
    try {
      if (
        await enableCamera(
          call.local,
          () => (call.pc ? [call.pc] : []),
          () => session.current === call,
        )
      ) {
        watchCamera(call);
        announceCamera(call, false);
      }
    } catch {
      if (session.current === call)
        toast("Camera unavailable — using audio only");
    } finally {
      call.updatingCamera = false;
    }
  }

  async function playRemote(call = session.current) {
    const player = remoteAudioRef.current;
    if (!call || !player?.srcObject) return;
    try {
      await player.play();
      if (session.current === call) patch({ audioBlocked: false });
    } catch {
      if (session.current === call) patch({ audioBlocked: true });
    }
  }

  function failure(call: Session, error: unknown) {
    if (call !== session.current) return;
    console.error(
      "Call connection failed",
      error instanceof Error ? error.name : "Unknown error",
    );
    hangup("Could not connect the call.");
  }

  function peerConnection(call: Session) {
    const pc = new RTCPeerConnection({ iceServers: call.iceServers });
    call.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate?.candidate && session.current === call)
        sendEvent({
          type: "call:ice",
          call_id: call.id,
          target_user_id: call.peerId,
          candidate: candidate.toJSON(),
        });
    };
    pc.ontrack = ({ track }) => {
      if (session.current !== call) return;
      const stream = new MediaStream([track]);
      if (track.kind === "video") {
        patch({ remoteVideo: stream });
        return;
      }
      monitor(call, "peer", stream);
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = stream;
        void playRemote(call);
      }
    };
    pc.onconnectionstatechange = () => {
      if (session.current !== call) return;
      if (pc.connectionState === "connected") {
        clearTimeout(call.timeout);
        patch({
          phase: "connected",
          connectedAt: view().connectedAt ?? Date.now(),
        });
      } else if (pc.connectionState === "failed") {
        failure(call, new Error("Peer connection failed"));
      } else if (pc.connectionState === "disconnected") {
        clearTimeout(call.timeout);
        call.timeout = setTimeout(
          () => failure(call, new Error("Peer connection disconnected")),
          8000,
        );
      }
    };
    if (call.local) {
      for (const track of call.local.getAudioTracks())
        pc.addTrack(track, call.local);
    }
    return pc;
  }

  async function installRemote(
    call: Session,
    pc: RTCPeerConnection,
    description: RTCSessionDescriptionInit,
  ) {
    await pc.setRemoteDescription(description);
    while (session.current === call && call.pendingIceCandidates.length) {
      const candidate = call.pendingIceCandidates.shift();
      if (candidate) await addIce(pc, candidate);
    }
    call.remoteReady = session.current === call;
  }

  async function signalAccepted(call: Session) {
    if (call.pc) return;
    call.audio?.stopRingtone();
    patch({ phase: "connecting", joining: false });
    clearTimeout(call.timeout);
    call.timeout = setTimeout(
      () => failure(call, new Error("Negotiation timed out")),
      25000,
    );
    if (call.direction === "incoming") {
      peerConnection(call);
      return;
    }
    if (!(await call.microphone) || session.current !== call) return;
    call.iceServers = await call.ice;
    if (session.current !== call) return;
    const pc = peerConnection(call);
    if (call.callType === "video") {
      offerCamera(pc, call.local);
      announceCamera(call, view().isVideoOff);
    }
    await pc.setLocalDescription(await pc.createOffer());
    if (session.current === call)
      sendEvent({
        type: "call:offer",
        call_id: call.id,
        target_user_id: call.peerId,
        sdp: pc.localDescription?.sdp,
      });
  }

  async function handleSignal(event: CallSignal) {
    if (event.type === "call:incoming") {
      if (group.isBusy()) {
        sendEvent({ type: "call:reject", call_id: event.call_id });
        return;
      }
      if (!session.current) {
        group.hidePrompt();
        const call = begin(
          "incoming",
          event.conversation_id,
          event.caller,
          event.call_type ?? "voice",
        );
        call.id = event.call_id;
        call.audio?.ring("incoming");
      }
      return;
    }
    if (
      event.type === "call:ended" ||
      event.type === "call:unavailable" ||
      event.type === "call:busy"
    )
      patch((state) => ({ historyRevision: state.historyRevision + 1 }));
    const call = session.current;
    if (event.type === "call:ringing") {
      if (!call || call.requestId !== event.request_id) {
        sendEvent({ type: "call:end", call_id: event.call_id });
        return;
      }
      clearTimeout(call.timeout);
      call.id = event.call_id;
      patch({ peer: event.callee });
      call.audio?.ring("outgoing");
      return;
    }
    if (!call) return;
    if (event.type === "call:busy" || event.type === "call:unavailable") {
      if (call.requestId === event.request_id)
        finish(
          event.type === "call:busy"
            ? "The line is busy."
            : "This contact is offline.",
        );
      return;
    }
    if (event.type === "call:error") {
      if (
        (event.request_id && event.request_id === call.requestId) ||
        (event.call_id && event.call_id === call.id)
      ) {
        if (event.action === "call:accept" || event.action === "call:invite")
          finish(event.message);
        else hangup(event.message);
      }
      return;
    }
    if (event.call_id !== call.id) return;
    try {
      switch (event.type) {
        case "call:dismiss":
          finish();
          break;
        case "call:ended":
          finish(
            event.reason === "disconnected"
              ? "Call disconnected."
              : event.reason === "declined"
                ? "Call declined."
                : event.reason === "missed" && call.direction === "outgoing"
                  ? "No answer."
                  : undefined,
          );
          break;
        case "call:accepted":
          if (event.is_video_off !== undefined)
            patch({ peerVideoOff: event.is_video_off });
          await signalAccepted(call);
          break;
        case "call:offer": {
          const pc = call.pc;
          if (!pc || call.direction !== "incoming") return;
          await installRemote(call, pc, { type: "offer", sdp: event.sdp });
          if (session.current !== call) return;
          if (call.callType === "video") await answerCamera(pc, call.local);
          if (session.current !== call) return;
          await pc.setLocalDescription(await pc.createAnswer());
          if (session.current === call)
            sendEvent({
              type: "call:answer",
              call_id: call.id,
              target_user_id: call.peerId,
              sdp: pc.localDescription?.sdp,
            });
          break;
        }
        case "call:answer":
          if (call.pc)
            await installRemote(call, call.pc, {
              type: "answer",
              sdp: event.sdp,
            });
          break;
        case "call:ice":
          if (call.pc && call.remoteReady)
            await addIce(call.pc, event.candidate);
          else if (call.pendingIceCandidates.length < 256)
            call.pendingIceCandidates.push(event.candidate);
          break;
        case "call:mute_state":
          patch({ peerMuted: event.is_muted });
          break;
        case "call:media_state":
          patch({
            peerMuted: event.is_muted ?? view().peerMuted,
            peerVideoOff: event.is_video_off ?? view().peerVideoOff,
          });
          break;
      }
    } catch (error) {
      failure(call, error);
    }
  }

  const group = useGroupVoiceCall(
    (event) => sendEvent(event),
    () => session.current !== null,
  );
  const sendEvent: (event: Record<string, unknown>) => boolean = useWebSocket(
    (event) => {
      void handleSignal(event);
    },
    () => {
      if (session.current) finish("Call disconnected.");
      group.disconnected();
    },
    group.onSignal,
  );
  return {
    group,
    sendEvent,
    remoteAudioRef,
    startVoiceCall,
    accept,
    hangup,
    toggleMute,
    toggleVideo,
    playRemote,
  };
}

async function addIce(pc: RTCPeerConnection, candidate: RTCIceCandidateInit) {
  try {
    await pc.addIceCandidate(candidate);
  } catch (error) {
    if (pc.signalingState !== "closed")
      console.warn(
        "Could not add a voice call ICE candidate",
        error instanceof Error ? error.name : "Unknown error",
      );
  }
}
