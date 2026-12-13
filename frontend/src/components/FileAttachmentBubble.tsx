"use client";
import { Download } from "lucide-react";
import type { Attachment } from "@/types";
import { useAuthenticatedMedia } from "@/hooks/useAuthenticatedMedia";

const formatSize = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;

export function FileAttachmentBubble({
  item,
  own,
}: {
  item: Attachment;
  own: boolean;
}) {
  const { blobUrl, loading, error, downloadFile } = useAuthenticatedMedia(
    item.url,
    item.decryption,
  );
  const badge =
    /[^.]\.([a-z0-9]{1,5})$/i.exec(item.original_filename)?.[1].toUpperCase() ??
    "FILE";

  return (
    <div
      className={`flex min-w-[230px] max-w-[320px] items-center gap-3 rounded-xl p-2.5 ${own ? "bg-white/15" : "bg-white/80"}`}
    >
      <span
        className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${own ? "bg-white/20 text-white" : "bg-[#dfe8ff] text-[#2C6BED]"}`}
      >
        <span className="text-[10px] font-bold">{badge}</span>
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={`truncate text-sm font-medium ${own ? "text-white" : "text-[#1b1b1b]"}`}
          title={item.original_filename}
        >
          {item.original_filename}
        </p>
        <p className={`text-xs ${own ? "text-white/80" : "text-[#5e5e5e]"}`}>
          {error ||
            `${formatSize(item.size_bytes)}${loading ? " · Loading…" : ""}`}
        </p>
      </div>
      <button
        type="button"
        title={`Download ${item.original_filename}`}
        disabled={!blobUrl}
        onClick={() => downloadFile(item.original_filename)}
        className={`grid h-8 w-8 shrink-0 place-items-center rounded-full transition disabled:opacity-40 ${own ? "text-white hover:bg-white/20" : "text-[#2C6BED] hover:bg-black/5"}`}
      >
        <Download size={17} />
      </button>
    </div>
  );
}
