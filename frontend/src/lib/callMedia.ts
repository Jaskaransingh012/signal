import type { CallType } from "@/types/calls";

const microphone = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};
const camera = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 24, max: 30 },
};

export async function captureCallMedia(
  type: CallType,
  onCameraUnavailable: () => void,
): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: microphone,
      video: type === "video" ? camera : false,
    });
  } catch (error) {
    if (type === "voice") throw error;
    const audio = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false,
    });
    onCameraUnavailable();
    return audio;
  }
}

export const cameraTrack = (stream?: MediaStream) =>
  stream?.getVideoTracks().find((track) => track.readyState === "live");

// An empty video transceiver lets an audio-only participant switch on their camera later.
export function offerCamera(pc: RTCPeerConnection, stream?: MediaStream) {
  pc.addTransceiver(cameraTrack(stream) ?? "video", { direction: "sendrecv" });
}

export async function answerCamera(
  pc: RTCPeerConnection,
  stream?: MediaStream,
) {
  const video = videoTransceiver(pc);
  if (!video) return;
  video.direction = "sendrecv";
  await video.sender.replaceTrack(cameraTrack(stream) ?? null);
}

function videoTransceiver(pc: RTCPeerConnection) {
  return pc
    .getTransceivers()
    .find((item) => item.receiver.track.kind === "video");
}

export async function enableCamera(
  stream: MediaStream,
  peers: () => RTCPeerConnection[],
  isCurrent: () => boolean,
): Promise<boolean> {
  let track = cameraTrack(stream);
  if (!track) {
    const captured = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: camera,
    });
    track = cameraTrack(captured);
    if (!track || !isCurrent()) {
      captured.getTracks().forEach((item) => item.stop());
      return false;
    }
    for (const ended of stream.getVideoTracks()) stream.removeTrack(ended);
    stream.addTrack(track);
    const results = await Promise.allSettled(
      peers().map((pc) => videoTransceiver(pc)?.sender.replaceTrack(track!)),
    );
    if (results.some((result) => result.status === "rejected") && isCurrent()) {
      track.stop();
      stream.removeTrack(track);
      throw new Error("Camera track could not be attached");
    }
  }
  if (!isCurrent()) return false;
  track.enabled = true;
  return true;
}
