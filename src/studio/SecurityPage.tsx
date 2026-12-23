import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { get, post } from "@/api";
import { BackupCodes, TwoStepSetup } from "@/auth/TwoStep";

interface Security {
  twoStep: boolean;
  required: boolean;
  backupCodesLeft: number;
  trustedDevices: number;
  sessions: { created: number; ip: string; device: string; current: boolean }[];
}

const when = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * A person's own account security: two-step verification (a code from their phone on top of the
 * password), their backup codes, and where their account is signed in.
 */
export default function SecurityPage() {
  const [view, setView] = useState<Security | null>(null);
  const [setting, setSetting] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await get<Security>("/api/auth/security"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not read your security settings.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  /** Actions that change the account ask for the password again. */
  async function withPassword<T>(what: string, path: string): Promise<T | null> {
    const password = window.prompt(`${what}\n\nType your password to confirm.`);
    if (!password) return null;
    setBusy(true);
    try {
      return await post<T>(path, { password });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not work.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    const r = await withPassword<{ ok: boolean }>(
      "Turn two-step verification off? Your account will be protected by the password alone.",
      "/api/auth/two-step/disable",
    );
    if (r) {
      toast.success("Two-step verification is off.");
      await load();
    }
  }

  async function newCodes() {
    const r = await withPassword<{ backupCodes: string[] }>(
      "Make a new set of backup codes? The old ones stop working.",
      "/api/auth/two-step/backup-codes",
    );
    if (r) setCodes(r.backupCodes);
  }

  async function signOutOthers() {
    if (!window.confirm("Sign this account out on every other browser and phone?")) return;
    setBusy(true);
    try {
      const r = await post<{ ended: number }>("/api/auth/sign-out-others");
      toast.success(
        r.ended
          ? `Signed out in ${r.ended} other place${r.ended === 1 ? "" : "s"}.`
          : "No other sign-ins were open.",
      );
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  if (!view) return <div className="nx nx-enter" aria-busy="true" />;
  return (
    <div className="nx nx-enter">
      <div className="nx-head">
        <div>
          <h1>Security</h1>
          <p>
            Two walls protect your account: your password, and a code from your phone that changes
            every 30 seconds. Someone who learns the password still cannot get in without the phone.
          </p>
        </div>
      </div>

      <section className="sec-card">
        <div className="sec-title">
          <h2>Two-step verification</h2>
          {view.twoStep ? (
            <span className="nx-chip nx-ok">On</span>
          ) : (
            <span className="nx-chip nx-warn">Off</span>
          )}
          {view.required && <span className="nx-chip">Required in this workspace</span>}
        </div>
        {codes ? (
          <BackupCodes
            codes={codes}
            onDone={() => {
              setCodes(null);
              void load();
            }}
          />
        ) : view.twoStep ? (
          <>
            <p>
              Signing in asks for your password and then a code from your authenticator app. On a
              browser you chose to trust, the code is asked again after 30 days.
            </p>
            <p className="nx-muted">
              {view.backupCodesLeft} backup code{view.backupCodesLeft === 1 ? "" : "s"} left ·{" "}
              {view.trustedDevices} trusted browser{view.trustedDevices === 1 ? "" : "s"}
            </p>
            <div className="sec-actions">
              <button className="nx-btn" disabled={busy} onClick={() => void newCodes()}>
                New backup codes
              </button>
              {!view.required && (
                <button className="nx-btn nx-quiet" disabled={busy} onClick={() => void turnOff()}>
                  Turn off
                </button>
              )}
            </div>
          </>
        ) : setting ? (
          <TwoStepSetup
            onDone={() => {
              setSetting(false);
              toast.success("Two-step verification is on.");
              void load();
            }}
          />
        ) : (
          <>
            <p>
              Your account is protected by the password alone. Turn this on and signing in will also
              ask for a code from an app on your phone. It takes about two minutes.
            </p>
            <div className="sec-actions">
              <button className="nx-btn nx-primary" onClick={() => setSetting(true)}>
                Turn on two-step verification
              </button>
            </div>
          </>
        )}
      </section>

      <section className="sec-card">
        <div className="sec-title">
          <h2>Where you are signed in</h2>
        </div>
        <ul className="sec-list">
          {view.sessions.map((s, i) => (
            <li key={i}>
              <b>{s.device || "Browser"}</b>
              <span className="nx-muted">
                since {when(s.created)}
                {s.ip ? ` · ${s.ip}` : ""}
              </span>
              {s.current && <span className="nx-chip nx-ok">This browser</span>}
            </li>
          ))}
        </ul>
        <div className="sec-actions">
          <button
            className="nx-btn"
            disabled={busy || view.sessions.length < 2}
            onClick={() => void signOutOthers()}
          >
            Sign out everywhere else
          </button>
        </div>
      </section>
    </div>
  );
}
