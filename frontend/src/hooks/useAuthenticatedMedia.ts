"use client";
import { useEffect, useState } from "react";
import { decryptAttachment, type AttachmentSecret } from "@/lib/crypto/e2ee";
import { mediaBlob } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";

const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
export function forgetAuthenticatedMedia(path: string) {
  const session = useAuthStore.getState().session;
  if (!session) return;
  const key = session + ":" + path;
  const url = cache.get(key);
  if (url) URL.revokeObjectURL(url);
  cache.delete(key);
  pending.delete(key);
}
function clear() {
  for (const url of cache.values()) URL.revokeObjectURL(url);
  cache.clear();
  pending.clear();
}
if (typeof window !== "undefined")
  window.addEventListener("auth-cleared", clear);
export function useAuthenticatedMedia(
  path?: string,
  decryption?: AttachmentSecret,
) {
  const session = useAuthStore((s) => s.session);
  const [state, setState] = useState<{
    blobUrl: string | null;
    loading: boolean;
    error: string | null;
  }>({ blobUrl: null, loading: !!path, error: null });
  useEffect(() => {
    let live = true;
    if (!path) {
      setState({ blobUrl: null, loading: false, error: null });
      return;
    }
    if (path.startsWith("blob:")) {
      setState({ blobUrl: path, loading: false, error: null });
      return;
    }
    if (!session) {
      setState({ blobUrl: null, loading: false, error: null });
      return;
    }
    const key = session + ":" + path;
    const hit = cache.get(key);
    if (hit) {
      setState({ blobUrl: hit, loading: false, error: null });
      return;
    }
    setState({ blobUrl: null, loading: true, error: null });
    let job = pending.get(key);
    if (!job) {
      job = mediaBlob(path)
        .then((blob) =>
          decryption ? decryptAttachment(blob, decryption) : blob,
        )
        .then((blob) => {
          if (pending.get(key) !== job) throw new Error("Session changed");
          const url = URL.createObjectURL(blob);
          cache.set(key, url);
          return url;
        })
        .finally(() => {
          if (pending.get(key) === job) pending.delete(key);
        });
      pending.set(key, job);
    }
    job
      .then((url) => {
        if (live) setState({ blobUrl: url, loading: false, error: null });
      })
      .catch((e) => {
        if (live)
          setState({
            blobUrl: null,
            loading: false,
            error: (e as Error).message,
          });
      });
    return () => {
      // The cache owns the URL across mounts and revokes it on sign-out.
      live = false;
    };
  }, [path, session, decryption]);
  const downloadFile = (name: string) => {
    if (!path) return;
    const href = path.startsWith("blob:")
      ? path
      : session
        ? cache.get(session + ":" + path)
        : undefined;
    if (!href) return;
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  };
  return { ...state, downloadFile };
}
