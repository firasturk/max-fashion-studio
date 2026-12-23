import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { KeyRound, LoaderCircle, Moon, ShieldCheck, Sun } from "lucide-react";
import { useTheme } from "@/theme";
import { post } from "@/api";
import type { User } from "@shared/types";

export default function AuthScreen({
  registrationOpen,
  onSignedIn,
}: {
  registrationOpen: boolean;
  onSignedIn: (user: User) => void;
}) {
  const [theme, toggleTheme] = useTheme();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ email: "", password: "", name: "", invite: "" });
  // After a correct password, an account with two-step verification owes a code.
  const [stage, setStage] = useState<"password" | "code">("password");
  const [code, setCode] = useState("");
  const [trust, setTrust] = useState(true);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post<{ user?: User; step?: "code" }>(`/api/auth/${mode}`, form);
      if (r.user) onSignedIn(r.user);
      else if (r.step === "code") setStage("code");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { user } = await post<{ user: User }>("/api/auth/verify", { code, trust });
      onSignedIn(user);
    } catch (err) {
      const message = (err as Error).message;
      toast.error(message);
      // The ten minutes are over: back to the password.
      if (/sign in again/i.test(message)) {
        setStage("password");
        setCode("");
      }
    } finally {
      setBusy(false);
    }
  }

  const field = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) =>
      setForm((f) => ({ ...f, [key]: e.target.value })),
  });

  return (
    <div className="auth-screen">
      <button
        className="theme-button auth-theme"
        onClick={toggleTheme}
        aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      >
        {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
      </button>
      {stage === "code" ? (
        <form className="auth-card" onSubmit={verify}>
          <img
            className="max-logo"
            src={theme === "dark" ? "/logo-mark.png" : "/logo-mark-dark.png"}
            alt="Max"
            width={108}
            height={36}
          />
          <h1>Enter your code</h1>
          <p className="quality-note">
            Open your authenticator app and type the 6-digit code for Max Fashion Studio. Lost your
            phone? Type one of your backup codes instead.
          </p>
          <label className="field-label" htmlFor="code">
            Verification code
          </label>
          <input
            id="code"
            required
            autoFocus
            inputMode="text"
            autoComplete="one-time-code"
            maxLength={20}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <label className="ts-check">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
            <span>Trust this browser for 30 days</span>
          </label>
          <button className="primary" type="submit" disabled={busy || code.trim().length < 6}>
            {busy ? <LoaderCircle className="spinning" size={17} /> : <ShieldCheck size={17} />}
            Verify and sign in
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setStage("password");
              setCode("");
            }}
          >
            Back to the password
          </button>
        </form>
      ) : (
        <form className="auth-card" onSubmit={submit}>
          <img
            className="max-logo"
            src={theme === "dark" ? "/logo-mark.png" : "/logo-mark-dark.png"}
            alt="Max"
            width={108}
            height={36}
          />
          <h1>{mode === "login" ? "Sign in to Image Studio" : "Create your studio account"}</h1>
          <p className="quality-note">Private workspace for the Max Fashion creative team.</p>
          {mode === "register" && (
            <>
              <label className="field-label" htmlFor="name">
                Name
              </label>
              <input id="name" required autoComplete="name" {...field("name")} />
            </>
          )}
          <label className="field-label" htmlFor="email">
            Email
          </label>
          <input id="email" type="email" required autoComplete="email" {...field("email")} />
          <label className="field-label" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            type="password"
            required
            minLength={10}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            {...field("password")}
          />
          {mode === "register" && (
            <>
              <label className="field-label" htmlFor="invite">
                Invite code
              </label>
              <input id="invite" required autoComplete="off" {...field("invite")} />
            </>
          )}
          <button className="primary" type="submit" disabled={busy}>
            {busy ? <LoaderCircle className="spinning" size={17} /> : <KeyRound size={17} />}
            {mode === "login" ? "Sign in" : "Create account"}
          </button>
          {registrationOpen && (
            <button
              type="button"
              className="text-button"
              onClick={() => setMode((m) => (m === "login" ? "register" : "login"))}
            >
              {mode === "login"
                ? "Have an invite code? Create an account"
                : "Already registered? Sign in"}
            </button>
          )}
        </form>
      )}
    </div>
  );
}
