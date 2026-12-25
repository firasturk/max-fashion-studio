import { useEffect, useState } from "react";
import { toast } from "sonner";
import { get, post } from "@/api";
import { FOOT_OLD_BACKGROUNDS, footBackgrounds } from "@shared/footwear";
import ReferenceLibrary from "./ReferenceLibrary";

/**
 * Flat lay backgrounds of one footwear category. Photos from when all categories shared one set
 * are shown below until the team has moved them into a category.
 */
export default function FootwearBackgrounds({ category }: { category: string }) {
  const [old, setOld] = useState<{ id: string; name: string | null }[]>([]);
  const [moved, setMoved] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<{ references: { id: string; name: string | null }[] }>(
      `/api/studio/references?skill=${FOOT_OLD_BACKGROUNDS}`,
    )
      .then((d) => setOld(d.references))
      .catch(() => setOld([]));
  }, []);

  async function move(ids: string[]) {
    setBusy(true);
    try {
      await post("/api/studio/footwear/backgrounds", { category, ids });
      setOld((l) => l.filter((r) => !ids.includes(r.id)));
      setMoved((n) => n + 1);
      toast.success(`${ids.length} background${ids.length === 1 ? "" : "s"} moved here.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ReferenceLibrary
        key={moved}
        skill={footBackgrounds(category)}
        title="Flat lay backgrounds for this category"
        hint="The shoes are placed to fit the photo. A product in the photo only shows how the shoes are placed."
      />
      {old.length > 0 && (
        <>
          <div className="field-row">
            <label className="field-label">Backgrounds without a category</label>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void move(old.map((r) => r.id))}
            >
              Move all here
            </button>
          </div>
          <div className="mood-strip">
            {old.map((r) => (
              <figure key={r.id}>
                <button
                  type="button"
                  className="foot-move"
                  disabled={busy}
                  aria-label={`Move ${r.name ?? "this background"} to this category`}
                  title="Move to this category"
                  onClick={() => void move([r.id])}
                >
                  <img src={`/api/studio/references/${r.id}/file`} alt="" loading="lazy" />
                </button>
              </figure>
            ))}
          </div>
          <div className="prompt-tip">
            Added earlier for all categories, and not used for new matches until moved. Click a
            photo to move it to this category.
          </div>
        </>
      )}
    </>
  );
}
