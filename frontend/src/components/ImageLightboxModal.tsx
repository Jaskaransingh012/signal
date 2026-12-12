"use client";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Download, X } from "lucide-react";

export function ImageLightboxModal({
  blobUrl,
  filename,
  onDownload,
  onClose,
}: {
  blobUrl: string;
  filename: string;
  onDownload: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Image viewer"
      onClick={onClose}
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/95 p-4 text-white"
    >
      <div className="absolute right-4 top-4 flex gap-2">
        <button
          type="button"
          title="Download image"
          onClick={(e) => {
            e.stopPropagation();
            onDownload();
          }}
          className="grid h-10 w-10 place-items-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
        >
          <Download size={20} />
        </button>
        <button
          type="button"
          title="Close viewer"
          onClick={onClose}
          className="grid h-10 w-10 place-items-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
        >
          <X size={20} />
        </button>
      </div>
      <img
        onClick={(e) => e.stopPropagation()}
        src={blobUrl}
        alt={filename}
        className="max-h-[82vh] max-w-full rounded-lg object-contain"
      />
      <p className="mt-3 max-w-[90vw] truncate text-sm text-white/85">
        {filename}
      </p>
    </div>,
    document.body,
  );
}
