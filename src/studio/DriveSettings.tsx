import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { del, get, post } from "@/api";
import type { DriveState } from "./drive";

function Copy({ text, label }: { text: string; label: string }) {
  return (
    <button
      className="nx-btn nx-sm"
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => toast.success(`${label} copied`),
          () => toast.error("Copy it by hand: select the text"),
        )
      }
    >
      Copy
    </button>
  );
}

/** Connecting (or disconnecting) the Google Drive folder deliveries arrive in: a settings tab. */
export default function DriveSettings({ admin }: { admin: boolean }) {
  const [state, setState] = useState<DriveState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [editClient, setEditClient] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await get<DriveState>("/api/studio/drive"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not read the Drive connection.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function act(id: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(id);
    try {
      await fn();
      if (done) toast.success(done);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(null);
    }
  }

  async function signIn() {
    setBusy("signin");
    try {
      const { url } = await post<{ url: string }>("/api/studio/drive/signin");
      window.location.href = url;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not start the sign-in.");
      setBusy(null);
    }
  }

  if (!state) return null;
  if (state.inbox)
    return (
      <div className="nx nx-drive-settings">
        <div className="success-note">
          <span>
            Connected to{" "}
            <a
              href={`https://drive.google.com/drive/folders/${state.inbox.id}`}
              target="_blank"
              rel="noreferrer"
            >
              <b>{state.inbox.name}</b>
            </a>
            {state.account ? ` as ${state.account}` : ""}
          </span>
        </div>
        {state.error && <div className="nx-alert">{state.error}</div>}
        {admin && (
          <div className="nx-row">
            {state.error && state.client && (
              <button
                className="nx-btn nx-primary"
                disabled={busy === "signin"}
                onClick={() => void signIn()}
              >
                {busy === "signin" ? "Opening Google…" : "Sign in with Google again"}
              </button>
            )}
            <button
              className="nx-btn"
              disabled={busy === "off"}
              onClick={() =>
                window.confirm(
                  "Disconnect the Drive folder? New folders no longer appear in the studio until it is connected again. Your batches stay.",
                ) &&
                void act("off", () => del("/api/studio/drive/inbox"), "Drive folder disconnected")
              }
            >
              Disconnect Drive
            </button>
          </div>
        )}
      </div>
    );
  if (!admin)
    return (
      <div className="nx-empty">
        <b>No Drive folder is connected yet</b>
        Ask an admin to connect it here.
      </div>
    );
  return (
    <div className="nx nx-drive-settings">
      <ol className="nx-steps nx-stagger">
        {state.client ? (
          <li className="nx-done">
            <b>The Google sign-in is set up</b>
            <span>The Client ID and secret are saved in the studio.</span>
            <div className="nx-row">
              <button className="nx-btn nx-sm" onClick={() => setEditClient(true)}>
                Replace them
              </button>
            </div>
          </li>
        ) : (
          <li>
            <b>Create the Google sign-in</b>
            <span>
              In Google Cloud, signed in as the account that owns the Drive: open Google Auth
              Platform, press Get started, give the app any name, choose Internal as the audience,
              and finish. Then Clients, Create client, Web application. Under Authorized redirect
              URIs press Add URI and paste this address:
            </span>
            <div className="nx-code">
              <code>{state.redirect}</code>
              <Copy text={state.redirect} label="Address" />
            </div>
            <div className="nx-row">
              <a
                className="nx-btn"
                target="_blank"
                rel="noreferrer"
                href="https://console.cloud.google.com/auth/overview"
              >
                Open Google Auth Platform
              </a>
            </div>
          </li>
        )}
        {(!state.client || editClient) && (
          <li className="nx-sub">
            <span>
              Google then shows a Client ID and a Client secret. Paste both here. They are stored
              encrypted in the studio; never send them in a chat.
            </span>
            <div className="nx-code">
              <input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="Client ID (ends with .apps.googleusercontent.com)"
                aria-label="Client ID"
                autoComplete="off"
              />
            </div>
            <div className="nx-code">
              <input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="Client secret"
                aria-label="Client secret"
                autoComplete="off"
              />
              <button
                className="nx-btn nx-primary"
                disabled={!clientId.trim() || !clientSecret.trim() || busy === "client"}
                onClick={() =>
                  void act(
                    "client",
                    async () => {
                      await post("/api/studio/drive/client", {
                        id: clientId,
                        secret: clientSecret,
                      });
                      setClientId("");
                      setClientSecret("");
                      setEditClient(false);
                    },
                    "Saved. Now sign in with Google.",
                  )
                }
              >
                {busy === "client" ? "Saving…" : "Save"}
              </button>
            </div>
          </li>
        )}
        {state.api === "on" ? (
          <li className="nx-done">
            <b>The Drive API is on</b>
            <span>Nothing to do here: the studio checked it.</span>
          </li>
        ) : (
          <li>
            <b>Switch on the Drive API</b>
            <span>
              In the same Google Cloud project, open this page and press Enable. It takes about a
              minute to take effect.
            </span>
            <div className="nx-row">
              <a
                className="nx-btn"
                target="_blank"
                rel="noreferrer"
                href={`https://console.developers.google.com/apis/api/drive.googleapis.com/overview${state.project ? `?project=${encodeURIComponent(state.project)}` : ""}`}
              >
                Open the Drive API page
              </a>
              {state.account && (
                <button
                  className="nx-btn"
                  disabled={busy === "sync"}
                  onClick={() => void act("sync", () => post("/api/studio/drive/check"))}
                >
                  I pressed Enable, check again
                </button>
              )}
            </div>
          </li>
        )}
        {state.account ? (
          <li className="nx-done">
            <b>Signed in to Google Drive</b>
            <span>
              The studio reads Drive as <b className="nx-mono">{state.account}</b>, apart from the
              account that pays for images.
            </span>
            <div className="nx-row">
              <button
                className="nx-btn nx-sm nx-quiet"
                onClick={() =>
                  void act(
                    "out",
                    () => del("/api/studio/drive/account"),
                    "Signed out of Google Drive",
                  )
                }
              >
                Sign out
              </button>
            </div>
          </li>
        ) : (
          <li>
            <b>Sign in with Google</b>
            <span>
              Choose the account that owns the Drive and allow access. The studio sees the folders
              that account sees; nothing has to be shared.
            </span>
            <div className="nx-row">
              <button
                className="nx-btn nx-primary"
                disabled={!state.client || busy === "signin"}
                onClick={() => void signIn()}
              >
                {busy === "signin" ? "Opening Google…" : "Sign in with Google"}
              </button>
            </div>
          </li>
        )}
        <li>
          <b>Choose the deliveries folder</b>
          <span>
            Let the studio create its own folders in your Drive (Max Fashion Studio, with 1 - Inbox
            and 2 - Approved inside), or paste the link of a folder you already use.
          </span>
          <div className="nx-row">
            <button
              className="nx-btn nx-primary"
              disabled={!state.account || busy === "setup"}
              onClick={() =>
                void act(
                  "setup",
                  () => post("/api/studio/drive/setup"),
                  "Folders created in your Drive",
                )
              }
            >
              {busy === "setup" ? "Creating…" : "Create the folders for me"}
            </button>
          </div>
          <div className="nx-code">
            <input
              id="drive-link"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/…"
              aria-label="Drive folder link"
            />
            <button
              className="nx-btn nx-primary"
              disabled={!state.account || !link.trim() || busy === "connect"}
              onClick={() =>
                void act(
                  "connect",
                  () => post("/api/studio/drive/inbox", { link }),
                  "Drive folder connected",
                )
              }
            >
              {busy === "connect" ? "Connecting…" : "Connect"}
            </button>
          </div>
        </li>
      </ol>
    </div>
  );
}
