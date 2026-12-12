"use client";
import { X } from "lucide-react";
export function Modal({
  title,
  children,
  onClose,
  layer = "modal",
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  layer?: "modal" | "shortcuts";
}) {
  return (
    <div
      className={`fixed inset-0 grid place-items-center bg-black/40 p-4 ${layer === "shortcuts" ? "z-[110]" : "z-50"}`}
      onMouseDown={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-escape-dialog={layer}
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-lg font-bold">{title}</h2>
          <button
            type="button"
            autoFocus={layer === "shortcuts"}
            data-escape-close
            onClick={onClose}
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
