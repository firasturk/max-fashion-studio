import { useMemo, useState } from "react";
import {
  Check,
  Download,
  FileImage,
  FolderDown,
  LoaderCircle,
  Palette,
  Pencil,
  RotateCcw,
  ScanLine,
  ZoomIn,
} from "lucide-react";
import { productKey } from "@shared/naming";
import { BACKDROP_FIX_EDIT } from "@shared/prompts";
import { findOffColour } from "@shared/backdrop";
import { readAll } from "@/lib/backdrop";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { STATUS_LABEL } from "./constants";
import type { SkillInfo, Source, Task } from "@shared/types";
import Picker from "./Picker";
import { toast } from "sonner";

function cardLabel(mode: string, card: number): string {
  if (mode === "1")
    return card === 1 ? "Lifestyle" : card === 6 ? "Fabric detail" : `Studio ${card - 1}`;
  if (mode === "4") return `Background ${card}`;
  if (mode === "3") return `Pose ${card}`;
  if (mode === "5") return `Editorial ${card}`;
  if (mode === "8") return `New model ${card}`;
  if (mode === "7") return `Direction ${card}`;
  if (mode === "9") return `No prompt ${card}`;
  if (mode === "10") return `AI Baby ${card}`;
  if (mode === "11") return card === 1 ? "Flat lay" : "Model";
  if (mode === "6") return `Colour ${card}`;
  return `Lifestyle ${card}`;
}

