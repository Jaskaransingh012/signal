"use client";

export function ComingSoonModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/35 p-4">
      <section
        role="dialog"
        aria-label="Video calls"
        className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl"
      >
        <h2 className="text-lg font-semibold">Video calls coming soon</h2>
        <button
          autoFocus
          type="button"
          onClick={onClose}
          className="mt-5 rounded-full bg-[#2C6BED] px-4 py-2 text-sm font-semibold text-white"
        >
          Close
        </button>
      </section>
    </div>
  );
}
