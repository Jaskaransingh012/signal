"use client";

import { useState, type FormEvent } from "react";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import type { User } from "@/types";

export function CreatePINScreen({ user }: { user: User }) {
  const [pin, setPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const demo = !!user.demo_phone_number;
  const pattern = demo ? "[0-9]{6}" : "[0-9]{4,6}";
  const valid = new RegExp("^" + pattern + "$").test(pin);
  const numeric = (value: string) => value.replace(/\D/g, "").slice(0, 6);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !valid || pin !== confirmation) return;
    const session = useAuthStore.getState().session;
    setBusy(true);
    setError("");
    try {
      const updated = await api.setPin(pin);
      if (useAuthStore.getState().session !== session) return;
      useAuthStore.getState().setUser(updated);
      history.replaceState(null, "", "/chat");
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not save the PIN.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[#f3f6fc] p-4 text-slate-900">
      <form
        onSubmit={submit}
        className="w-full max-w-[440px] space-y-5 rounded-3xl bg-white p-7 shadow-xl"
      >
        <ShieldCheck size={32} className="mx-auto text-[#2c6bed]" />
        <h1 className="text-center text-2xl font-bold">
          Create your Signal PIN
        </h1>
        <p className="text-sm text-slate-600">
          Create a {demo ? "private six-digit" : "4–6 digit"} Signal PIN. You’ll
          need this PIN whenever you sign in on a new device.
        </p>
        {demo && (
          <p className="text-sm text-slate-600">
            Choose a PIN different from the shared demo code.
          </p>
        )}
        {(
          [
            ["Signal PIN", pin, setPin],
            ["Confirm PIN", confirmation, setConfirmation],
          ] as const
        ).map(([label, value, change]) => (
          <label className="block text-sm font-medium" key={label}>
            {label}
            <input
              autoFocus={label === "Signal PIN"}
              autoComplete="new-password"
              required
              type={visible ? "text" : "password"}
              value={value}
              pattern={pattern}
              inputMode="numeric"
              maxLength={6}
              onChange={(event) => change(numeric(event.target.value))}
              className="mt-2 block w-full rounded-xl border border-slate-300 p-3 text-base"
            />
          </label>
        ))}
        <button
          type="button"
          onClick={() => setVisible(!visible)}
          className="flex items-center gap-2 text-sm font-medium text-blue-700"
        >
          {visible ? <EyeOff size={17} /> : <Eye size={17} />}{" "}
          {visible ? "Hide PIN" : "Show PIN"}
        </button>
        {confirmation && confirmation !== pin && (
          <p className="text-sm text-red-700">The PINs must match.</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={!valid || confirmation !== pin || busy}
          className="w-full rounded-xl bg-[#2c6bed] p-3 font-semibold text-white disabled:opacity-50"
        >
          {busy ? "Saving…" : "Create PIN"}
        </button>
        <button
          type="button"
          disabled={busy}
          className="block text-sm text-slate-600"
          onClick={async () => {
            try {
              await api.logout();
            } finally {
              useAuthStore.getState().clear();
            }
          }}
        >
          Sign out
        </button>
      </form>
    </main>
  );
}