export default function ResultsTab({
  tasks,
  sources,
  mode,
  running,
  selection,
  outputUrl,
  sourceUrl,
  onSelect,
  onClearSelection,
  onOpen,
  onRetryTask,
  onDownloadTask,
  onDownloadSet,
  skills = [],
  moodBoardHidden = false,
  moodBoardTitle,
  batchSkill,
  canAssignSkill = false,
  onAssignSkill,
  onReviseAll,
  onApprove,
  onVideo,
}: {
  tasks: Task[];
  sources: Source[];
  mode: string;
  running: boolean;
  selection: Set<string>;
  outputUrl: (t: Task) => string;
  /** Preview of the original photo, shown in the card until the AI result exists. */
  sourceUrl: (id: string) => string;
  onSelect: (id: string, on: boolean) => void;
  onClearSelection: () => void;
  onOpen: (t: Task) => void;
  onRetryTask: (t: Task) => void;
  onDownloadTask?: (t: Task) => void;
  onDownloadSet?: (t: Task) => void;
  /** Zaid creative direction, before generation: send chosen photos to another skill. */
  skills?: SkillInfo[];
  /** The Mood board entry is hidden: it is not offered for assignment. */
  moodBoardHidden?: boolean;
  moodBoardTitle?: string;
  /** The skill chosen in the panel: what a photo without its own assignment uses. */
  batchSkill?: string;
  canAssignSkill?: boolean;
  onAssignSkill?: (sourceIds: string[], skill: string | null) => Promise<void>;
  /** Re-run finished images (the chosen ones, or all of them) with one revision text. */
  onReviseAll?: (ids: string[], edit: string) => Promise<number>;
  /** Mark images as approved. */
  onApprove?: (ids: string[]) => Promise<void>;
  /** Turn images into short clips. */
  onVideo?: (tasks: Task[]) => void;
}) {
  // Backdrop colour approach: find the results whose backdrop did not take the requested colour.
  const [checking, setChecking] = useState<{ done: number; total: number } | null>(null);
  const [offColour, setOffColour] = useState<Set<string> | null>(null);
  const [fixing, setFixing] = useState(false);
  const finished = tasks.filter(
    (t) => !!t.output && t.status !== "processing" && t.status !== "queued",
  );
  // What the fix button re-runs: the images you ticked (the check ticks the ones it finds).
  const offList = finished.filter((t) => selection.has(t.id));
  async function checkBackdrops() {
    if (finished.length === 0) return;
    setChecking({ done: 0, total: finished.length });
    try {
      const reads = await readAll(finished, outputUrl, (done) =>
        setChecking({ done, total: finished.length }),
      );
      const items = finished
        .filter((t) => reads.has(t.id))
        .map((t) => ({ id: t.id, group: t.card, read: reads.get(t.id)! }));
      const off = new Set(findOffColour(items));
      setOffColour(off);
      for (const t of finished) onSelect(t.id, off.has(t.id));
      toast[off.size ? "warning" : "success"](
        off.size
          ? `${off.size} image${off.size === 1 ? "" : "s"} did not take the requested colour. They are selected.`
          : "Every backdrop matches its requested colour.",
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setChecking(null);
    }
  }
  /** The note for "Ask for a change"; null while closed. */
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = tasks.filter((t) => t.output && selection.has(t.id));
  const undecided = chosen.filter((t) => t.status === "ready" || t.status === "review");
  const passed = tasks.filter((t) => t.output && t.status === "ready");
  // Images already being remade are left out: they would be generated, and paid, twice.
  const changeable = finished.filter((t) => selection.has(t.id));
  async function approve(list: Task[]) {
    if (!onApprove || !list.length) return;
    setBusy(true);
    try {
      await onApprove(list.map((t) => t.id));
      onClearSelection();
      toast.success(`${list.length} image${list.length === 1 ? "" : "s"} approved.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function askChange() {
    if (!onReviseAll || !note?.trim() || !changeable.length) return;
    setBusy(true);
    try {
      const n = await onReviseAll(
        changeable.map((t) => t.id),
        note.trim(),
      );
      setNote(null);
      toast.success(`${n} image${n === 1 ? "" : "s"} sent back with your note.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function fixBackdrops() {
    if (!onReviseAll || offList.length === 0) return;
    if (
      !window.confirm(
        `Re-run ${offList.length} image${offList.length === 1 ? "" : "s"} with the requested backdrop colour? The current result stays until the new one arrives.`,
      )
    )
      return;
    setFixing(true);
    try {
      const n = await onReviseAll(
        offList.map((t) => t.id),
        BACKDROP_FIX_EDIT,
      );
      setOffColour(null);
      onClearSelection();
      toast.success(`${n} image${n === 1 ? "" : "s"} queued with the right colour.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setFixing(false);
    }
  }
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [assignTo, setAssignTo] = useState(moodBoardHidden ? (skills[0]?.id ?? "zaid") : "zaid");
  const [assigning, setAssigning] = useState(false);
  const skillChoices = [...(moodBoardHidden ? [] : ["zaid"]), ...skills.map((s) => s.id)];
  const skillTitle = (id: string | null | undefined) =>
    !id || id === "zaid"
      ? (moodBoardTitle ?? "Mood board")
      : (skills.find((s) => s.id === id)?.title ?? id);
  async function assignPicked() {
    if (!onAssignSkill || !picked.size) return;
    setAssigning(true);
    try {
      await onAssignSkill([...picked], assignTo === "zaid" ? null : assignTo);
      toast.success(
        `${picked.size} photo${picked.size === 1 ? "" : "s"} now use ${skillTitle(assignTo)}.`,
      );
      setPicked(new Set());
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAssigning(false);
    }
  }
  const PAGE = 60;
  const [limit, setLimit] = useState(PAGE);
  const [filter, setFilter] = useState<
    "all" | "review" | "ready" | "approved" | "failed" | "active"
  >("all");
  const byId = new Map(sources.map((s) => [s.id, s]));
  // Product sets (<id>_01, _02 ...) sit next to each other; a set of two or more gets a caption.
  const ordered = useMemo(() => {
    const keyOf = (t: Task) => productKey(byId.get(t.source)?.name ?? "");
    const nameOf = (t: Task) => byId.get(t.source)?.name ?? "";
    const list = [...tasks].sort(
      (a, b) =>
        keyOf(a).localeCompare(keyOf(b)) || nameOf(a).localeCompare(nameOf(b)) || a.card - b.card,
    );
    const sizes = new Map<string, number>();
    for (const t of list) sizes.set(keyOf(t), (sizes.get(keyOf(t)) ?? 0) + 1);
    return list.map((t) => ({ t, key: keyOf(t), setSize: sizes.get(keyOf(t)) ?? 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, sources]);
  const matches = (t: Task) =>
    filter === "all"
      ? true
      : filter === "active"
        ? ["queued", "processing", "finalizing"].includes(t.status)
        : t.status === filter;
  const visible = ordered.filter((x) => matches(x.t));
  const counts = {
    review: tasks.filter((t) => t.status === "review").length,
    ready: tasks.filter((t) => t.status === "ready").length,
    approved: tasks.filter((t) => t.status === "approved").length,
    failed: tasks.filter((t) => t.status === "failed").length,
    active: tasks.filter((t) => ["queued", "processing", "finalizing"].includes(t.status)).length,
  };
  if (!tasks.length) {
    return (
      <div className="empty-results">
        <div className="empty-grid-icon">
          <ScanLine size={36} />
        </div>
        <h3>A new setting for every look.</h3>
        <p>Upload your originals, save the batch, then generate your lifestyle images here.</p>
        <div className="empty-steps">
          <span>
            <Check size={15} />
            Product detail review
          </span>
          <span>
            <Check size={15} />
            Individual revisions
          </span>
          <span>
            <Check size={15} />
            ZIP export
          </span>
        </div>
      </div>
    );
  }
  const completed = tasks.filter((t) => !!t.output).length;
  const review = counts.review;

  return (
    <>
      <div className="batch-progress">
        <div>
          <span>
            {completed} of {tasks.length} generated
          </span>
          <span>
            {review > 0 ? `${review} need review` : running ? "Generating…" : "Ready when you are"}
          </span>
        </div>
        <Progress value={(completed / tasks.length) * 100} />
      </div>
      <div className={`results-toolbar ${chosen.length ? "choosing" : ""}`}>
        <p>
          {selection.size
            ? `${selection.size} selected`
            : "The ZIP includes every generated image. Approval is optional."}
        </p>
        <div className="results-toolbar-actions">
          {mode === "6" && onReviseAll && finished.length > 0 && (
            <button
              className="text-button"
              disabled={!!checking || fixing || running}
              title="Read the backdrop of every result and select the ones that are not the requested colour"
              onClick={() => void checkBackdrops()}
            >
              <Palette size={13} />
              {checking
                ? `Checking ${checking.done} of ${checking.total}…`
                : "Find wrong backdrop colours"}
            </button>
          )}
          {mode === "6" && offList.length > 0 && (
            <button
              type="button"
              className="primary small"
              disabled={fixing || !!checking}
              onClick={() => void fixBackdrops()}
            >
              Re-run {offList.length} selected with the right colour
            </button>
          )}
          {onApprove && !selection.size && passed.length > 0 && (
            <button
              type="button"
              className="secondary small"
              disabled={busy}
              onClick={() => void approve(passed)}
            >
              Approve {passed.length} that passed
            </button>
          )}
          {selection.size > 0 && (
            <button className="text-button" onClick={onClearSelection}>
              Clear selection
            </button>
          )}
          {chosen.length > 0 && (
            <>
              {onApprove && (
                <button
                  type="button"
                  className="secondary small"
                  disabled={busy || !undecided.length}
                  onClick={() => void approve(undecided)}
                >
                  Approve
                </button>
              )}
              {onReviseAll && (
                <button
                  type="button"
                  className="secondary small"
                  disabled={busy || !changeable.length}
                  aria-expanded={note !== null}
                  onClick={() => setNote((n) => (n === null ? "" : null))}
                >
                  Ask for a change
                </button>
              )}
              {onVideo && (
                <button
                  type="button"
                  className="primary small"
                  disabled={busy}
                  onClick={() => onVideo(chosen)}
                >
                  Make video
                </button>
              )}
            </>
          )}
        </div>
        {note !== null && chosen.length > 0 && (
          <div className="change-note">
            <textarea
              autoFocus
              rows={2}
              value={note}
              maxLength={2000}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What should change in these images?"
              aria-label="What should change"
            />
            <button
              type="button"
              className="primary small"
              disabled={busy || !note.trim() || !changeable.length}
              onClick={() => void askChange()}
            >
              Generate {changeable.length} again (paid)
            </button>
          </div>
        )}
      </div>
      {canAssignSkill && (
        <div className="selection-bar skill-assign">
          <span>
            <strong>{picked.size}</strong> of {sources.length} photos selected · choose which look
            each photo uses before you generate
          </span>
          <div className="selection-actions">
            <button
              className="text-button"
              disabled={assigning || picked.size === sources.length}
              onClick={() => setPicked(new Set(sources.map((s) => s.id)))}
            >
              Select all
            </button>
            <button
              className="text-button"
              disabled={assigning || picked.size === 0}
              onClick={() => setPicked(new Set())}
            >
              Clear
            </button>
            <Picker
              value={assignTo}
              label="Look for the selected photos"
              disabled={assigning}
              items={skillChoices}
              render={skillTitle}
              onChange={setAssignTo}
            />
            <button
              type="button"
              className="primary"
              disabled={assigning || picked.size === 0}
              onClick={() => void assignPicked()}
            >
              Use this look
            </button>
          </div>
        </div>
      )}
      <div className="filter-chips" role="tablist" aria-label="Filter results">
        {(
          [
            ["all", "All", tasks.length],
            ["review", "Needs review", counts.review],
            ["ready", "Ready", counts.ready],
            ["approved", "Approved", counts.approved],
            ["failed", "Failed", counts.failed],
            ["active", running ? "Generating" : "Waiting", counts.active],
          ] as const
        )
          .filter(([k, , n]) => k === "all" || n > 0)
          .map(([k, label, n]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={filter === k}
              className={`chip ${k} ${filter === k ? "on" : ""}`}
              onClick={() => setFilter(k)}
            >
              {label} <b>{n}</b>
            </button>
          ))}
      </div>
      <div className="image-grid results-grid">
        {visible.slice(0, limit).map(({ t, key, setSize }, i) => {
          const s = byId.get(t.source);
          const eligible = t.status === "ready" || t.status === "approved" || t.status === "review";
          const firstOfSet = setSize > 1 && (i === 0 || visible[i - 1].key !== key);
          return (
            <article
              className={`image-card result-card ${t.status} ${setSize > 1 ? "in-set" : ""}`}
              key={t.id}
              data-set={setSize > 1 ? key : undefined}
              data-task={t.id}
              data-source={t.source}
            >
              {firstOfSet && (
                <span className="set-caption" title="Images of one product generate as one shoot">
                  Set · {setSize}
                </span>
              )}
              <span
                className={`status-bar ${t.status === "queued" && !running ? "waiting" : t.status}`}
                aria-hidden="true"
              />
              {canAssignSkill && s && (
                <label className="select-box" title="Select this photo">
                  <input
                    type="checkbox"
                    checked={picked.has(s.id)}
                    onChange={(e) =>
                      setPicked((p) => {
                        const n = new Set(p);
                        if (e.target.checked) n.add(s.id);
                        else n.delete(s.id);
                        return n;
                      })
                    }
                  />
                  <span>
                    <Check size={14} />
                  </span>
                </label>
              )}
              <button
                className="photo-frame result-photo"
                disabled={!t.output}
                onClick={() => onOpen(t)}
              >
                {t.output ? (
                  <img
                    src={`${outputUrl(t)}&w=640`}
                    alt={`AI result for ${s?.name}, card ${t.card}`}
                    loading="lazy"
                  />
                ) : (
                  <div
                    className={`generation-placeholder ${t.status === "queued" && !running ? "waiting" : ""} ${t.status === "failed" ? "failed" : ""}`}
                  >
                    {s && (
                      <img
                        className="placeholder-source"
                        src={sourceUrl(s.id)}
                        alt={`Original photo ${s.name}`}
                        loading="lazy"
                      />
                    )}
                    <div className="placeholder-state">
                      {t.status === "processing" ? (
                        <LoaderCircle className="spinning" size={28} />
                      ) : t.status === "failed" ? (
                        <FileImage size={26} />
                      ) : null}
                      <span>
                        {t.status === "processing"
                          ? "Creating your image"
                          : t.status === "failed"
                            ? "Generation failed"
                            : running
                              ? "In the queue"
                              : "Original · not generated yet"}
                      </span>
                    </div>
                  </div>
                )}
                {offColour?.has(t.id) && (
                  <span className="wrong-colour-badge">Wrong backdrop colour</span>
                )}
                {t.output && (t.status === "processing" || t.status === "queued") && (
                  <span className="redo-badge" aria-live="polite">
                    {t.status === "processing" ? (
                      <LoaderCircle className="spinning" size={16} />
                    ) : null}
                    {t.status === "processing"
                      ? "Creating the revision"
                      : running
                        ? "Revision in the queue"
                        : "Revision waiting"}
                  </span>
                )}
                {t.output && (
                  <span className="zoom">
                    <ZoomIn size={17} />
                  </span>
                )}
              </button>
              {t.output && (
                <div className="card-actions">
                  {onDownloadTask && (
                    <button
                      type="button"
                      onClick={() => onDownloadTask(t)}
                      title="Download this image"
                    >
                      <Download size={14} /> Image
                    </button>
                  )}
                  {setSize > 1 && onDownloadSet && (
                    <button
                      type="button"
                      onClick={() => onDownloadSet(t)}
                      title="Download the whole set in its folder"
                    >
                      <FolderDown size={14} /> Set
                    </button>
                  )}
                  <button type="button" onClick={() => onOpen(t)} title="Open review">
                    <Pencil size={14} /> Revise
                  </button>
                </div>
              )}
              <div className="image-info">
                <strong title={s?.name}>{s?.name}</strong>
                <span>
                  <i className={`status-text ${t.status}`}>
                    {t.status === "queued" && !running
                      ? "Waiting"
                      : (STATUS_LABEL[t.status] ?? t.status)}
                  </i>
                  {" · "}
                  {mode === "7"
                    ? skillTitle(s?.skill ?? batchSkill)
                    : s?.baby
                      ? `Baby ${s.baby}`
                      : cardLabel(mode, t.card)}
                </span>
                {t.error && (
                  <span className={/…$/.test(t.error) ? "image-note" : "image-error"}>
                    {t.error}
                  </span>
                )}
                {t.status === "failed" && (
                  <button className="text-button" onClick={() => onRetryTask(t)}>
                    <RotateCcw size={13} /> Retry this image
                  </button>
                )}
                {eligible && (
                  <label className="export-select">
                    <Checkbox
                      checked={selection.has(t.id)}
                      onCheckedChange={(v) => onSelect(t.id, v === true)}
                      aria-label={`Select ${s?.name} card ${t.card}`}
                    />
                    Select
                  </label>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {visible.length > limit && (
        <div className="show-more">
          <span>{visible.length - limit} more not shown</span>
          <button className="secondary" onClick={() => setLimit((l) => l + PAGE * 2)}>
            Show more
          </button>
          <button className="text-button" onClick={() => setLimit(Number.MAX_SAFE_INTEGER)}>
            Show all
          </button>
        </div>
      )}
    </>
  );
}
