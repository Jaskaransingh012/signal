"use client";
import { useState, type ReactNode } from "react";
import type { Attachment } from "@/types";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";
import { ImageLightboxModal } from "./ImageLightboxModal";

export function ImageAttachmentBubble({
  item,
  own,
  overlay,
  captioned = false,
}: {
  item: Attachment;
  own: boolean;
  overlay?: ReactNode;
  captioned?: boolean;
}) {
  const { blobUrl, loading, error, downloadFile } = useAuthenticatedMedia(
    item.url,
    item.decryption,
  );
  const [open, setOpen] = useState(false);

  return (
    <>
      <div
        className={`relative overflow-hidden rounded-[14px] ${captioned ? "mb-1.5" : ""}`}
      >
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={!blobUrl}
          aria-label={`Open ${item.original_filename}`}
          className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
        >
          {loading ? (
            <span
              className={`grid h-44 w-64 max-w-[320px] animate-pulse place-items-center text-xs ${own ? "bg-white/15 text-white/85" : "bg-black/10 text-[#555]"}`}
            >
              Loading photo…
            </span>
          ) : error ? (
            <span
              className={`grid h-32 w-60 place-items-center px-3 text-xs ${own ? "bg-white/15 text-white" : "bg-black/10 text-[#444]"}`}
            >
              Image unavailable
            </span>
          ) : (
            <img
              src={blobUrl!}
              alt={item.original_filename}
              className="block h-auto max-h-80 min-h-[96px] w-auto min-w-[160px] max-w-[320px] object-cover"
            />
          )}
        </button>
        {overlay && (
          <div className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/45 px-2 py-0.5 text-[10px] text-white backdrop-blur-[2px]">
            {overlay}
          </div>
        )}
      </div>
      {open && blobUrl && (
        <ImageLightboxModal
          blobUrl={blobUrl}
          filename={item.original_filename}
          onDownload={() => downloadFile(item.original_filename)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
