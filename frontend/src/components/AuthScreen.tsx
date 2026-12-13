"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, MessageCircle, ShieldCheck } from "lucide-react";
import { api, type LoginResult } from "@/lib/api";
import { signDemoDeviceChallenge } from "@/lib/crypto/demoDevice";
import { useAuthStore } from "@/store/useAuthStore";

type Step =
  | "identifier"
  | "demo-phone"
  | "code"
  | "demo"
  | "demo-pin"
  | "pin"
  | "profile"
  | "login"
  | "register";
const initialStep =
  process.env.NEXT_PUBLIC_DEMO_OTP === "1" ? "demo-phone" : "identifier";
const titles = {
  identifier: "Welcome to Signal",
  "demo-phone": "Sign in with your phone number",
  code: "Enter your code",
  demo: "Enter your demo code",
  "demo-pin": "Enter your private PIN",
  pin: "Enter your Signal PIN",
  profile: "Set up your profile",
  login: "Sign in with password",
  register: "Create a password account",
};
const actions = {
  identifier: "Send code",
  "demo-phone": "Continue",
  code: "Verify code",
  demo: "Verify code",
  "demo-pin": "Sign in",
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
const validId = /^(?:\+[1-9][0-9]{7,14}|[^\s@]+@[^\s@]+\.[a-z]{2,})$/;
const validPhone = /^\+[1-9][0-9]{7,14}$/;
const digits = (value: string) => value.replace(/[^0-9]/g, "").slice(0, 6);
const pad = (n: number) => String(n).padStart(2, "0");

function CodeInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (code: string) => void;
}) {
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  function edit(index: number, text: string) {
    const next = value.padEnd(6, " ").split("");
    next.splice(index, text.length || 1, ...(text || " "));
    onChange(next.slice(0, 6).join("").trimEnd());
  }
  return (
    <div
      className="grid grid-cols-6 gap-2"
      role="group"
      aria-label="Six-digit code"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <input
          key={index}
          ref={(element) => {
            boxes.current[index] = element;
          }}
          autoFocus={index === 0}
          aria-label={
            index === 0 ? "Verification code" : `Code digit ${index + 1}`
          }
          autoComplete={index === 0 ? "one-time-code" : "off"}
          inputMode="numeric"
          value={value[index]?.trim() ?? ""}
          onFocus={(event) => event.currentTarget.select()}
          onClick={(event) => event.currentTarget.select()}
          onChange={(event) => {
            const input = digits(event.target.value);
            const offset = input.length === 6 ? 0 : index;
            edit(offset, input);
            if (input)
              boxes.current[Math.min(offset + input.length, 5)]?.focus();
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              boxes.current[
                index + (event.key === "ArrowLeft" ? -1 : 1)
              ]?.focus();
            } else if (event.key === "Backspace") {
              event.preventDefault();
              const previous =
                value[index]?.trim() || index === 0 ? index : index - 1;
              edit(previous, "");
              boxes.current[previous]?.focus();
            }
          }}
          onPaste={(event) => {
            event.preventDefault();
            const input = digits(event.clipboardData.getData("text"));
            const offset = input.length === 6 ? 0 : index;
            edit(offset, input);
            boxes.current[Math.min(offset + input.length, 5)]?.focus();
          }}
          className="h-14 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 text-center text-2xl font-semibold tabular-nums focus:border-blue-600 focus:bg-blue-50 focus:outline-none"
        />
      ))}
    </div>
  );
}

