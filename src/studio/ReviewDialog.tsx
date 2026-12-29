import { useEffect, useRef, useState } from "react";
import {
  Bookmark,
  Check,
  Clapperboard,
  ChevronLeft,
  ChevronRight,
  Download,
  Footprints,
  FolderDown,
  LoaderCircle,
  RefreshCw,
  ScanLine,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BABY_POSE_LABEL, type OutfitRead } from "@shared/baby";
import type { BabyPose } from "@shared/config";
import { costsShown } from "@shared/pricing";
import type { QA, Source, Task } from "@shared/types";
import Zoomable from "./Zoomable";
import CompareSlider from "./CompareSlider";
import { track } from "@/lib/track";

/** One-click revision instructions; each appends to the edit box. */
const REVISION_PRESETS: { label: string; text: string }[] = [
  {
    label: "Blend with scene",
    text: "Re-light the model with the scene's own light: same direction, hardness and colour as the surroundings, real highlights and shadows on skin, hair and fabric, one ground shadow matching the scene's shadows plus a soft contact shadow under the feet, the same grain and colour grade as the background, no cutout edges. Keep the face, hair, outfit, pose and framing exactly.",
  },
  {
    label: "Fix hands",
    text: "Fix the hands and fingers: five natural fingers per hand, correct anatomy, no distortion.",
  },
  {
    label: "Match colour",
    text: "Match the garment colour, print and wash exactly to the original photo; no colour shift.",
  },
  {
    label: "Centre model",
    text: "Move the model to the exact horizontal centre of the frame with equal margins; keep everything else.",
  },
  {
    label: "Brighter",
    text: "Make the scene brighter with soft natural light; keep the garment colours accurate.",
  },
  {
    label: "Cleaner background",
    text: "Simplify the background: fewer objects, no readable text, softer depth of field.",
  },
  {
    label: "Full garment",
    text: "Show the full garment including the hem; nothing cropped or hidden.",
  },
  {
    label: "Same face",
    text: "Use exactly the same face, hair and skin tone as the reference model; no identity change.",
  },
  {
    label: "Less retouching",
    text: "Reduce skin smoothing: realistic pores, natural texture, no plastic look.",
  },
];

interface StoredBrief {
  scene?: string;
  pose?: string;
  light?: string;
  faceMode?: string;
  subject?: string;
}

interface StoredPlan {
  np: true;
  framing?: string;
  handsInPockets?: boolean;
  backView?: boolean;
  scene?: string;
  poseNotes?: string;
}

/** AI Baby: the pose library used and what was read from the photos. */
interface StoredBabyPlan {
  baby: true;
  pose: BabyPose;
  /** Library photo the image follows. */
  ref?: string;
  outfit?: OutfitRead | null;
  notes?: string;
}

/** The task's stored brief: a skill brief, a No prompt plan, or nothing when absent or unreadable. */
function parseBrief(
  raw: string | null | undefined,
): StoredBrief | StoredPlan | StoredBabyPlan | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as unknown;
    if (!d || typeof d !== "object") return null;
    return d as StoredBrief | StoredPlan | StoredBabyPlan;
  } catch {
    return null;
  }
}

