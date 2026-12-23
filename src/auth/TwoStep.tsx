import { useEffect, useMemo, useState, type FormEvent } from "react";
import qrcode from "qrcode-generator";
import { toast } from "sonner";
import { Check, Copy, LoaderCircle } from "lucide-react";
import { post } from "@/api";

/** A QR code drawn here in the page, so the secret in it never leaves the browser. */
export function QrCode({ value, size = 184 }: { value: string; size?: number }) {
  const { path, count } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let row = 0; row < n; row++)
      for (let col = 0; col < n; col++) if (qr.isDark(row, col)) d += `M${col} ${row}h1v1h-1z`;
    return { path: d, count: n };
  }, [value]);
  const quiet = 3;
  return (
    <svg
      className="ts-qr"
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${count + quiet * 2} ${count + quiet * 2}`}
      role="img"
      aria-label="QR code for your authenticator app"
      shapeRendering="crispEdges"
    >
      <rect
        x={-quiet}
        y={-quiet}
        width={count + quiet * 2}
        height={count + quiet * 2}
        fill="#fff"
      />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** One-time backup codes, shown once after setup or when a new set is made. */
export function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      toast.success("Backup codes copied.");
    } catch {
      toast.error("Could not copy. Select the codes and copy them by hand.");
    }
  }
  return (
    <div className="ts-block">
      <h2>Save your backup codes</h2>
      <p className="quality-note">
        If your phone is lost or the app is gone, one of these codes signs you in instead. Each
        works once. They are shown only now: keep them somewhere safe, not in this browser.
      </p>
      <ul className="ts-codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="ts-row">
        <button type="button" className="secondary" onClick={() => void copy()}>
          <Copy size={15} /> Copy the codes
        </button>
        <button type="button" className="primary" onClick={onDone}>
          <Check size={16} /> I saved them
        </button>
      </div>
    </div>
  );
}

/**
 * Turning two-step verification on: add the studio to an authenticator app (scan the QR code or
 * type the key), prove it with the first code, then save the backup codes.
 */
export function TwoStepSetup({ onDone }: { onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    post<{ secret: string; uri: string }>("/api/auth/two-step/begin")
      .then(setSetup)
      .catch((e) => setError((e as Error).message));
  }, []);

  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post<{ backupCodes: string[] }>("/api/auth/two-step/enable", { code });
      setCodes(r.backupCodes);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (codes) return <BackupCodes codes={codes} onDone={onDone} />;
  if (error) return <p className="ts-error">{error}</p>;
  if (!setup)
    return (
      <p className="quality-note" aria-busy="true">
        Preparing…
      </p>
    );
  return (
    <form className="ts-block" onSubmit={confirm}>
      <ol className="ts-steps">
        <li>
          Open an authenticator app on your phone: Google Authenticator, Microsoft Authenticator or
          1Password all work.
        </li>
        <li>
          Add an account in the app and scan this code.
          <div className="ts-qrwrap">
            <QrCode value={setup.uri} />
          </div>
          <small>
            Cannot scan? Type this key into the app instead: <code>{setup.secret}</code>
          </small>
        </li>
        <li>
          <label htmlFor="ts-code">Type the 6-digit code the app shows now.</label>
          <input
            id="ts-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            required
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </li>
      </ol>
      <button className="primary" type="submit" disabled={busy || code.trim().length < 6}>
        {busy ? <LoaderCircle className="spinning" size={16} /> : <Check size={16} />}
        Turn on two-step verification
      </button>
    </form>
  );
}
