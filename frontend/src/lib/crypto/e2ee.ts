import { request } from "@/lib/api";
import { useChatStore } from "@/store/useChatStore";
import { useAuthStore } from "@/store/useAuthStore";
import {
  getKeyRecord,
  updateKeyRecord,
  type BrowserKeys,
  type ContactPin,
} from "./keyStore";

export type PublicBundle = {
  user_id: string;
  identity_public_key: string;
  signing_public_key: string;
  signed_pre_key: string;
  signed_pre_key_signature: string;
  one_time_pre_key: { key_id: string; public_key: string } | null;
};

type WrappedKey = {
  wrapped_key: string;
  iv: string;
  identity_key: string;
  opk_id?: string | null;
};
export type Envelope = {
  version: 1;
  sender_identity_key: string;
  sender_signing_key: string;
  sender_ephemeral_key: string;
  sender_signature: string;
  message_nonce: string;
  iv: string;
  wrapped_keys: Record<string, WrappedKey>;
};

export type AttachmentSecret = {
  key: string;
  iv: string;
  mime: string;
  name: string;
  waveform?: number[];
};
type Payload = {
  text: string;
  attachment?: AttachmentSecret;
  storySnippet?: string;
};
const curve = { name: "ECDH", namedCurve: "P-256" };
const signing = { name: "ECDSA", namedCurve: "P-256" };
const signatureAlgorithm = { name: "ECDSA", hash: "SHA-256" };
const encoder = new TextEncoder();
const aad = (...values: unknown[]) => encoder.encode(JSON.stringify(values));
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
const decode = (value: string) =>
  Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
function encode(buffer: ArrayBuffer | Uint8Array) {
  return btoa(
    Array.from(
      buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer),
      (byte) => String.fromCharCode(byte),
    ).join(""),
  );
}
const generate = () => crypto.subtle.generateKey(curve, false, ["deriveBits"]);
const raw = async (key: CryptoKey) =>
  encode(await crypto.subtle.exportKey("raw", key));
const importPublic = (key: string, forSigning = false) =>
  crypto.subtle.importKey(
    "raw",
    decode(key),
    forSigning ? signing : curve,
    false,
    forSigning ? ["verify"] : [],
  );
const derive = (privateKey: CryptoKey, publicKey: CryptoKey) =>
  crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
const aes = (key: BufferSource) =>
  crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
const alg = (
  iv: Uint8Array<ArrayBuffer>,
  additionalData: Uint8Array<ArrayBuffer>,
) => ({ name: "AES-GCM", iv, additionalData });
const privateRecord = (id: string) => "account:" + id;
const pinRecord = (id: string, peer: string) => "pin:" + id + ":" + peer;

async function freshOneTime() {
  return Object.fromEntries(
    await Promise.all(
      Array.from(
        { length: 20 },
        async () => [crypto.randomUUID(), await generate()] as const,
      ),
    ),
  );
}

const enrollment = new Map<string, Promise<BrowserKeys>>();
export function ensureKeys(userId: string) {
  const ongoing = enrollment.get(userId);
  if (ongoing) return ongoing;
  const run = async () => {
    let keys = await getKeyRecord<BrowserKeys>(privateRecord(userId));
    if (!keys) {
      const [identity, sig, preKey, oneTime] = await Promise.all([
        generate(),
        crypto.subtle.generateKey(signing, false, ["sign", "verify"]),
        generate(),
        freshOneTime(),
      ]);
      keys = await updateKeyRecord<BrowserKeys>(
        privateRecord(userId),
        (before) =>
          before ?? {
            identity,
            signing: sig,
            preKey,
            oneTime,
            publishPending: true,
          },
      );
    }
    if (useAuthStore.getState().user?.id !== userId)
      throw new Error("Session changed");
    const identity = await raw(keys.identity.publicKey);
    const signKey = await raw(keys.signing.publicKey);
    const remote = await directory([userId], false);
    const published = remote[userId];
    const created = keys.publishPending === true;
    if (
      published &&
      !created &&
      (published.identity_public_key !== identity ||
        published.signing_public_key !== signKey)
    )
      throw new Error(
        "This browser's encryption keys were replaced by another browser.",
      );
    if (!created && published) {
      const { count } = await request<{ count: number }>(
        "/api/keys/prekey-count",
      );
      if (count >= 10) return keys;
    }
    const newlyGenerated =
      published && !created ? await freshOneTime() : keys.oneTime;
    if (published && !created)
      keys = await updateKeyRecord<BrowserKeys>(
        privateRecord(userId),
        (before) => ({
          ...before!,
          oneTime: { ...before!.oneTime, ...newlyGenerated },
        }),
      );
    const preKey = await raw(keys.preKey.publicKey);
    const sign = encode(
      await crypto.subtle.sign(
        signatureAlgorithm,
        keys.signing.privateKey,
        aad("signal-clone-pre-key-v1", userId, identity, signKey, preKey),
      ),
    );
    const publicKeys = await Promise.all(
      Object.entries(newlyGenerated).map(async ([key_id, pair]) => ({
        key_id,
        public_key: await raw(pair.publicKey),
      })),
    );
    if (useAuthStore.getState().user?.id !== userId)
      throw new Error("Session changed");
    await request("/api/keys/bundle", {
      method: "PUT",
      body: JSON.stringify({
        identity_public_key: identity,
        signing_public_key: signKey,
        signed_pre_key: preKey,
        signed_pre_key_signature: sign,
        one_time_pre_keys: publicKeys,
      }),
    });
    if (!created) return keys;
    const ready = await updateKeyRecord<BrowserKeys>(
      privateRecord(userId),
      (before) => ({
        ...before!,
        publishPending: false,
      }),
    );
    if (
      published &&
      published.identity_public_key !== identity &&
      useAuthStore.getState().user?.id === userId
    ) {
      useChatStore
        .getState()
        .setToast("New device encryption keys initialized.");
    }
    return ready;
  };
  const promise = (async () =>
    navigator.locks
      ? await navigator.locks.request("signal-enrollment:" + userId, run)
      : await run())().finally(() => enrollment.delete(userId));
  enrollment.set(userId, promise);
  return promise;
}