export default function ReviewDialog({
  task,
  source,
  busy,
  originalUrl,
  resultUrl,
  position,
  onClose,
  onRevise,
  onMatchShoes,
  onDownload,
  onDownloadSet,
  onSaveLook,
  onApprove,
  onVideo,
  onPrev,
  onNext,
}: {
  task: Task | null;
  source: Source | null;
  busy: boolean;
  originalUrl: string;
  resultUrl: string;
  position?: { index: number; total: number };
  onClose: () => void;
  onRevise: (edit: string) => Promise<void>;
  /** Footwear: make this image again with the shoes corrected to the product photos. */
  onMatchShoes?: () => void;
  /** Save this one result to the computer; absent while there is no result yet. */
  onDownload?: () => void;
  /** Save every generated image of this product set as one ZIP; absent when the image is not in a set. */
  onDownloadSet?: () => void;
  /** Save this image's skill prompt as a reusable look; absent outside skill campaigns. */
  onSaveLook?: () => void;
  /** Approve this image; absent when it is approved already or being remade. */
  onApprove?: () => void;
  /** Turn this image into a short clip. */
  onVideo?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const [view, setView] = useState<"compare" | "result" | "original">("compare");
  const [edit, setEdit] = useState("");
  const editRef = useRef<HTMLTextAreaElement>(null);
  const qa = task?.qa ? (JSON.parse(task.qa) as QA) : null;
  // The stored brief is a written skill brief in the skill approaches, or the No prompt plan
  // (background, pose, framing). Anything unreadable is simply not shown.
  const stored = parseBrief(task?.brief);
  const brief = stored && !("np" in stored) && !("baby" in stored) ? stored : null;
  const plan = stored && "np" in stored ? stored : null;
  const babyPlan = stored && "baby" in stored ? stored : null;
  const fabric = task?.card === 6 && !babyPlan;
  const inFlight = !!task && (task.status === "processing" || task.status === "queued");

  // Keyboard: R revise, arrows navigate, 1/2/3 switch views. Ignored while typing.
  useEffect(() => {
    if (!task) return;
    const onKey = (e: KeyboardEvent) => {
      const typing =
        (e.target as HTMLElement)?.tagName === "TEXTAREA" ||
        (e.target as HTMLElement)?.tagName === "INPUT";
      if (typing) return;
      if (e.key === "ArrowLeft" && onPrev) onPrev();
      else if (e.key === "ArrowRight" && onNext) onNext();
      else if (e.key === "r" || e.key === "R") editRef.current?.focus();
      else if (e.key.toLowerCase() === "a" && !e.metaKey && !e.ctrlKey && onApprove && !busy)
        onApprove();
      else if (e.key === "1") setView("compare");
      else if (e.key === "2") setView("result");
      else if (e.key === "3") setView("original");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [task, onPrev, onNext, onApprove, busy]);

  useEffect(() => setEdit(""), [task?.id]);

  return (
    <Dialog
      open={!!task}
      onOpenChange={(open) => {
        if (!open) {
          setEdit("");
          onClose();
        }
      }}
    >
      <DialogContent className="review-dialog">
        <DialogHeader>
          <DialogTitle>
            {source?.name}
            {position && (
              <span className="review-position">
                {position.index + 1} / {position.total}
              </span>
            )}
          </DialogTitle>
          <DialogDescription>
            Drag the slider to compare. Keys: ← → next image · A approve · R revise · 1/2/3 views.
          </DialogDescription>
        </DialogHeader>
        <div className="review-layout">
          <div>
            <div className="comparison-bar">
              <button
                className={view === "compare" ? "chosen" : ""}
                onClick={() => setView("compare")}
              >
                Compare
              </button>
              <button
                className={view === "result" ? "chosen" : ""}
                onClick={() => setView("result")}
              >
                AI result
              </button>
              <button
                className={view === "original" ? "chosen" : ""}
                onClick={() => setView("original")}
              >
                Original
              </button>
              <span className="nav-arrows">
                <button onClick={onPrev} disabled={!onPrev} aria-label="Previous image">
                  <ChevronLeft size={16} />
                </button>
                <button onClick={onNext} disabled={!onNext} aria-label="Next image">
                  <ChevronRight size={16} />
                </button>
              </span>
            </div>
            <div className="review-photo">
              {task && view === "compare" && (
                <CompareSlider
                  before={originalUrl}
                  after={resultUrl}
                  alt="Generated product photo"
                />
              )}
              {task && view !== "compare" && (
                <Zoomable
                  src={view === "original" ? originalUrl : resultUrl}
                  alt={view === "original" ? "Original product photo" : "Generated product photo"}
                  overlay={<div className="center-line" />}
                />
              )}
            </div>
          </div>
          <div className="revision-panel">
            <div className="qa-heading">
              <ScanLine size={18} />
              <strong>Image review</strong>
            </div>
            {qa && (
              <div className="qa-strip">
                <span className={`qa-chip ${fabric ? "" : qa.centered ? "pass" : "warn"}`}>
                  Alignment:{" "}
                  {fabric
                    ? "n/a"
                    : !qa.automated
                      ? "manual"
                      : qa.found
                        ? `${Number(qa.offset).toFixed(1)}% off`
                        : "check"}
                </span>
                <span className={`qa-chip ${qa.productConcern ? "warn" : "pass"}`}>
                  Fidelity:{" "}
                  {!qa.automated ? "manual" : qa.productConcern ? "check differences" : "ok"}
                </span>
                {qa.automated &&
                  qa.sameFace !== undefined &&
                  task &&
                  task.card > 1 &&
                  task.card < 6 && (
                    <span className={`qa-chip ${qa.sameFace ? "pass" : "warn"}`}>
                      Face: {qa.sameFace ? "same" : "different"}
                    </span>
                  )}
                {costsShown() && task && task.cost > 0 && (
                  <span className="qa-chip">≈ ${task.cost.toFixed(2)}</span>
                )}
                {qa.notes && <span className="qa-notes-inline">{qa.notes}</span>}
              </div>
            )}
            {plan && (
              <div className="brief-box">
                <strong>No prompt plan</strong>
                <span>
                  Framing: {(plan.framing ?? "full body").replace("_", " ").toLowerCase()}
                  {plan.backView ? " · back view" : ""}
                  {plan.handsInPockets ? " · hands in pockets" : ""}
                </span>
                {plan.scene && <span>Scene: {plan.scene}</span>}
                {plan.poseNotes && <span>Pose: {plan.poseNotes}</span>}
              </div>
            )}
            {babyPlan && (
              <div className="brief-box">
                <strong>AI Baby plan</strong>
                <span>
                  Pose: {BABY_POSE_LABEL[babyPlan.pose]}
                  {babyPlan.outfit?.covers === "top" ? " · basic bottom added" : ""}
                  {babyPlan.outfit?.covers === "bottom" ? " · basic top added" : ""}
                </span>
                {!!babyPlan.outfit?.garments.length && (
                  <span>Garments: {babyPlan.outfit.garments.join("; ")}</span>
                )}
                {babyPlan.notes && <span>Reference: {babyPlan.notes}</span>}
                {babyPlan.ref && (
                  <img
                    className="baby-ref"
                    src={`/api/studio/references/${babyPlan.ref}/file`}
                    alt="Reference photo this image follows"
                    title="Reference photo this image follows"
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                  />
                )}
              </div>
            )}
            {brief && (
              <div className="brief-box">
                <strong>Skill brief</strong>
                <span>
                  {brief.subject}
                  {brief.faceMode ? ` · ${brief.faceMode.replace("_", " ").toLowerCase()}` : ""}
                </span>
                <span>Scene: {brief.scene}</span>
                <span>Pose: {brief.pose}</span>
                <span>Light: {brief.light}</span>
              </div>
            )}
            {task?.prompt && (
              <details className="prompt-details">
                <summary>Prompt used</summary>
                <pre>{task.prompt}</pre>
              </details>
            )}
            {task?.error && <p className="image-error">{task.error}</p>}

            {inFlight && (
              <p className="revision-progress">
                <LoaderCircle className="spinning" size={15} />
                {task?.status === "queued"
                  ? "A new version of this image is queued. "
                  : "A new version of this image is being generated. "}
                The current result stays until it arrives; with Economy mode this can take a while.
              </p>
            )}
            {(onApprove || task?.status === "approved") && (
              <button className="primary" onClick={onApprove} disabled={!onApprove || busy}>
                <Check size={17} />
                {onApprove ? "Approve" : "Approved"}
              </button>
            )}
            {onVideo && (
              <button className="secondary" onClick={onVideo} disabled={busy}>
                <Clapperboard size={17} />
                Make video
              </button>
            )}
            {onMatchShoes && (
              <button
                className="secondary"
                onClick={onMatchShoes}
                disabled={busy || inFlight}
                title="Corrects the shoes and keeps the rest of the image. One more paid image."
              >
                <Footprints size={17} />
                Match original shoes
              </button>
            )}
            <label className="field-label" htmlFor="revision">
              Edit this result
            </label>
            <div className="preset-chips">
              {REVISION_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    track("preset", { label: p.label }, { task: task?.id, source: task?.source });
                    setEdit((e) => (e ? `${e} ${p.text}` : p.text));
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <textarea
              id="revision"
              ref={editRef}
              rows={4}
              placeholder="e.g. Keep the outfit unchanged. Move the model to the exact centre and use a brighter urban background."
              value={edit}
              onChange={(e) => setEdit(e.target.value)}
              disabled={busy}
            />
            <button
              className="primary"
              onClick={() => onRevise(edit).then(() => setEdit(""))}
              disabled={busy || !edit.trim() || inFlight}
            >
              {busy ? <LoaderCircle className="spinning" size={17} /> : <RefreshCw size={17} />}
              {inFlight ? "Revision in progress…" : "Generate revision"}
            </button>
            <button
              className="secondary"
              onClick={onDownload}
              disabled={!onDownload}
              title="Save this AI result to your computer"
            >
              <Download size={17} />
              Download this image
            </button>
            {onDownloadSet && (
              <button className="secondary" onClick={onDownloadSet} disabled={busy}>
                <FolderDown size={17} />
                Download the set
              </button>
            )}
            {onSaveLook && (
              <button
                className="secondary"
                onClick={onSaveLook}
                disabled={busy}
                title="Keep this prompt to reuse the same scene, pose and light on other photos"
              >
                <Bookmark size={17} />
                Save prompt as a look
              </button>
            )}
            <span className="revision-note">
              Each revision is one more paid generation. Your original stays untouched.
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
