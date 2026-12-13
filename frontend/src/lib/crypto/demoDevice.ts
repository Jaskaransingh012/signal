import type { DemoDeviceChallenge } from "@/lib/api";
import { getKeyRecord, type BrowserKeys } from "./keyStore";

export async function signDemoDeviceChallenge({
  user_id,
  device_challenge,
}: DemoDeviceChallenge) {
  const keys = await getKeyRecord<BrowserKeys>("account:" + user_id);
  if (!keys || !window.crypto.subtle) {
    throw new Error(
      "Use the browser where you previously signed in. This browser does not have your account key.",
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
