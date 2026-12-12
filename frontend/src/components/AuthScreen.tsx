"use client";
import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ChevronDown,
  MessageCircle,
  ShieldCheck,
} from "lucide-react";
import { api, type LoginResult, type Demo } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";

type Step = "identifier" | "code" | "pin" | "profile" | "login" | "register";
const titles = {
  identifier: "Welcome to Signal",
  code: "Enter your code",
  pin: "Enter your Signal PIN",
  profile: "Set up your profile",
  login: "Sign in with password",
  register: "Create a password account",
};
const actions = {
  identifier: "Send code",
  code: "Verify code",
  pin: "Verify PIN",
  profile: "Finish setup",
  login: "Sign in",
  register: "Create account",
};
const colors = [
  "#2C6BED",
  "#7851B9",
  "#AE426C",
  "#C56327",
  "#16796E",
  "#46617F",
];
const input =
  "mt-2 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100";
const validId = /^(?:\+[1-9][0-9]{7,14}|[a-z0-9_]{3,30})$/;
const digits = (value: string) => value.replace(/[^0-9]/g, "").slice(0, 6);
const pad = (n: number) => String(n).padStart(2, "0");

function CodeInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (code: string) => void;
}) {
  return (
    <label className="relative grid grid-cols-6 gap-2 rounded-xl focus-within:ring-2 focus-within:ring-blue-200 focus-within:ring-offset-4">
      <input
        autoFocus
        aria-label="Verification code"
        autoComplete="one-time-code"
        inputMode="numeric"
        pattern="[0-9]{6}"
        required
        value={value}
        onChange={(e) => onChange(digits(e.target.value))}
        onPaste={(e) => {
          e.preventDefault();
          onChange(digits(e.clipboardData.getData("text")));
        }}
        className="absolute inset-0 z-10 h-full w-full cursor-text opacity-0"
      />
      {Array.from({ length: 6 }, (_, i) => (
        <span
          key={i}
          aria-hidden
          className={`grid h-14 place-items-center rounded-xl border text-2xl font-semibold tabular-nums ${i === value.length ? "border-blue-600 bg-blue-50" : "border-slate-200 bg-slate-50"}`}
        >
          {value[i] || ""}
        </span>
      ))}
    </label>
  );
}