export function AuthScreen() {
  const [step, setStep] = useState<Step>(initialStep),
    [identifier, setIdentifier] = useState(""),
    [code, setCode] = useState(""),
    [pin, setPin] = useState(""),
    [name, setName] = useState(""),
    [username, setUsername] = useState(""),
    [color, setColor] = useState(colors[0]),
    [token, setToken] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [deadline, setDeadline] = useState(0),
    [clock, setClock] = useState(0),
    [expired, setExpired] = useState(false);
  const [demoPinAvailable, setDemoPinAvailable] = useState(false);
  const [useDemoPin, setUseDemoPin] = useState(false);
  const [phoneMode, setPhoneMode] = useState<
    "login" | "register" | undefined
  >();
  const id = identifier.trim().toLowerCase();
  const demoPhone = id.replace(/[\s()-]/g, "");
  const phoneStep = step === "demo-phone";
  const valid = phoneStep ? validPhone.test(demoPhone) : validId.test(id);
  const remaining = Math.max(0, Math.ceil((deadline - clock) / 1000));
  const cooldown = Math.max(0, remaining - 270);
  useEffect(() => {
    const show = useAuthStore.getState().expired;
    setExpired(show);
    const timeout = setTimeout(() => setExpired(false), 6000);
    return () => {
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
    const result = await api.otp(value, phoneMode);
    setIdentifier(value);
    setClock(Date.now());
    setDeadline(Date.now() + 1000 * result.expires_in_seconds);
    change("code");
  }
  async function sendDemo() {
    const result = await api.requestDemoOtp(demoPhone);
    setDemoPinAvailable(!!result.pin_available);
    setUseDemoPin(!!result.pin_available);
    change("demo");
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
        case "demo-phone":
          return sendDemo();
        case "code":
          return finish(await api.verify(id, code));
        case "demo": {
          const result = await api.demoOtp(
            demoPhone,
            undefined,
            code,
            useDemoPin,
          );
          if ("requires_demo_pin" in result) {
            setToken(result.demo_pin_challenge);
            change("demo-pin");
            return;
          }
          if ("requires_device_proof" in result) {
            const signature = await signDemoDeviceChallenge(result);
            return finish(
              await api.verifyDemoDevice(result.device_challenge, signature),
            );
          }
          return finish(result);
        }
        case "pin":
          return finish(await api.verifyPin(token, pin));
        case "demo-pin":
          return finish(await api.verifyDemoPIN(token, pin));
        case "profile":
          return finish(
            await api.complete(
              token,
              name.trim(),
              color,
              username.trim().toLowerCase(),
            ),
          );
        default:
          return finish(await api.password(step === "register", form));
      }
    });
  }
  const blocked =
    busy ||
    ((step === "identifier" || phoneStep) && !valid) ||
    (step === "code" && (!remaining || !/^\d{6}$/.test(code))) ||
    (step === "demo" && !/^\d{6}$/.test(code)) ||
    (step === "profile" &&
      (!name.trim() || !/^[a-z0-9_]{3,32}$/.test(username))) ||
    (step === "demo-pin" && pin.length !== 6) ||
    (step === "pin" && pin.length < 4);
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
        {step !== initialStep && (
          <button
            type="button"
            aria-label="Back"
            disabled={busy}
            onClick={() => change(initialStep)}
            className="absolute left-6 top-7 rounded-full bg-slate-100 p-2"
          >
            <ArrowLeft size={18} />
          </button>
        )}
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-[#2c6bed] text-white">
          {step === "pin" || step === "demo-pin" ? (
            <ShieldCheck size={31} />
          ) : (
            <MessageCircle size={31} />
          )}
        </div>
        <h1 className="text-center text-2xl font-bold tracking-tight">
          {titles[step]}
        </h1>
        {(step === "identifier" || phoneStep) && (
          <>
            <label className="block text-sm font-medium">
              {phoneStep ? "Phone number" : "Phone number or email"}
              <input
                autoFocus
                autoComplete={phoneStep ? "tel" : "username"}
                type={phoneStep ? "tel" : "text"}
                required
                autoCapitalize="none"
                spellCheck={false}
                value={identifier}
                onChange={(e) => {
                  setIdentifier(e.target.value);
                  setError("");
                }}
                aria-invalid={!!id && !valid}
                placeholder={
                  phoneStep ? "+91 98765 43210" : "Phone number or email"
                }
                maxLength={phoneStep ? 25 : 92}
                className={input}
              />
              <span
                className={`mt-2 block text-xs font-normal ${id && !valid ? "text-red-700" : "text-slate-500"}`}
              >
                {phoneStep
                  ? "Include the country code. Other users can find your demo profile by this number."
                  : "Use an international phone number or an email address."}
              </span>
            </label>
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            )}
            {step === "identifier" && (
              <div className="flex gap-4 text-sm text-blue-700">
                <button
                  type="button"
                  aria-pressed={phoneMode === "login"}
                  onClick={() => {
                    setPhoneMode("login");
                    setError("");
                  }}
                >
                  Sign in instead
                </button>
                <button
                  type="button"
                  aria-pressed={phoneMode === "register"}
                  onClick={() => {
                    setPhoneMode("register");
                    setError("");
                  }}
                >
                  Register a new account
                </button>
              </div>
            )}
          </>
        )}
        {step === "code" && (
          <>
            <p className="text-center text-sm text-slate-600">
              Use the six-digit code for <strong>{id}</strong>.
            </p>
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
            <label className="block text-sm">
              Username
              <input
                required
                autoComplete="username"
                pattern="[a-z0-9_]{3,32}"
                minLength={3}
                maxLength={32}
                value={username}
                onChange={(event) =>
                  setUsername(event.target.value.toLowerCase())
                }
                className={input}
              />
            </label>
          </>
        )}
        {step === "demo" && (
          <>
            <p className="text-sm text-slate-600">
              Enter the demo code <strong>123456</strong>.
            </p>
            <CodeInput value={code} onChange={setCode} />
            {demoPinAvailable && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={!useDemoPin}
                  onChange={(event) => setUseDemoPin(!event.target.checked)}
                />
                Use this browser’s saved key
              </label>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => run(sendDemo)}
              className="text-xs font-semibold text-blue-700"
            >
              Resend code
            </button>
          </>
        )}
        {step === "profile" && (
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
        )}
        {(step === "pin" || step === "demo-pin") && (
          <label className="block text-sm">
            Signal PIN
            <input
              type="password"
              autoFocus
              autoComplete="off"
              inputMode="numeric"
              pattern={step === "demo-pin" ? "[0-9]{6}" : "[0-9]{4,6}"}
              placeholder={step === "demo-pin" ? "6 digits" : "4–6 digits"}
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
        {error && step !== "identifier" && !phoneStep && (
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
        {(step === initialStep || step === "login") && (
          <button
            disabled={busy}
            className="block w-full text-center text-sm font-medium text-blue-700"
            type="button"
            onClick={() => change(step === initialStep ? "login" : "register")}
          >
            {step === initialStep
              ? "Use a password instead"
              : "Create a password account"}
          </button>
        )}
        <p className="text-center text-xs leading-5 text-slate-500">
          New messages sent with browser encryption are protected on your
          device. Stories are shared with the audience you select.
        </p>
      </form>
    </main>
  );
}
