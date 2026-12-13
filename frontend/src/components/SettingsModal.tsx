"use client";
import { useEffect, useState } from "react";
import { Keyboard, Monitor, ShieldCheck } from "lucide-react";
import { api, type Device } from "@/lib/api";
import type { User } from "@/types";
import { Modal } from "./Modal";
import { formatContactPhone } from "./ContactIdentity";

const tabs = ["Profile", "Privacy", "Active Sessions"] as const;
const field =
  "mt-1 block w-full rounded-xl border border-slate-300 p-2.5 text-sm focus:outline-blue-600";
const button =
  "rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50";
export function SettingsModal({
  user,
  onUpdate,
  onLogout,
  onClose,
  onShortcuts,
}: {
  user: User;
  onUpdate: (u: User) => void;
  onLogout: (all?: boolean) => void;
  onClose: () => void;
  onShortcuts: () => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Profile");
  const [name, setName] = useState(user.display_name),
    [bio, setBio] = useState(user.bio);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const [pin, setPin] = useState(""),
    [current, setCurrent] = useState(""),
    [edit, setEdit] = useState<"set" | "remove" | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  useEffect(() => {
    if (tab !== "Active Sessions") return;
    let disposed = false;
    async function load() {
      try {
        const devices = await api.devices();
        if (!disposed) setDevices(devices);
      } catch (e) {
        if (!disposed) setError((e as Error).message);
      }
    }
    void load();
    const timer = setInterval(load, 15000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [tab]);
  function reset() {
    setEdit(null);
    setPin("");
    setCurrent("");
    setError("");
    setNotice("");
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function pinField(label: string, value: string, change: (s: string) => void) {
    const demoNewPin = !!user.demo_phone_number && label === "New PIN";
    return (
      <label className="block text-sm">
        {label}
        <input
          type="password"
          inputMode="numeric"
          required
          autoComplete="off"
          pattern={demoNewPin ? "[0-9]{6}" : "[0-9]{4,6}"}
          value={value}
          onChange={(e) =>
            change(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))
          }
          placeholder={demoNewPin ? "6 digits" : "4–6 digits"}
          className={field}
        />
      </label>
    );
  }
  return (
    <Modal title="Settings" onClose={onClose}>
      <button
        type="button"
        onClick={onShortcuts}
        className="mb-3 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-[#2359bd] hover:bg-[#edf3ff]"
      >
        <Keyboard size={17} /> Keyboard Shortcuts
      </button>
      <div className="mb-5 flex gap-1 rounded-xl bg-slate-100 p-1">
        {tabs.map((t) => (
          <button
            key={t}
            disabled={busy}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              reset();
            }}
            className={`flex-1 whitespace-nowrap rounded-lg px-2 py-2 text-xs font-semibold ${tab === t ? "bg-white text-blue-700 shadow-sm" : "text-slate-600"}`}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="max-h-[56vh] space-y-4 overflow-y-auto px-1 py-1">
        {tab === "Profile" && (
          <>
            <p className="text-sm text-slate-500">
              {user.demo_phone_number
                ? formatContactPhone(user.demo_phone_number)
                : `@${user.username}`}
            </p>
            <label className="block text-sm">
              Display name
              <input
                value={name}
                maxLength={60}
                className={field}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              Bio
              <textarea
                value={bio}
                maxLength={200}
                className={field}
                onChange={(e) => setBio(e.target.value)}
              />
            </label>
            <button
              className={button}
              disabled={busy || !name.trim()}
              onClick={() =>
                run(async () => {
                  onUpdate(
                    await api.profile({ display_name: name.trim(), bio }),
                  );
                  onClose();
                })
              }
            >
              Save profile
            </button>
          </>
        )}
        {tab === "Privacy" && (
          <>
            <div className="flex items-center gap-2">
              <ShieldCheck className="shrink-0 text-blue-700" size={20} />
              <strong className="flex-1 text-sm">
                Signal Registration Lock PIN
              </strong>
              <button
                role="switch"
                aria-label="Registration Lock"
                aria-checked={!!user.pin_enabled}
                disabled={!!user.has_pin && !user.can_remove_pin}
                onClick={() => {
                  reset();
                  setEdit(user.pin_enabled ? "remove" : "set");
                }}
                className={`flex h-6 w-11 shrink-0 items-center rounded-full p-1 ${user.pin_enabled ? "justify-end bg-blue-600" : "bg-slate-300"}`}
              >
                <span className="h-4 w-4 rounded-full bg-white" />
              </button>
            </div>
            <p className="text-sm leading-5 text-slate-600">
              {user.demo_phone_number
                ? "Set a private six-digit PIN to open the same account on another device. Choose a PIN different from the demo code."
                : "Require a PIN on your next sign-in. Keep it safe. There is no PIN recovery."}
            </p>
            {!edit && (
              <div className="flex gap-4 text-sm font-semibold text-blue-700">
                <button onClick={() => setEdit("set")}>
                  {user.pin_enabled ? "Change PIN" : "Set PIN"}
                </button>
                {user.pin_enabled && user.can_remove_pin && (
                  <button
                    className="text-red-700"
                    onClick={() => setEdit("remove")}
                  >
                    Remove PIN
                  </button>
                )}
              </div>
            )}
            {edit && (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    const result =
                      edit === "remove"
                        ? await api.removePin(current)
                        : await api.setPin(pin, current || undefined);
                    onUpdate(result);
                    reset();
                    setNotice(
                      result.pin_enabled
                        ? "Your PIN was saved."
                        : "Registration Lock is off.",
                    );
                  });
                }}
              >
                {user.pin_enabled &&
                  pinField("Current PIN", current, setCurrent)}
                {edit === "set" && pinField("New PIN", pin, setPin)}
                <button className={button} disabled={busy}>
                  {edit === "remove" ? "Confirm removal" : "Save PIN"}
                </button>
                <button type="button" onClick={reset} className="ml-4 text-sm">
                  Cancel
                </button>
              </form>
            )}
          </>
        )}
        {tab === "Active Sessions" && (
          <>
            <h3 className="text-sm font-semibold">Linked devices</h3>
            {!devices && <p className="text-sm">Loading sessions…</p>}
            {devices?.map((d) => (
              <div key={d.id} className="flex items-center gap-3 border-b pb-3">
                <Monitor size={18} className="shrink-0 text-slate-500" />
                <div className="min-w-0 flex-1 text-xs text-slate-600">
                  {d.current && (
                    <strong className="text-blue-700">This device</strong>
                  )}
                  <p className="break-words" title={d.user_agent}>
                    {d.user_agent}
                  </p>
                  <p>
                    {d.ip_address} · {new Date(d.created_at).toLocaleString()}
                  </p>
                </div>
                <button
                  className="text-sm font-medium text-red-700"
                  disabled={busy}
                  onClick={() =>
                    d.current
                      ? onLogout()
                      : run(async () => {
                          await api.revoke(d.id);
                          setDevices(await api.devices());
                          setNotice("Device revoked.");
                        })
                  }
                >
                  Revoke
                </button>
              </div>
            ))}
            <button
              className="text-sm font-semibold text-red-700"
              onClick={() => onLogout(true)}
            >
              Sign out of all devices
            </button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm text-green-700">
          {notice}
        </p>
      )}
      <button
        className="mt-6 text-sm font-medium text-red-700"
        onClick={() => onLogout()}
      >
        Log out
      </button>
    </Modal>
  );
}
