import { useEffect, useState } from "react";
import { toast } from "sonner";
import { del, get, post, put } from "@/api";
import type { BabyCollection } from "@shared/baby";
import Picker from "./Picker";

const NONE = "none";

/** The words and the address of one kind of collection. */
export interface CollectionTexts {
  api: string;
  label: string;
  /** "collection" or "category" */
  word: string;
  example: string;
  /** What each entry holds, as in "with all its ...". */
  holds: string;
  /** Shown when nothing is chosen. */
  none: string;
}

export const BABY_TEXTS: CollectionTexts = {
  api: "/api/studio/baby-collections",
  label: "Reference collection",
  word: "collection",
  example: "Eid 2027",
  holds: "standing, seated and lying photos",
  none: "Normal",
};

export const FOOTWEAR_TEXTS: CollectionTexts = {
  api: "/api/studio/footwear-categories",
  label: "Category",
  word: "category",
  example: "Kids sport",
  holds: "outfits, model scenes and flat lay backgrounds",
  none: "Choose a category",
};

/**
 * Which set of reference photos a batch follows: an AI Baby special collection (or the normal
 * libraries), or a footwear category.
 */
export default function CollectionPicker({
  texts,
  value,
  locked,
  onChange,
  onName,
}: {
  texts: CollectionTexts;
  value: string;
  locked: boolean;
  onChange: (id: string) => void;
  /** Told the name of the chosen entry, also after a rename; empty while there is none. */
  onName?: (name: string) => void;
}) {
  const [list, setList] = useState<BabyCollection[] | null>(null);
  useEffect(() => {
    get<{ collections: BabyCollection[] }>(texts.api)
      .then((d) => setList(d.collections))
      .catch((e) => toast.error((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const current = list?.find((c) => c.id === value);
  const name = current?.name ?? "";
  useEffect(() => onName?.(name), [name, onName]);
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
    const name = window
      .prompt(`Name of the new ${texts.word} (for example: ${texts.example})`)
      ?.trim();
    if (!name) return;
    void act(async () => {
      const d = await post<{ id: string; collections: BabyCollection[] }>(texts.api, { name });
      setList(d.collections);
      onChange(d.id);
      toast.success(`"${name}" created. Add its ${texts.holds} below.`);
    });
  }
  function rename(c: BabyCollection) {
    const name = window.prompt(`New name for this ${texts.word}`, c.name)?.trim();
    if (!name || name === c.name) return;
    void act(async () => {
      setList(
        (await put<{ collections: BabyCollection[] }>(`${texts.api}/${c.id}`, { name }))
          .collections,
      );
    });
  }
  function remove(c: BabyCollection) {
    if (
      !window.confirm(
        `Delete "${c.name}" for everyone, with all its ${texts.holds}? This cannot be undone. Images already generated are kept.`,
      )
    )
      return;
    void act(async () => {
      const d = await del<{ collections: BabyCollection[] }>(`${texts.api}/${c.id}`);
      onChange("");
      setList(d.collections);
      toast.success(`"${c.name}" deleted.`);
    });
  }

  return (
    <>
      <div className="field-row">
        <label className="field-label">{texts.label}</label>
        {!locked && (
          <span className="field-row-actions">
            {current && (
              <>
                <button
                  type="button"
                  className="text-button"
                  aria-label={`Rename ${texts.word}`}
                  onClick={() => rename(current)}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="text-button"
                  aria-label={`Delete ${texts.word}`}
                  onClick={() => remove(current)}
                >
                  Delete
                </button>
              </>
            )}
            <button
              type="button"
              className="text-button"
              aria-label={`New ${texts.word}`}
              onClick={create}
            >
              {current ? "New" : `New ${texts.word}`}
            </button>
          </span>
        )}
      </div>
      <Picker
        value={value || NONE}
        label={texts.label}
        className={value ? "picker picker-strip" : "picker"}
        disabled={locked}
        items={[NONE, ...(list ?? []).map((c) => c.id)]}
        render={(v) =>
          v === NONE
            ? texts.none
            : (list?.find((c) => c.id === v)?.name ?? (list ? `Deleted ${texts.word}` : "Loading…"))
        }
        onChange={(v) => onChange(v === NONE ? "" : v)}
      />
    </>
  );
}