export function directory(ids: string[], claim = true) {
  return request<Record<string, PublicBundle | null>>(
    "/api/keys/bundles/batch",
    {
      method: "POST",
      body: JSON.stringify({ user_ids: [...new Set(ids)], claim }),
    },
  );
}

export async function observeKeys(
  user: string,
  peer: string,
  identity: string,
  signingKey: string,
) {
  return updateKeyRecord<ContactPin>(pinRecord(user, peer), (old) => {
    if (old?.identity === identity && old.signing === signingKey) return old;
    const previous =
      old && !old.changed
        ? [
            ...(old.previous ?? []),
            { identity: old.identity, signing: old.signing },
          ].slice(-20)
        : old?.previous;
    return {
      identity,
      signing: signingKey,
      verified: false,
      changed: !!old,
      previous,
    };
  });
}

const refreshing = new Map<string, Promise<ContactPin | undefined>>();
export function refreshContact(user: string, peer: string) {
  const id = pinRecord(user, peer);
  const ongoing = refreshing.get(id);
  if (ongoing) return ongoing;
  const promise = (async () => {
    const bundle = (await directory([peer], false))[peer];
    if (!bundle) return;
    await verifiedSigningKey(bundle);
    if (useAuthStore.getState().user?.id !== user) return;
    const pin = await observeKeys(
      user,
      peer,
      bundle.identity_public_key,
      bundle.signing_public_key,
    );
    if (pin.changed)
      window.dispatchEvent(
        new CustomEvent("signal-key-change", { detail: { user_id: peer } }),
      );
    return pin;
  })().finally(() => refreshing.delete(id));
  refreshing.set(id, promise);
  return promise;
}

export async function changedContact(user: string, peer: string) {
  return (
    (await getKeyRecord<ContactPin>(pinRecord(user, peer)))?.changed ?? false
  );
}

export async function verifyContact(
  user: string,
  peer: string,
  current: ContactPin,
  verified: boolean,
) {
  return updateKeyRecord<ContactPin>(pinRecord(user, peer), (old) => {
    if (
      !old ||
      old.identity !== current.identity ||
      old.signing !== current.signing
    )
      throw new Error("The safety number changed. Reopen it before verifying.");
    return { ...old, verified, changed: verified ? false : old.changed };
  });
}

