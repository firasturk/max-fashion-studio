import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ImagePlus, LoaderCircle, X } from "lucide-react";
import { toast } from "sonner";
import { track } from "@/lib/track";
import { del, get, put } from "@/api";
import { gendersWithoutRefs } from "@shared/baby";
import type { BabyGender } from "@shared/config";
import { MAX_TICKED } from "@shared/references";
import { makeReference } from "@/lib/image";

interface Reference {
  id: string;
  name: string | null;
  created: number;
  /** Pose photos: the framing they are used for. */
  framing?: string | null;
  /** AI Baby: boy or girl; null is for both. */
  gender: string | null;
}

const FRAMING_LABEL: Record<string, string> = {
  FULL_BODY: "Full body",
  THREE_QUARTER: "¾ body",
  UPPER_BODY: "Upper body",
  LOWER_BODY: "Lower body",
};

/**
 * Inspiration photos for one skill. Each generation borrows background, pose and lighting from
 * one of them (never clothing or accessories); the team adds and removes photos here.
 */
export default function ReferenceLibrary({
  skill,
  title,
  hint = "Each image borrows background, pose and lighting from one of them, rotating so results differ; clothes, hats, bags and accessories are never copied.",
  onChanged,
  genders,
  ticked,
  onTicked,
}: {
  skill: string;
  title: string;
  /** What the photos are used for, shown when pointing at the title. */
  hint?: string;
  /** Called after photos were added or removed, with the new count. */
  onChanged?: (count: number) => void | Promise<void>;
  /** AI Baby: what the batch needs. Each photo then gets a Boy, Girl or Both label. */
  genders?: (BabyGender | null | undefined)[];
  /** Photos ticked for this batch, of any library: the batch then uses only those. */
  ticked?: string[];
  /** Left out while the settings are locked. */
  onTicked?: (ids: string[]) => void;
}) {
  const [items, setItems] = useState<Reference[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Hovering a thumbnail shows the photo at a readable size next to the pointer.
  const [preview, setPreview] = useState<{ item: Reference; x: number; y: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await get<{ references: Reference[] }>(
        `/api/studio/references?skill=${encodeURIComponent(skill)}`,
      );
      setItems(d.references);
    } catch {
      setItems([]);
    }
  }, [skill]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("skill", skill);
      // Reference photos are sent to the prompt builder on every run; a resized copy keeps those
      // calls small and fast without changing what the builder sees.
      for (const f of Array.from(files)) {
        // Flat bars around a photo (white side borders) are cut away: the engines would copy them.
        const small = await makeReference(f, 1600, 0.94, true).catch(() => f);
        form.append("file", small, f.name.replace(/\.[^.]+$/, "") + ".jpg");
      }
      const r = await fetch("/api/studio/references", { method: "POST", body: form });
      if (!r.ok)
        throw new Error(((await r.json()) as { error?: string }).error || "Upload failed.");
      await load();
      toast.success(`${files.length} reference${files.length > 1 ? "s" : ""} added.`);
      track("reference", { action: "added", count: files.length, library: skill });
      await onChanged?.(items.length + files.length);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function label(id: string, gender: string) {
    const before = items.find((r) => r.id === id)?.gender ?? null;
    const set = (g: string | null) =>
      setItems((l) => l.map((r) => (r.id === id ? { ...r, gender: g } : r)));
    set(gender === "both" ? null : gender);
    try {
      await put(`/api/studio/references/${id}/gender`, { gender });
      track("reference", { action: "labelled", library: skill, id, gender });
    } catch (e) {
      set(before);
      toast.error((e as Error).message);
    }
  }

  const missing = genders ? gendersWithoutRefs(items, genders) : [];

  async function remove(id: string) {
    if (!window.confirm("Remove this reference photo from the library?")) return;
    try {
      await del(`/api/studio/references/${id}`);
      track("reference", { action: "removed", library: skill, id });
      setItems((l) => l.filter((r) => r.id !== id));
      if (ticked?.includes(id)) onTicked?.(ticked.filter((t) => t !== id));
      await onChanged?.(items.length - 1);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <>
      <div className="field-row">
        <label className="field-label" title={hint}>
          {title}
        </label>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {busy ? <LoaderCircle className="spinning" size={13} /> : <ImagePlus size={13} />}
          Add photos
        </button>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          hidden
          onChange={(e) => void add(e.target.files)}
        />
      </div>
      {items.length ? (
        <div className="mood-strip">
          {items.map((r) => (
            <figure
              key={r.id}
              className={ticked?.includes(r.id) ? "ticked" : undefined}
              onMouseEnter={(e) => setPreview({ item: r, x: e.clientX, y: e.clientY })}
              onMouseMove={(e) => setPreview({ item: r, x: e.clientX, y: e.clientY })}
              onMouseLeave={() => setPreview(null)}
            >
              {ticked ? (
                <button
                  type="button"
                  className="ref-tick"
                  aria-pressed={ticked.includes(r.id)}
                  aria-label={`Use only ${r.name ?? "this photo"}`}
                  disabled={!onTicked}
                  onClick={() =>
                    onTicked?.(
                      ticked.includes(r.id)
                        ? ticked.filter((t) => t !== r.id)
                        : [...ticked, r.id].slice(-MAX_TICKED),
                    )
                  }
                >
                  <img src={`/api/studio/references/${r.id}/file`} alt="" loading="lazy" />
                  <span>
                    <Check size={12} />
                  </span>
                </button>
              ) : (
                <img
                  src={`/api/studio/references/${r.id}/file`}
                  alt={r.name ?? "reference"}
                  loading="lazy"
                />
              )}
              <button
                type="button"
                className="mood-remove"
                aria-label="Remove reference"
                onClick={() => void remove(r.id)}
              >
                <X size={12} />
              </button>
              {genders && (
                <select
                  className={`ref-gender ${r.gender ?? ""}`}
                  aria-label={`Boy or girl for ${r.name ?? "reference"}`}
                  value={r.gender ?? "both"}
                  onChange={(e) => void label(r.id, e.target.value)}
                >
                  <option value="both">Both</option>
                  <option value="boy">Boy</option>
                  <option value="girl">Girl</option>
                </select>
              )}
              {r.framing && (
                <span className="ref-tag">{FRAMING_LABEL[r.framing] ?? r.framing}</span>
              )}
            </figure>
          ))}
        </div>
      ) : (
        <div className="prompt-tip">No photos yet.</div>
      )}
      {missing.map((g) => (
        <div className="prompt-tip ref-missing" key={g}>
          No photo here is labelled {g === "boy" ? "Boy" : "Girl"} or Both, so baby {g}s will use
          all of these photos.
        </div>
      ))}
      {preview && createPortal(<HoverPreview {...preview} />, document.body)}
      {items.length > 0 && (
        <div className="prompt-tip">
          {items.length} photo{items.length > 1 ? "s" : ""}
        </div>
      )}
    </>
  );
}

const PREVIEW_W = 420;
const PREVIEW_H = 560;

/** The hovered reference at a readable size, kept inside the viewport and never under the pointer. */
function HoverPreview({ item, x, y }: { item: Reference; x: number; y: number }) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = x + 20 + PREVIEW_W > vw ? Math.max(8, x - 20 - PREVIEW_W) : x + 20;
  const top = Math.max(8, Math.min(y - PREVIEW_H / 3, vh - PREVIEW_H - 8));
  return (
    <div className="ref-preview" style={{ left, top }} aria-hidden>
      <img src={`/api/studio/references/${item.id}/file`} alt="" />
      <div className="ref-preview-caption">
        {item.name ?? "Reference"}
        {item.framing ? ` · ${FRAMING_LABEL[item.framing] ?? item.framing}` : ""}
      </div>
    </div>
  );
}
