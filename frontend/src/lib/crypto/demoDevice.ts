import type { DemoDeviceChallenge } from "@/lib/api";
import { getKeyRecord, type BrowserKeys } from "./keyStore";

export async function signDemoDeviceChallenge({
  user_id,
  device_challenge,
}: DemoDeviceChallenge) {
  const keys = await getKeyRecord<BrowserKeys>("account:" + user_id);
  if (!keys || !window.crypto.subtle) {
    throw new Error(
      "This older account has no Signal PIN. Set one from an existing signed-in session or the browser where you registered.",
    );
  }
  const payload = new TextEncoder().encode(
    "signal-clone-demo-device-v1\0" + device_challenge,
  );
  const signature = await window.crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keys.signing.privateKey,
    payload,
  );
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}
