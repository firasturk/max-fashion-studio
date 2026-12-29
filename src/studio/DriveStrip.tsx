import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { get, post } from "@/api";
import { costsShown } from "@shared/pricing";
import type { SkillInfo } from "@shared/types";
import type { DriveState, Folder } from "./drive";
import { skillTone } from "./tone";

const FolderPhotos = lazy(() => import("./FolderPhotos"));

type View = "waiting" | "delivered" | "imported";

function ago(ms: number): string {
  if (!ms) return "not yet";
  const m = Math.round((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/**
 * Top of the New batch page: upload from this computer, or approve delivery folders from Drive.
 * Nothing is generated before an approval.
 */
export default function DriveStrip({
  skills,
  admin,
  onOpenBatch,
  onUpload,
  onConnect,
  onCount,
}: {
  skills: SkillInfo[];
  admin: boolean;
  onOpenBatch: (id: string) => void;
  /** Opens the folder picker of this computer. */
  onUpload: () => void;
  /** Opens the Drive connection settings. */
  onConnect: () => void;
  onCount: (waiting: number) => void;
}) {
  const [state, setState] = useState<DriveState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const timer = useRef<number | undefined>(undefined);
  /** The month (top folder) being looked at; empty shows every month. */
  const [only, setOnly] = useState("");
  /** Finished folders stay out of the way unless asked for. */
  const [view, setView] = useState<View>("waiting");
  /** The folder whose photos are open. */
  const [looking, setLooking] = useState<{ id: string; name: string; skill: string } | null>(null);
  /** Folders approved since this page was opened. */
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const stopLooking = useCallback(() => setLooking(null), []);

  const load = useCallback(async () => {
    try {
      const s = await get<DriveState>("/api/studio/drive");
      setState(s);
      onCount(
        s.folders.filter((f) => f.state === "waiting" && f.tracker?.state !== "delivered").length,
      );
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(
        () => void load(),
        s.folders.some((f) => f.state === "importing") ? 4000 : 30000,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not read the Drive folders.");
    }
  }, [onCount]);

  useEffect(() => {
    void load();
    return () => window.clearTimeout(timer.current);
  }, [load]);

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

  const approve = (f: Folder, skill: string, start: boolean) =>
    act(
      f.id,
      async () => {
        await post("/api/studio/drive/approve", { folder: f.id, skill, start });
        setApproved((a) => new Set(a).add(f.id));
      },
      start
        ? `Started ${f.name}`
        : "Importing. Open the batch to change settings before generating.",
    );

  const title = (id: string) => skills.find((s) => s.id === id)?.title ?? id;

  const inbox = state?.inbox ?? null;
  const present = (state?.folders ?? []).filter((f) => f.state !== "skipped" && f.state !== "gone");
  // Delivered per the client's tracker and not being worked on here: nothing left to do with it.
  // A folder approved just now stays in view, so its batch can be opened from here.
  const kind = (f: Folder): View =>
    f.state === "imported"
      ? approved.has(f.id)
        ? "waiting"
        : "imported"
      : f.tracker?.state === "delivered" && f.state === "waiting"
        ? "delivered"
        : "waiting";
  const waiting = present.filter((f) => kind(f) === "waiting" && f.state !== "imported");
  const count = {
    delivered: present.filter((f) => kind(f) === "delivered").length,
    imported: present.filter((f) => kind(f) === "imported").length,
  };
  const every = present.filter((f) => kind(f) === view);
  const monthOf = (f: Folder) => f.path.split(" / ")[0] || "Top level";
  const months = [...new Set(every.map(monthOf))];
  const shown = only && months.includes(only) ? every.filter((f) => monthOf(f) === only) : every;
  // One section per place in Drive (a day's drop, a department), in the order the folders arrive.
  const groups: { path: string; items: Folder[] }[] = [];
  for (const f of shown) {
    const g = groups.find((x) => x.path === f.path);
    if (g) g.items.push(f);
    else groups.push({ path: f.path, items: [f] });
  }
  const sum = (list: Folder[], key: "products" | "files") => list.reduce((n, f) => n + f[key], 0);
  const skipAll = (path: string, count: number) => {
    if (!window.confirm(`Skip all ${count} folders under ${path}? You can bring them back.`))
      return;
    void act(`skip:${path}`, () => post("/api/studio/drive/skip", { path }), `Skipped ${path}`);
  };
  return (
    <div className="nx nx-drive">
      <div className="nx-drivebar">
        <button className="nx-btn nx-primary" onClick={onUpload}>
          Upload my own files
        </button>
        {inbox ? (
          <>
            <button
              className="nx-btn"
              disabled={busy === "sync"}
              onClick={() => void act("sync", () => post("/api/studio/drive/sync"))}
            >
              {busy === "sync" ? "Checking…" : "Check Drive now"}
            </button>
            <span className="nx-muted">Checked {ago(state!.lastSync)}</span>
            <span className="nx-right">
              <span className="nx-muted">
                {waiting.length
                  ? `${waiting.length} ${waiting.length === 1 ? "folder" : "folders"} · ${sum(waiting, "products")} products waiting`
                  : "No folders waiting"}
              </span>
              {(["delivered", "imported"] as const).map(
                (v) =>
                  (count[v] > 0 || view === v) && (
                    <button
                      key={v}
                      className="nx-btn nx-sm"
                      aria-pressed={view === v}
                      onClick={() => setView(view === v ? "waiting" : v)}
                    >
                      {view === v ? `Hide ${v}` : `Show ${count[v]} ${v}`}
                    </button>
                  ),
              )}
              {state!.skipped > 0 && (
                <button
                  className="nx-btn nx-sm nx-quiet"
                  disabled={busy === "unskip"}
                  onClick={() =>
                    void act(
                      "unskip",
                      () => post("/api/studio/drive/unskip"),
                      "Skipped folders are back",
                    )
                  }
                >
                  Bring back {state!.skipped} skipped
                </button>
              )}
            </span>
          </>
        ) : (
          state && (
            <span className="nx-right">
              <span className="nx-muted">Google Drive is not connected</span>
              {admin && (
                <button className="nx-btn nx-sm" onClick={onConnect}>
                  Connect Drive
                </button>
              )}
            </span>
          )
        )}
      </div>
      {state?.error && <div className="nx-alert">{state.error}</div>}
      {months.length > 1 && (
        <div className="nx-row">
          <div className="nx-seg" role="group" aria-label="Month">
            <button aria-pressed={!only} onClick={() => setOnly("")}>
              All <span className="nx-mono">{every.length}</span>
            </button>
            {months.map((m) => (
              <button key={m} aria-pressed={only === m} onClick={() => setOnly(m)}>
                {m} <span className="nx-mono">{every.filter((f) => monthOf(f) === m).length}</span>
              </button>
            ))}
          </div>
          {view === "waiting" && only && months.includes(only) && (
            <span className="nx-right">
              <button className="nx-btn nx-sm nx-quiet" onClick={() => skipAll(only, shown.length)}>
                Skip everything in {only}
              </button>
            </span>
          )}
        </div>
      )}
      {groups.map((g) => (
        <details
          className="nx-group"
          key={g.path || "top"}
          open={shown.length <= 3 || g.items.some((f) => ["importing", "failed"].includes(f.state))}
        >
          <summary>
            <span className="nx-crumbs">
              {(g.path || inbox!.name).split(" / ").map((part, i, parts) => (
                <span key={i} className={i === parts.length - 1 ? "nx-last" : ""}>
                  {part}
                </span>
              ))}
            </span>
            <span className="nx-muted">
              {g.items.length} {g.items.length === 1 ? "folder" : "folders"} ·{" "}
              {sum(g.items, "products")} products
            </span>
            {g.path && g.items.some((f) => f.state === "waiting") && (
              <button
                className="nx-btn nx-sm nx-quiet"
                onClick={(e) => {
                  e.preventDefault();
                  skipAll(g.path, g.items.length);
                }}
              >
                Skip all
              </button>
            )}
          </summary>
          <div className="nx-folders">
            {g.items.map((f) => {
              const skill = picked[f.id] ?? f.guess.skill ?? "";
              const cost = f.files * state!.pricePerImage;
              const order = [
                ...f.guess.options,
                ...skills.map((s) => s.id).filter((id) => !f.guess.options.includes(id)),
              ].filter((id) => skills.some((s) => s.id === id));
              return (
                <article className="nx-folder" key={f.id}>
                  <div className="nx-a">
                    <div>
                      <div className="nx-name">{f.name}</div>
                      {f.tracker?.state === "delivered" ? (
                        <span className="nx-chip nx-ok" title={`Tracker line: ${f.tracker.line}`}>
                          Delivered
                          {f.tracker.sent
                            ? ` ${f.tracker.sent.slice(8, 10)}/${f.tracker.sent.slice(5, 7)}`
                            : ""}
                          {f.tracker.upload ? ` · uploaded in ${f.tracker.upload}` : ""}
                        </span>
                      ) : f.tracker ? (
                        <span className="nx-chip" title={`Tracker line: ${f.tracker.line}`}>
                          In the tracker · still open
                        </span>
                      ) : (
                        <span className="nx-chip nx-warn">Not in the tracker</span>
                      )}
                    </div>
                    <div
                      className="nx-strip nx-open"
                      role="button"
                      tabIndex={0}
                      aria-label={`See all photos in ${f.name}`}
                      onClick={() => setLooking({ id: f.id, name: f.name, skill })}
                      onKeyDown={(e) =>
                        e.key === "Enter" && setLooking({ id: f.id, name: f.name, skill })
                      }
                    >
                      {f.thumbs.map((t) => (
                        <img
                          key={t}
                          src={`/api/studio/drive/thumb?id=${encodeURIComponent(t)}`}
                          alt="Photo from the folder"
                          loading="lazy"
                        />
                      ))}
                      <span className="nx-more">
                        {!f.files
                          ? "Counting the photos…"
                          : f.thumbs.length && f.files > f.thumbs.length
                            ? `+${f.files - f.thumbs.length}`
                            : `${f.files} photos`}
                      </span>
                    </div>
                    {f.state === "waiting" || f.state === "failed" ? (
                      <div className="nx-row">
                        <button
                          className="nx-btn nx-primary"
                          disabled={!skill || !f.files || busy === f.id}
                          onClick={() => void approve(f, skill, true)}
                        >
                          {f.state === "failed" ? "Try again" : "Approve and start"}
                        </button>
                        <button
                          className="nx-btn"
                          disabled={!skill || !f.files || busy === f.id}
                          onClick={() => void approve(f, skill, false)}
                        >
                          Import only
                        </button>
                        <button
                          className="nx-btn"
                          onClick={() => setLooking({ id: f.id, name: f.name, skill })}
                        >
                          See all photos
                        </button>
                        <button
                          className="nx-btn nx-quiet"
                          disabled={busy === f.id}
                          onClick={() =>
                            void act(f.id, () => post("/api/studio/drive/skip", { folder: f.id }))
                          }
                        >
                          Skip
                        </button>
                      </div>
                    ) : f.state === "importing" ? (
                      <div className="nx-progress">
                        <div className="nx-bar">
                          <i
                            style={{
                              width: `${Math.min(100, (f.imported / Math.max(1, f.files)) * 100)}%`,
                            }}
                          />
                        </div>
                        <span>
                          Importing {f.imported} of {f.files}
                        </span>
                      </div>
                    ) : (
                      <div className="nx-row">
                        <span className="nx-chip nx-ok">Imported {f.imported}</span>
                        {f.skipped > 0 && (
                          <span className="nx-chip nx-warn">{f.skipped} left out</span>
                        )}
                        {f.batch && (
                          <button className="nx-btn" onClick={() => onOpenBatch(f.batch!)}>
                            Open batch
                          </button>
                        )}
                        <button
                          className="nx-btn"
                          disabled={busy === f.id}
                          title="Puts the folder back with the waiting ones. Approving it again makes a new batch; this one stays."
                          onClick={() =>
                            void act(
                              f.id,
                              () => post("/api/studio/drive/again", { folder: f.id }),
                              `${f.name} is waiting again. Choose a look and approve it again.`,
                            )
                          }
                        >
                          Use again
                        </button>
                        <button
                          className="nx-btn nx-quiet"
                          onClick={() => setLooking({ id: f.id, name: f.name, skill })}
                        >
                          See all photos
                        </button>
                      </div>
                    )}
                    {f.error && <div className="nx-alert">{f.error}</div>}
                  </div>
                  <div className="nx-b">
                    <dl className="nx-kv">
                      <dt>Look</dt>
                      <dd>
                        {f.state === "waiting" || f.state === "failed" ? (
                          <select
                            id={`skill-${f.id}`}
                            aria-label={`Look for ${f.name}`}
                            value={skill}
                            onChange={(e) => setPicked((p) => ({ ...p, [f.id]: e.target.value }))}
                          >
                            <option value="">Choose a look</option>
                            {order.map((id) => (
                              <option key={id} value={id}>
                                {title(id)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className={skillTone(skill)}>{title(skill)}</span>
                        )}{" "}
                        {f.guess.confidence === "high" ? (
                          <span className="nx-chip nx-ok">Confident</span>
                        ) : f.guess.confidence === "low" ? (
                          <span className="nx-chip nx-warn">Check this</span>
                        ) : (
                          <span className="nx-chip nx-warn">Needs your choice</span>
                        )}
                      </dd>
                      <dt>Estimate</dt>
                      <dd className="nx-mono">
                        {f.files
                          ? `${costsShown() ? `$${cost.toFixed(2)} · ` : ""}about ${Math.max(1, Math.round(f.files / 5))} min`
                          : "–"}
                      </dd>
                      {f.products > 0 && (
                        <>
                          <dt>Products</dt>
                          <dd className="nx-mono">{f.products}</dd>
                        </>
                      )}
                      <dt>Photos</dt>
                      <dd className="nx-mono">
                        {f.files || "–"}
                        {f.choices > 0 ? (
                          <span className="nx-chip nx-ok">{f.choices} with your own choice</span>
                        ) : (
                          f.products > 0 &&
                          f.files > 0 && <span className="nx-muted"> · front and back</span>
                        )}
                      </dd>
                    </dl>
                    <div className="nx-why">{f.guess.why}</div>
                  </div>
                </article>
              );
            })}
          </div>
        </details>
      ))}
      {looking && (
        <Suspense fallback={null}>
          <FolderPhotos
            folder={looking}
            skills={skills}
            folderSkill={looking.skill}
            onClose={stopLooking}
            onSaved={() => void load()}
          />
        </Suspense>
      )}
    </div>
  );
}
