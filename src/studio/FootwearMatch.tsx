import { useCallback, useEffect, useRef, useState } from "react";
import { ImageOff, LoaderCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { get } from "@/api";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { outfitLabel } from "@shared/baby";
import type { Config } from "@shared/config";
import {
  FLATLAY_CARD,
  footBackgrounds,
  MODEL_CARD,
  footOutfits,
  footScenes,
  needsMatch,
  parsePicks,
  type FootCategory,
  type FootPicks,
} from "@shared/footwear";
import type { Source, Task } from "@shared/types";

type What = "bg" | "outfit" | "scene";

const SLOTS: { what: What; label: string; card: number }[] = [
  { what: "bg", label: "Flat lay background", card: FLATLAY_CARD },
  { what: "outfit", label: "Outfit", card: MODEL_CARD },
  { what: "scene", label: "Model scene", card: MODEL_CARD },
];

const refUrl = (id: string) => `/api/studio/references/${id}/file`;
const libraryOf = (what: What, category: string) =>
  what === "bg"
    ? footBackgrounds(category)
    : what === "outfit"
      ? footOutfits(category)
      : footScenes(category);

const AGAIN =
  "An image of these shoes is already made. Changing this makes it again, at the normal cost, the next time you press Generate. Continue?";

/**
 * Footwear: every pair of shoes with the outfit, model scene and background the AI chose for it.
 * Nothing is generated here; each choice can be changed first.
 */
export default function FootwearMatch({
  config,
  sources,
  tasks,
  locked,
  sourceUrl,
  action,
}: {
  config: Config;
  sources: Source[];
  tasks: Task[];
  /** The batch is running, or its settings are being edited. */
  locked: boolean;
  sourceUrl: (id: string) => string;
  action: (path: string, body?: Record<string, unknown>) => Promise<void>;
}) {
  const [categories, setCategories] = useState<FootCategory[]>([]);
  const [matching, setMatching] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<{ shoe: Source; picks: FootPicks; what: What } | null>(
    null,
  );
  const [photos, setPhotos] = useState<{ id: string; name: string | null }[] | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);

  useEffect(() => {
    get<{ collections: FootCategory[] }>("/api/studio/footwear-categories")
      .then((d) => setCategories(d.collections))
      .catch((e) => toast.error((e as Error).message));
  }, []);

  const shoes = sources.filter((s) => s.role === "lead");
  const open = shoes.filter((s) => needsMatch(parsePicks(s.picks), config)).length;
  const made = (id: string, cards: number[]) =>
    tasks.some((t) => t.source === id && cards.includes(t.card) && !!t.output);

  /** Asks for the next few shoes until none is left; the number open is read from a ref. */
  const left = useRef(open);
  left.current = open;
  const matchAll = useCallback(async () => {
    setMatching(true);
    try {
      while (left.current > 0) {
        const before = left.current;
        await action("footwear/match");
        // Let the refreshed batch reach this component.
        await new Promise((r) => setTimeout(r, 50));
        if (left.current >= before) break;
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setMatching(false);
    }
  }, [action]);

  // Newly saved shoes are matched at once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || locked || !open) return;
    started.current = true;
    void matchAll();
  }, [locked, open, matchAll]);

  async function work(id: string, path: string, body: Record<string, unknown>) {
    setBusy(id);
    try {
      await action(path, body);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  function rematch(shoe: Source, category?: string | null) {
    if (made(shoe.id, [FLATLAY_CARD, MODEL_CARD]) && !window.confirm(AGAIN)) return;
    void work(shoe.id, "footwear/match", { ids: [shoe.id], category });
  }
  async function choose(shoe: Source, picks: FootPicks, what: What) {
    setPhotos(null);
    setChoosing({ shoe, picks, what });
    try {
      const d = await get<{ references: { id: string; name: string | null }[] }>(
        `/api/studio/references?skill=${libraryOf(what, picks.category)}`,
      );
      setPhotos(d.references);
    } catch (e) {
      toast.error((e as Error).message);
      setChoosing(null);
    }
  }
  function pick(ref: string) {
    const { shoe, picks, what } = choosing!;
    setChoosing(null);
    if (picks[what] === ref) return;
    const card = SLOTS.find((s) => s.what === what)!.card;
    if (made(shoe.id, [card]) && !window.confirm(AGAIN)) return;
    void work(shoe.id, "footwear/pick", { id: shoe.id, what, ref });
  }

  const batchCategory = categories.find((c) => c.id === config.footCategory)?.name ?? "none";
  const still = locked || matching || !!busy;

  return (
    <>
      <div className="selection-bar">
        <span>
          {matching ? (
            <>
              <LoaderCircle className="spinning" size={14} /> Matching the shoes…{" "}
              <strong>{shoes.length - open}</strong> of {shoes.length} done
            </>
          ) : open ? (
            <>
              <strong>{open}</strong> of {shoes.length} still to match
            </>
          ) : (
            <>
              All <strong>{shoes.length}</strong> matched. Click a photo to change it, then press
              Generate.
            </>
          )}
        </span>
        <div className="selection-actions">
          {open > 0 && !matching && (
            <button className="primary" disabled={still} onClick={() => void matchAll()}>
              Match {open === shoes.length ? "the shoes" : "the rest"}
            </button>
          )}
        </div>
      </div>
      <div className="foot-list">
        {shoes.map((shoe) => {
          const picks = parsePicks(shoe.picks);
          const label = outfitLabel(shoe.name);
          const waiting = busy === shoe.id || (matching && needsMatch(picks, config));
          return (
            <article className="foot-row" key={shoe.id} aria-busy={waiting}>
              <header>
                <strong title={shoe.name}>{label}</strong>
                <label className="baby-pick">
                  Category
                  <select
                    aria-label={`Category of ${label}`}
                    value={picks?.own ? picks.category : ""}
                    disabled={still}
                    onChange={(e) => rematch(shoe, e.target.value || null)}
                  >
                    <option value="">Same as batch ({batchCategory})</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="text-button"
                  disabled={still}
                  onClick={() => rematch(shoe)}
                >
                  <RefreshCw size={13} /> Match again
                </button>
              </header>
              <div className="foot-slots">
                <figure>
                  <img src={sourceUrl(shoe.id)} alt={shoe.name} loading="lazy" />
                  <figcaption>Shoes</figcaption>
                </figure>
                {SLOTS.map(({ what, label: name }) => (
                  <figure key={what}>
                    <button
                      type="button"
                      disabled={still || !picks}
                      aria-label={`Change the ${name.toLowerCase()} of ${label}`}
                      onClick={() => picks && void choose(shoe, picks, what)}
                    >
                      {waiting ? (
                        <LoaderCircle className="spinning" size={20} />
                      ) : picks?.[what] ? (
                        <>
                          <img src={refUrl(picks[what])} alt={name} loading="lazy" />
                          <span>Change</span>
                        </>
                      ) : (
                        <ImageOff size={20} />
                      )}
                    </button>
                    <figcaption>{name}</figcaption>
                  </figure>
                ))}
              </div>
              {!waiting && picks?.reason && <p>{picks.reason}.</p>}
            </article>
          );
        })}
      </div>

      <Dialog open={!!choosing} onOpenChange={(o) => !o && setChoosing(null)}>
        <DialogContent className="foot-dialog">
          <DialogTitle>
            {choosing && SLOTS.find((s) => s.what === choosing.what)!.label} for{" "}
            {choosing && outfitLabel(choosing.shoe.name)}
          </DialogTitle>
          <DialogDescription>
            Click a photo to use it. New photos are added in the settings on the left.
          </DialogDescription>
          {!photos ? (
            <LoaderCircle className="spinning" size={22} />
          ) : (
            <div className="foot-choices">
              {photos.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className={choosing?.picks[choosing.what] === p.id ? "active" : ""}
                  aria-label={p.name ?? "Reference photo"}
                  aria-pressed={choosing?.picks[choosing.what] === p.id}
                  onMouseEnter={() => setZoom(p.id)}
                  onMouseLeave={() => setZoom(null)}
                  onClick={() => pick(p.id)}
                >
                  <img
                    src={refUrl(p.id)}
                    alt=""
                    loading="lazy"
                    className={zoom === p.id ? "whole" : ""}
                  />
                </button>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
