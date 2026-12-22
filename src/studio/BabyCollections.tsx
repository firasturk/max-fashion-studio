import { useEffect, useState } from "react";
import { toast } from "sonner";
import { del, get, post, put } from "@/api";
import type { BabyCollection } from "@shared/baby";
import Picker from "./Picker";

const NORMAL = "normal";
const API = "/api/studio/baby-collections";

/**
 * Which set of reference photos an AI Baby batch follows: the normal libraries, or a special
 * collection with its own standing, seated and lying photos.
 */
export default function BabyCollections({
  value,
  locked,
  onChange,
}: {
  value: string;
  locked: boolean;
  onChange: (id: string) => void;
}) {
  const [list, setList] = useState<BabyCollection[] | null>(null);
  useEffect(() => {
    get<{ collections: BabyCollection[] }>(API)
      .then((d) => setList(d.collections))
      .catch((e) => toast.error((e as Error).message));
  }, []);
  const current = list?.find((c) => c.id === value);
  // A collection somebody deleted must not stay selected for a new batch.
  const gone = !!value && !!list && !current;
  useEffect(() => {
    if (gone && !locked) onChange("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone, locked]);

  async function act(work: () => Promise<void>) {
    try {
      await work();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  function create() {
    const name = window.prompt("Name of the special collection (for example: Eid 2027)")?.trim();
    if (!name) return;
    void act(async () => {
      const d = await post<{ id: string; collections: BabyCollection[] }>(API, { name });
      setList(d.collections);
      onChange(d.id);
      toast.success(`"${name}" created. Add its standing, seated and lying photos below.`);
    });
  }
  function rename(c: BabyCollection) {
    const name = window.prompt("New name for this collection", c.name)?.trim();
    if (!name || name === c.name) return;
    void act(async () => {
      setList(
        (await put<{ collections: BabyCollection[] }>(`${API}/${c.id}`, { name })).collections,
      );
    });
  }
  function remove(c: BabyCollection) {
    if (
      !window.confirm(
        `Delete "${c.name}" for everyone, with all its standing, seated and lying reference photos? This cannot be undone. Images already generated are kept.`,
      )
    )
      return;
    void act(async () => {
      const d = await del<{ collections: BabyCollection[] }>(`${API}/${c.id}`);
      onChange("");
      setList(d.collections);
      toast.success(`"${c.name}" deleted.`);
    });
  }

  return (
    <>
      <div className="field-row">
        <label className="field-label">Reference collection</label>
        {!locked && (
          <span className="field-row-actions">
            {current && (
              <>
                <button
                  type="button"
                  className="text-button"
                  aria-label="Rename collection"
                  onClick={() => rename(current)}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="text-button"
                  aria-label="Delete collection"
                  onClick={() => remove(current)}
                >
                  Delete
                </button>
              </>
            )}
            <button
              type="button"
              className="text-button"
              aria-label="New collection"
              onClick={create}
            >
              {current ? "New" : "New collection"}
            </button>
          </span>
        )}
      </div>
      <Picker
        value={value || NORMAL}
        label="Reference collection"
        disabled={locked}
        items={[NORMAL, ...(list ?? []).map((c) => c.id)]}
        render={(v) =>
          v === NORMAL
            ? "Normal"
            : (list?.find((c) => c.id === v)?.name ?? (list ? "Deleted collection" : "Loading…"))
        }
        onChange={(v) => onChange(v === NORMAL ? "" : v)}
      />
      <div className="prompt-tip">
        {value
          ? "This batch uses only the photos of this collection. The normal libraries are not mixed in."
          : "For a special collection with its own backgrounds, press New collection. It gets its own standing, seated and lying photos."}
      </div>
    </>
  );
}