export async function safetyNumber(userId: string, peerId: string) {
  const keys = await ensureKeys(userId);
  const peer = (await directory([peerId], false))[peerId];
  if (!peer) throw new Error("This contact has not set up encryption yet.");
  await verifiedSigningKey(peer);
  const pin = await observeKeys(
    userId,
    peerId,
    peer.identity_public_key,
    peer.signing_public_key,
  );
  const identities = [
    [
      userId,
      await raw(keys.identity.publicKey),
      await raw(keys.signing.publicKey),
    ],
    [peerId, peer.identity_public_key, peer.signing_public_key],
  ].sort((a, b) => {
    const left = decode(a[1]);
    const right = decode(b[1]);
    for (let index = 0; index < left.length; index++) {
      if (left[index] !== right[index]) return left[index] - right[index];
    }
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    aad("signal-clone-safety-number-v1", identities),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    pin,
    digits: (BigInt("0x" + hex) % BigInt(10) ** BigInt(60))
      .toString()
      .padStart(60, "0"),
    fingerprint: hex,
  };
}

export async function verifiedSigningKey(bundle: PublicBundle) {
  const key = await importPublic(bundle.signing_public_key, true);
  if (
    !(await crypto.subtle.verify(
      signatureAlgorithm,
      key,
      decode(bundle.signed_pre_key_signature),
      aad(
        "signal-clone-pre-key-v1",
        bundle.user_id,
        bundle.identity_public_key,
        bundle.signing_public_key,
        bundle.signed_pre_key,
      ),
    ))
  )
    throw new Error("A contact's encryption key signature is invalid.");
  return key;
}

async function wrappingKey(
  material: ArrayBuffer[],
  nonce: string,
  context: Uint8Array<ArrayBuffer>,
) {
  const joined = new Uint8Array(material.length * 32);
  material.forEach((value, i) => joined.set(new Uint8Array(value), i * 32));
  const key = await crypto.subtle.importKey("raw", joined, "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: decode(nonce), info: context },
    key,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function messageContext(chat: string, sender: string, envelope: Envelope) {
  return aad(
    "signal-clone-message-v1",
    chat,
    sender,
    envelope.sender_identity_key,
    envelope.sender_signing_key,
    envelope.sender_ephemeral_key,
    envelope.message_nonce,
  );
}
function wrapContext(
  chat: string,
  sender: string,
  recipient: string,
  envelope: Envelope,
  wrapped: WrappedKey,
) {
  return aad(
    "signal-clone-wrap-v1",
    chat,
    sender,
    recipient,
    envelope.sender_identity_key,
    envelope.sender_signing_key,
    envelope.sender_ephemeral_key,
    envelope.message_nonce,
    wrapped.identity_key,
    wrapped.opk_id ?? null,
  );
}
function signedEnvelope(
  chat: string,
  sender: string,
  content: string,
  envelope: Envelope,
) {
  const rows = Object.keys(envelope.wrapped_keys)
    .sort()
    .map((id) => {
      const row = envelope.wrapped_keys[id];
      return [
        id,
        row.identity_key,
        row.opk_id ?? null,
        row.iv,
        row.wrapped_key,
      ];
    });
  return aad(
    "signal-clone-sign-v1",
    chat,
    sender,
    envelope.sender_identity_key,
    envelope.sender_signing_key,
    envelope.sender_ephemeral_key,
    envelope.message_nonce,
    envelope.iv,
    content,
    rows,
  );
}

export async function encryptMessage(
  user: string,
  chat: string,
  recipientIds: string[],
  payload: Payload,
) {
  const local = await ensureKeys(user);
  const ids = [...new Set([...recipientIds, user])].sort();
  const directoryResults = await directory(ids);
  const ephemeral = await generate();
  const iv = random(12);
  const messageKey = random(32);
  const envelope: Envelope = {
    version: 1,
    sender_identity_key: await raw(local.identity.publicKey),
    sender_signing_key: await raw(local.signing.publicKey),
    sender_ephemeral_key: await raw(ephemeral.publicKey),
    message_nonce: encode(random(16)),
    iv: encode(iv),
    sender_signature: "",
    wrapped_keys: {},
  };
  const ciphertext = encode(
    await crypto.subtle.encrypt(
      alg(iv, messageContext(chat, user, envelope)),
      await aes(messageKey),
      encoder.encode(JSON.stringify(payload)),
    ),
  );
  const entries = await Promise.all(
    ids.map(async (id) => {
      const bundle = directoryResults[id];
      if (!bundle)
        throw new Error(
          "Everyone in this chat needs to open Signal before encrypted messages can be sent.",
        );
      await verifiedSigningKey(bundle);
      if (id !== user) {
        const pin = await observeKeys(
          user,
          id,
          bundle.identity_public_key,
          bundle.signing_public_key,
        );
        if (pin.changed) {
          window.dispatchEvent(
            new CustomEvent("signal-key-change", { detail: { user_id: id } }),
          );
          throw new Error(
            "A safety number changed. Verify it in chat info before sending.",
          );
        }
      }
      const wrapped: WrappedKey = {
        identity_key: bundle.identity_public_key,
        opk_id: bundle.one_time_pre_key?.key_id,
        iv: encode(random(12)),
        wrapped_key: "",
      };
      const preKey = await importPublic(bundle.signed_pre_key);
      const identity = await importPublic(bundle.identity_public_key);
      const material = await Promise.all([
        derive(ephemeral.privateKey, preKey),
        derive(local.identity.privateKey, preKey),
        derive(ephemeral.privateKey, identity),
        ...(bundle.one_time_pre_key
          ? [
              importPublic(bundle.one_time_pre_key.public_key).then((key) =>
                derive(ephemeral.privateKey, key),
              ),
            ]
          : []),
      ]);
      const context = wrapContext(chat, user, id, envelope, wrapped);
      const key = await wrappingKey(material, envelope.message_nonce, context);
      wrapped.wrapped_key = encode(
        await crypto.subtle.encrypt(
          alg(decode(wrapped.iv), context),
          key,
          messageKey,
        ),
      );
      return [id, wrapped] as const;
    }),
  );
  envelope.wrapped_keys = Object.fromEntries(entries);
  envelope.sender_signature = encode(
    await crypto.subtle.sign(
      signatureAlgorithm,
      local.signing.privateKey,
      signedEnvelope(chat, user, ciphertext, envelope),
    ),
  );
  return {
    content: ciphertext,
    is_encrypted: true as const,
    encryption_metadata: envelope,
  };
}

export async function decryptMessage(
  user: string,
  chat: string,
  sender: string,
  ciphertext: string,
  envelope: Envelope,
): Promise<Payload> {
  if (envelope.version !== 1) throw new Error("Unknown encryption envelope");
  const local = await getKeyRecord<BrowserKeys>(privateRecord(user));
  const wrapped = envelope.wrapped_keys[user];
  if (
    !local ||
    !wrapped ||
    wrapped.identity_key !== (await raw(local.identity.publicKey))
  )
    throw new Error("Encrypted for an earlier session");
  const signer = await importPublic(envelope.sender_signing_key, true);
  if (
    !(await crypto.subtle.verify(
      signatureAlgorithm,
      signer,
      decode(envelope.sender_signature),
      signedEnvelope(chat, sender, ciphertext, envelope),
    ))
  )
    throw new Error("Invalid message signature");
  if (user === sender) {
    if (envelope.sender_signing_key !== (await raw(local.signing.publicKey)))
      throw new Error("Invalid own signing key");
  } else {
    let pin = await getKeyRecord<ContactPin>(pinRecord(user, sender));
    const matches = (candidate: { identity: string; signing: string }) =>
      candidate.identity === envelope.sender_identity_key &&
      candidate.signing === envelope.sender_signing_key;
    if (!pin || (!matches(pin) && !pin.previous?.some(matches))) {
      const updated = await refreshContact(user, sender);
      if (updated) pin = updated;
    }
    if (
      !pin ||
      (!(matches(pin) && !pin.changed) && !pin.previous?.some(matches))
    )
      throw new Error("Sender safety number needs verification");
  }
  const ephemeral = await importPublic(envelope.sender_ephemeral_key);
  const identity = await importPublic(envelope.sender_identity_key);
  const oneTime = wrapped.opk_id ? local.oneTime[wrapped.opk_id] : undefined;
  if (wrapped.opk_id && !oneTime)
    throw new Error("Earlier session key unavailable");
  const material = await Promise.all([
    derive(local.preKey.privateKey, ephemeral),
    derive(local.preKey.privateKey, identity),
    derive(local.identity.privateKey, ephemeral),
    ...(oneTime ? [derive(oneTime.privateKey, ephemeral)] : []),
  ]);
  const context = wrapContext(chat, sender, user, envelope, wrapped);
  const key = await wrappingKey(material, envelope.message_nonce, context);
  const mek = await crypto.subtle.decrypt(
    alg(decode(wrapped.iv), context),
    key,
    decode(wrapped.wrapped_key),
  );
  const plaintext = await crypto.subtle.decrypt(
    alg(decode(envelope.iv), messageContext(chat, sender, envelope)),
    await aes(mek),
    decode(ciphertext),
  );
  const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (
    !value ||
    typeof value !== "object" ||
    !("text" in value) ||
    typeof value.text !== "string"
  )
    throw new Error("Malformed encrypted message");
  return value as Payload;
}

export async function encryptAttachment(file: File, waveform?: number[]) {
  const key = random(32),
    iv = random(12);
  const ciphertext = await crypto.subtle.encrypt(
    alg(iv, aad("signal-clone-attachment-v1")),
    await aes(key),
    await file.arrayBuffer(),
  );
  return {
    file: new File([ciphertext], "attachment", {
      type: "application/octet-stream",
    }),
    secret: {
      key: encode(key),
      iv: encode(iv),
      mime: file.type,
      name: file.name,
      waveform,
    },
  };
}

export async function decryptAttachment(blob: Blob, secret: AttachmentSecret) {
  const bytes = await crypto.subtle.decrypt(
    alg(decode(secret.iv), aad("signal-clone-attachment-v1")),
    await aes(decode(secret.key)),
    await blob.arrayBuffer(),
  );
  return new Blob([bytes], { type: safeAttachmentMime(secret.mime) });
}

export function safeAttachmentMime(mime: string) {
  const type = typeof mime === "string" ? mime.toLowerCase().split(";")[0] : "";
  return /^(image\/(png|gif|jpeg|webp)|audio\/(webm|ogg|mp4|wav|mpeg)|video\/(webm|mp4|quicktime)|application\/pdf)$/.test(
    type,
  )
    ? type
    : "application/octet-stream";
}
