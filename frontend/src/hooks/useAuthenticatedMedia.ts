"use client";
import { useEffect, useState } from "react";
import { mediaBlob } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";

const cache = new Map<string, { url: string; blob: Blob }>();
const pending = new Map<string, Promise<{ url: string; blob: Blob }>>();
function clear() {
  for (const item of cache.values()) URL.revokeObjectURL(item.url);
  cache.clear();
  pending.clear();
}
if (typeof window !== "undefined")
  window.addEventListener("auth-cleared", clear);
export function useAuthenticatedMedia(path?: string) {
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
      setState({ blobUrl: hit.url, loading: false, error: null });
      return;
    }
    setState({ blobUrl: null, loading: true, error: null });
    let job = pending.get(key);
    if (!job) {
      job = mediaBlob(path)
        .then((blob) => {
          const item = { blob, url: URL.createObjectURL(blob) };
          cache.set(key, item);
          pending.delete(key);
          return item;
        })
        .catch((e) => {
          pending.delete(key);
          throw e;
        });
      pending.set(key, job);
    }
    job
      .then((item) => {
        if (live) setState({ blobUrl: item.url, loading: false, error: null });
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
      live = false;
    };
  }, [path, session]);
  const downloadFile = (name: string) => {
    if (!path) return;
    const href = path.startsWith("blob:")
      ? path
      : session
        ? cache.get(session + ":" + path)?.url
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
