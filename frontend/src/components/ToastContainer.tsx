"use client";
import { useEffect } from "react";
import { useChatStore } from "@/store/useChatStore";
export function ToastContainer() {
  const toast = useChatStore((s) => s.toast),
    setToast = useChatStore((s) => s.setToast);
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3500);
      return () => clearTimeout(timer);
    }
  }, [toast, setToast]);
  return toast ? (
    <div
      role="status"
      className="fixed bottom-6 right-6 z-50 rounded-xl bg-[#252525] px-5 py-3 text-sm text-white shadow-xl"
    >
      {toast}
    </div>
  ) : null;
}
