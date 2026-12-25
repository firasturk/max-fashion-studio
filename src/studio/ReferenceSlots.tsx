import { useState } from "react";
import { LoaderCircle, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { get } from "@/api";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { BABY_POSES, isBaby, type Config } from "@shared/config";
import { babyLibrary } from "@shared/baby";
import { referenceSlots, type RefPicks, type Slot } from "@shared/references";

interface Photo {
  id: string;
  name: string | null;
}
const refUrl = (id: string) => `/api/studio/references/${id}/file`;
const POSE_TITLE = { standing: "Standing", seated: "Seated", lying: "Lying" } as const;

/** One product: the reference photo of each of its images, automatic until one is chosen. */
export default function ReferenceSlots({
  config,
  label,
  skill,
  babies,
  picks,
  made,
  onPick,
}: {
  config: Config;
  label: string;
  /** The photo's own skill, whose library is offered instead of the batch's. */
  skill?: string | null;
  /** The baby of every leading photo; more than one in a pack. */
  babies: (number | null | undefined)[];
  picks: RefPicks;
  /** Images that exist already: their reference is fixed. */
  made: number[];
  onPick?: (card: number, ref: string | null) => Promise<void> | void;
}) {
  const [choosing, setChoosing] = useState<Slot | null>(null);
  const [groups, setGroups] = useState<{ title: string; photos: Photo[] }[] | null>(null);
  const [busy, setBusy] = useState(false);
  /** A chosen photo that was deleted from the library since. */
  const [gone, setGone] = useState<string[]>([]);
  const baby = isBaby(config.mode);
  const ticked = config.refs?.length ?? 0;
  const auto = ticked ? `Auto, from ${ticked} ticked` : "Automatic";

  async function open(slot: Slot) {
    setGroups(null);
    setChoosing(slot);
    const libraries = baby
      ? BABY_POSES.map((p) => ({
          title: POSE_TITLE[p],
          id: babyLibrary(p, config.babyCollection),
        }))
      : [{ title: "", id: skill || config.skill || "zaid" }];
    try {
      setGroups(
        await Promise.all(
          libraries.map(async (l) => ({
            title: l.title,
            photos: (
              await get<{ references: Photo[] }>(
                `/api/studio/references?skill=${encodeURIComponent(l.id)}`,
              )
            ).references,
          })),
        ),
      );
    } catch (e) {
      toast.error((e as Error).message);
      setChoosing(null);
    }
  }
  async function pick(ref: string | null) {
    const slot = choosing!;
    setChoosing(null);
    if ((picks[slot.card] ?? null) === ref) return;
    setBusy(true);
    try {
      await onPick?.(slot.card, ref);
    } finally {
      setBusy(false);
    }
  }
  const filled = groups?.filter((g) => g.photos.length) ?? [];

  return (
    <div className="ref-slots" role="group" aria-label={`Reference photos of ${label}`}>
      <strong>{label} · Reference photo</strong>
      <div>
        {referenceSlots(config, babies).map((slot) => {
          const chosen = slot.follows ? undefined : picks[slot.card];
          const ref = chosen && !gone.includes(chosen) ? chosen : undefined;
          const done = made.includes(slot.card);
          const state = slot.follows
            ? "Same room, other pose"
            : ref
              ? "Your choice"
              : done
                ? "Already made"
                : auto;
          return (
            <button
              type="button"
              key={slot.label}
              className={ref ? "chosen" : ""}
              disabled={slot.follows || done || busy || !onPick}
              aria-label={`${slot.label} of ${label}: ${state}`}
              onClick={() => void open(slot)}
            >
              <span className="ref-slot-photo">
                {ref ? (
                  <img
                    src={refUrl(ref)}
                    alt=""
                    loading="lazy"
                    onError={() => setGone((g) => [...g, ref])}
                  />
                ) : (
                  <Sparkles size={18} />
                )}
              </span>
              <span>
                <b>{slot.label}</b>
                {state}
              </span>
            </button>
          );
        })}
      </div>
      <Dialog open={!!choosing} onOpenChange={(o) => !o && setChoosing(null)}>
        <DialogContent className="foot-dialog">
          <DialogTitle>Choose a reference photo</DialogTitle>
          <DialogDescription>
            {label}, {choosing?.label}
          </DialogDescription>
          <button type="button" className="secondary" onClick={() => void pick(null)}>
            <Sparkles size={15} /> Automatic
          </button>
          {!groups ? (
            <LoaderCircle className="spinning" size={22} />
          ) : !filled.length ? (
            <p>No photos in this library yet. Add some in the settings on the left.</p>
          ) : (
            filled.map((g) => (
              <section key={g.title}>
                {g.title && <h4 className="ref-group">{g.title}</h4>}
                <div className="foot-choices">
                  {g.photos.map((p) => {
                    const on = !!choosing && picks[choosing.card] === p.id;
                    return (
                      <button
                        type="button"
                        key={p.id}
                        className={on ? "active" : ""}
                        aria-pressed={on}
                        aria-label={p.name ?? "Reference photo"}
                        onClick={() => void pick(p.id)}
                      >
                        <img src={refUrl(p.id)} alt="" loading="lazy" />
                      </button>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
