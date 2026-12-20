import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { del, get, post } from "@/api";
import { makeReference } from "@/lib/image";
import { track } from "@/lib/track";
import {
  MODEL_CATEGORIES,
  MODEL_MAX_PHOTOS,
  type ModelCategory,
  type ModelInfo,
  type SheetKind,
} from "@shared/models";

const CATEGORY_LABEL: Record<ModelCategory, string> = { women: "Women", men: "Men" };

const day = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const sheetUrl = (m: ModelInfo, part: SheetKind, width?: number) =>
  `/api/studio/models/${m.id}/file?part=${part}${width ? `&w=${width}` : ""}&v=${m.updated}`;

/**
 * The model library. Each profile is one real model: a few photos, a face sheet (angles and
 * expressions) and a body sheet (four views). A batch can then have its outfits worn by a model
 * from here, chosen in the batch settings.
 */
export default function ModelsPage() {
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState<ModelCategory>("women");
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  /** What the page is doing right now, in words; empty when idle. */
  const [step, setStep] = useState("");
  /** The profile a sheet is being built for, so only that card is busy. */
  const [working, setWorking] = useState<string | null>(null);
  const [zoom, setZoom] = useState<{ model: ModelInfo; part: SheetKind } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setModels((await get<{ models: ModelInfo[] }>("/api/studio/models")).models);
    } catch (e) {
      setModels([]);
      toast.error(e instanceof Error ? e.message : "Could not read the model library.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  const put = (m: ModelInfo) =>
    setModels((list) => {
      const rest = (list ?? []).filter((x) => x.id !== m.id);
      return [...rest, m].sort(
        (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
      );
    });

  /** Builds the sheets a profile still lacks, or the one asked for. */
  async function build(m: ModelInfo, only?: SheetKind) {
    const kinds: SheetKind[] = only ? [only] : (["face", "body"] as const).filter((k) => !m[k]);
    setWorking(m.id);
    try {
      for (const kind of kinds) {
        setStep(`Building the ${kind} sheet of ${m.name}… about a minute.`);
        const r = await post<{ model: ModelInfo }>(`/api/studio/models/${m.id}/sheet`, { kind });
        put(r.model);
        track("model", { action: "sheet", sheet: kind, id: m.id });
      }
      toast.success(`${m.name}: profile ready.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The sheet could not be built.");
      await load();
    } finally {
      setWorking(null);
      setStep("");
    }
  }

  async function add() {
    if (!name.trim() || !files.length || !consent) return;
    setStep("Checking the photos…");
    try {
      const form = new FormData();
      form.append("name", name.trim());
      form.append("category", category);
      form.append("consent", "yes");
      for (const f of files) {
        const small = await makeReference(f, 1600, 0.94, true).catch(() => f);
        form.append("file", small, f.name.replace(/\.[^.]+$/, "") + ".jpg");
      }
      const r = await fetch("/api/studio/models", { method: "POST", body: form });
      const d = (await r.json().catch(() => ({}))) as { model?: ModelInfo; error?: string };
      if (!r.ok || !d.model) throw new Error(d.error || "The profile could not be added.");
      put(d.model);
      track("model", { action: "added", id: d.model.id, photos: files.length });
      setAdding(false);
      setName("");
      setFiles([]);
      setConsent(false);
      await build(d.model);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The profile could not be added.");
      setStep("");
    }
  }

  async function remove(m: ModelInfo) {
    if (
      !window.confirm(
        `Remove ${m.name} from the model library? Batches that use this model will stop until another is chosen.`,
      )
    )
      return;
    try {
      await del(`/api/studio/models/${m.id}`);
      setModels((list) => (list ?? []).filter((x) => x.id !== m.id));
      track("model", { action: "removed", id: m.id });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not remove the profile.");
    }
  }

  function pick(list: FileList | null) {
    if (!list?.length) return;
    setFiles((old) => [...old, ...Array.from(list)].slice(0, MODEL_MAX_PHOTOS));
    if (input.current) input.current.value = "";
  }

  if (!models) return <div className="nx nx-enter" aria-busy="true" />;
  const busy = !!step;
  return (
    <div className="nx nx-enter">
      <div className="nx-head">
        <div>
          <h1>Models</h1>
          <p>
            One profile per model: a face sheet and a body sheet built from a few photos. Choose a
            model in a batch's settings and every outfit in that batch is worn by them, with their
            own face, expressions and body. Makeup always stays natural.
          </p>
        </div>
        <div className="nx-right">
          <button
            className="nx-btn nx-primary"
            disabled={busy}
            onClick={() => setAdding((a) => !a)}
          >
            {adding ? "Close" : "Add a model"}
          </button>
        </div>
      </div>

      {step && (
        <div className="mdl-progress" role="status">
          <span className="mdl-spin" aria-hidden />
          {step}
        </div>
      )}

      {adding && (
        <div className="mdl-form">
          <div className="mdl-fields">
            <label>
              <span>Name</span>
              <input
                className="text-input"
                value={name}
                maxLength={60}
                placeholder="The name the team uses for this model"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div>
              <span>Category</span>
              <div className="nx-seg" role="group" aria-label="Category">
                {MODEL_CATEGORIES.map((c) => (
                  <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>
                    {CATEGORY_LABEL[c]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div>
            <span>
              Photos ({files.length} of {MODEL_MAX_PHOTOS})
            </span>
            <div className="mdl-photos">
              {files.map((f, i) => (
                <figure key={`${f.name}-${i}`}>
                  <img src={URL.createObjectURL(f)} alt={f.name} />
                  <button
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setFiles((l) => l.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </figure>
              ))}
              {files.length < MODEL_MAX_PHOTOS && (
                <button className="mdl-pick" onClick={() => input.current?.click()}>
                  Add photos
                </button>
              )}
              <input
                ref={input}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                hidden
                onChange={(e) => pick(e.target.files)}
              />
            </div>
            <p className="nx-muted">
              Best: one close photo of the face from the front and one full-body photo, plain
              background, the same model in all of them. Adult models only.
            </p>
          </div>
          <label className="mdl-consent">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              This model agreed in writing to AI-generated images of them. My name is recorded with
              this confirmation.
            </span>
          </label>
          <div className="mdl-actions">
            <button
              className="nx-btn nx-primary"
              disabled={busy || !name.trim() || !files.length || !consent}
              onClick={() => void add()}
            >
              Build the profile
            </button>
            <span className="nx-muted">Two images are generated for each profile.</span>
          </div>
        </div>
      )}

      {models.length ? (
        <div className="mdl-grid">
          {models.map((m) => (
            <article key={m.id} className="mdl-card" aria-busy={working === m.id}>
              <div className="mdl-sheets">
                {(["face", "body"] as const).map((part) =>
                  m[part] ? (
                    <button
                      key={part}
                      className="mdl-sheet"
                      onClick={() => setZoom({ model: m, part })}
                      aria-label={`Open the ${part} sheet of ${m.name}`}
                    >
                      <img
                        src={sheetUrl(m, part, 640)}
                        alt={`${m.name}, ${part} sheet`}
                        loading="lazy"
                      />
                    </button>
                  ) : (
                    <div key={part} className="mdl-sheet mdl-missing">
                      No {part} sheet yet
                    </div>
                  ),
                )}
              </div>
              <div className="mdl-meta">
                <div>
                  <b>{m.name}</b>
                  <span className="nx-chip">{CATEGORY_LABEL[m.category]}</span>
                  {m.ready ? (
                    <span className="nx-chip nx-ok">Ready</span>
                  ) : (
                    <span className="nx-chip nx-warn">Not finished</span>
                  )}
                </div>
                {m.hair && <p>Hair: {m.hair}</p>}
                <p className="nx-muted">
                  Consent confirmed by {m.consentBy} on {day(m.consentAt)} · {m.photos} photo
                  {m.photos === 1 ? "" : "s"}
                </p>
                {m.error && !m.ready && <p className="mdl-error">{m.error}</p>}
              </div>
              <div className="mdl-actions">
                {!m.ready && (
                  <button
                    className="nx-btn nx-sm nx-primary"
                    disabled={busy}
                    onClick={() => void build(m)}
                  >
                    Build the sheets
                  </button>
                )}
                {m.face && (
                  <button
                    className="nx-btn nx-sm"
                    disabled={busy}
                    onClick={() => void build(m, "face")}
                  >
                    Redo face sheet
                  </button>
                )}
                {m.body && (
                  <button
                    className="nx-btn nx-sm"
                    disabled={busy}
                    onClick={() => void build(m, "body")}
                  >
                    Redo body sheet
                  </button>
                )}
                <button
                  className="nx-btn nx-sm nx-quiet"
                  disabled={busy}
                  onClick={() => void remove(m)}
                >
                  Remove
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        !adding && (
          <div className="nx-empty">
            <b>No models yet</b>
            Add a model with a couple of photos. The studio builds the profile sheets, and the model
            can then be chosen in any batch.
          </div>
        )
      )}

      {zoom && (
        <div
          className="mdl-zoom"
          role="dialog"
          aria-label="Model sheet"
          onClick={() => setZoom(null)}
        >
          <img
            src={sheetUrl(zoom.model, zoom.part)}
            alt={`${zoom.model.name}, ${zoom.part} sheet`}
          />
          <button className="nx-btn" onClick={() => setZoom(null)}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