export function AuthScreen() {
  const [step, setStep] = useState<Step>("identifier"),
    [identifier, setIdentifier] = useState(""),
    [code, setCode] = useState(""),
    [pin, setPin] = useState(""),
    [name, setName] = useState(""),
    [color, setColor] = useState(colors[0]),
    [token, setToken] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [demos, setDemos] = useState<Demo[]>([]),
    [mock, setMock] = useState(""),
    [deadline, setDeadline] = useState(0),
    [clock, setClock] = useState(0),
    [expired, setExpired] = useState(false);
  const id = identifier.trim().toLowerCase();
  const valid = validId.test(id);
  const remaining = Math.max(0, Math.ceil((deadline - clock) / 1000));
  const cooldown = Math.max(0, remaining - 270);
  useEffect(() => {
    let disposed = false;
    api
      .demos()
      .then((users) => {
        if (!disposed) setDemos(users);
      })
      .catch(() => {});
    const show = useAuthStore.getState().expired;
    setExpired(show);
    const timeout = setTimeout(() => setExpired(false), 6000);
    return () => {
      disposed = true;
      clearTimeout(timeout);
    };
  }, []);
  useEffect(() => {
    if (step !== "code") return;
    const timer = setInterval(() => setClock(Date.now()), 500);
    return () => clearInterval(timer);
  }, [step]);
  function change(next: Step) {
    setStep(next);
    setError("");
    setCode("");
    setPin("");
    setExpired(false);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function send(value: string) {
    const result = await api.otp(value);
    setIdentifier(value);
    setClock(Date.now());
    setDeadline(Date.now() + 1000 * result.expires_in);
    setMock(result.mock_otp || "");
    change("code");
  }
  function finish(result: LoginResult) {
    if ("requires_pin" in result) {
      setToken(result.pin_challenge_token);
      change("pin");
    } else if ("requires_profile" in result) {
      setToken(result.profile_token);
      change("profile");
    } else useAuthStore.getState().accept(result);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      switch (step) {
        case "identifier":
          return send(id);
        case "code":
          return finish(await api.verify(id, code));
        case "pin":
          return finish(await api.verifyPin(token, pin));
        case "profile":
          return finish(
            await api.complete(token, name.trim(), color, pin || undefined),
          );
        default:
          return finish(await api.password(step === "register", form));
      }
    });
  }
  const blocked =
    busy ||
    (step === "identifier" && !valid) ||
    (step === "code" && (!remaining || code.length !== 6)) ||
    (step === "profile" && !name.trim()) ||
    ((step === "pin" || (step === "profile" && pin !== "")) && pin.length < 4);
  return (
    <main className="grid min-h-screen place-items-center bg-[#f3f6fc] p-4 text-slate-900">
      {expired && (
        <p
          role="status"
          className="fixed top-4 rounded-xl bg-slate-900 px-5 py-3 text-sm text-white shadow-lg"
        >
          Session expired. Please sign in again.
        </p>
      )}
      <form
        key={step}
        onSubmit={submit}
        className="relative w-full max-w-[440px] space-y-5 rounded-3xl border border-slate-100 bg-white p-7 shadow-xl shadow-blue-950/10 sm:p-9"
      >
        {step !== "identifier" && (
          <button
            type="button"
            aria-label="Back"
            disabled={busy}
            onClick={() => change("identifier")}
            className="absolute left-6 top-7 rounded-full bg-slate-100 p-2"
          >
            <ArrowLeft size={18} />
          </button>
        )}
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-[#2c6bed] text-white">
          {step === "pin" ? (
            <ShieldCheck size={31} />
          ) : (
            <MessageCircle size={31} />
          )}
        </div>
        <h1 className="text-center text-2xl font-bold tracking-tight">
          {titles[step]}
        </h1>
        {step === "identifier" && (
          <>
            <label className="block text-sm font-medium">
              Phone number or username
              <input
                autoFocus
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                aria-invalid={!!id && !valid}
                placeholder="+14155550123 or alice"
                className={input}
              />
              <span
                className={`mt-2 block text-xs font-normal ${id && !valid ? "text-red-700" : "text-slate-500"}`}
              >
                Use + and 8–15 digits, or 3–30 letters, digits or underscores.
              </span>
            </label>
            {demos.length > 0 && (
              <details className="group rounded-xl border border-slate-200">
                <summary className="flex cursor-pointer list-none items-center justify-between p-3 text-sm font-semibold text-blue-700">
                  Quick Demo Accounts
                  <ChevronDown size={17} className="group-open:rotate-180" />
                </summary>
                <div className="border-t p-1">
                  {demos.map((u) => (
                    <button
                      key={u.username}
                      disabled={busy}
                      type="button"
                      onClick={() => run(() => send(u.username))}
                      className="flex w-full items-center gap-3 rounded-lg p-2 text-left text-sm hover:bg-blue-50"
                    >
                      <span
                        className="grid h-8 w-8 place-items-center rounded-full text-xs font-semibold text-white"
                        style={{ background: u.avatar_color }}
                      >
                        {u.avatar_initials}
                      </span>
                      {u.display_name}
                      <span className="ml-auto text-xs text-slate-500">
                        @{u.username}
                      </span>
                    </button>
                  ))}
                </div>
              </details>
            )}
          </>
        )}
        {step === "code" && (
          <>
            <p className="text-center text-sm text-slate-600">
              Use the six-digit code for <strong>{id}</strong>.
            </p>
            {mock && (
              <div className="rounded-xl bg-blue-50 p-3 text-center text-sm font-semibold text-blue-800">
                Demo OTP: {mock}
              </div>
            )}
            <CodeInput value={code} onChange={setCode} />
            <div className="flex items-center justify-between text-xs tabular-nums text-slate-600">
              <span>
                {remaining
                  ? `Expires in ${pad(Math.floor(remaining / 60))}:${pad(remaining % 60)}`
                  : "Code expired"}
              </span>
              <button
                type="button"
                className="font-semibold text-blue-700 disabled:text-slate-500"
                disabled={busy || cooldown > 0}
                onClick={() => run(() => send(id))}
              >
                Resend OTP{cooldown ? ` (${cooldown}s)` : ""}
              </button>
            </div>
          </>
        )}
        {step === "profile" && (
          <>
            <label className="block text-sm">
              Display name
              <input
                autoFocus
                required
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                className={input}
              />
            </label>
            <fieldset>
              <legend className="mb-2 text-sm">Avatar color</legend>
              <div className="flex gap-3">
                {colors.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={"Choose " + c}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    className={`h-8 w-8 rounded-full ${color === c ? "ring-2 ring-blue-600 ring-offset-2" : ""}`}
                    style={{ background: c }}
                  />
                ))}
              </div>
            </fieldset>
          </>
        )}
        {(step === "profile" || step === "pin") && (
          <label className="block text-sm">
            {step === "profile"
              ? "Registration Lock PIN (optional)"
              : "Signal PIN"}
            <input
              type="password"
              autoFocus={step === "pin"}
              autoComplete="off"
              inputMode="numeric"
              pattern="[0-9]{4,6}"
              placeholder="4–6 digits"
              value={pin}
              onChange={(e) => setPin(digits(e.target.value))}
              className={input}
            />
          </label>
        )}
        {(step === "login" || step === "register") && (
          <>
            <label className="block text-sm">
              Username
              <input
                required
                name="username"
                autoComplete="username"
                className={input}
              />
            </label>
            {step === "register" && (
              <label className="block text-sm">
                Display name
                <input
                  required
                  name="display_name"
                  maxLength={60}
                  className={input}
                />
              </label>
            )}
            <label className="block text-sm">
              Password
              <input
                required
                name="password"
                type="password"
                autoComplete={
                  step === "login" ? "current-password" : "new-password"
                }
                minLength={15}
                maxLength={128}
                placeholder="At least 15 characters"
                className={input}
              />
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={blocked}
          className="w-full rounded-xl bg-[#245ed6] py-3 font-semibold text-white transition hover:bg-blue-800 disabled:opacity-50"
        >
          {busy ? "Please wait…" : actions[step]}
        </button>
        {(step === "identifier" || step === "login") && (
          <button
            disabled={busy}
            className="block w-full text-center text-sm font-medium text-blue-700"
            type="button"
            onClick={() => change(step === "identifier" ? "login" : "register")}
          >
            {step === "identifier"
              ? "Use a password instead"
              : "Create a password account"}
          </button>
        )}
        <p className="text-center text-xs leading-5 text-slate-500">
          {demos.length > 0 ? "Demo accounts are shared. " : ""}Messages are
          stored on the server without end-to-end encryption.
        </p>
      </form>
    </main>
  );
}
