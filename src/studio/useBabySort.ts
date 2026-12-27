import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import { postForm } from "@/api";
import { makeReference } from "@/lib/image";
import {
  MAX_SORT_PHOTOS,
  byShot,
  isNotFlatLay,
  outfitKey,
  withCopies,
  type ProductSort,
} from "@shared/baby";
import type { Config } from "@shared/config";
import type { Pending } from "./SourcesTab";

const AT_ONCE = 3;

/** For every photo the position of the photo it is an exact copy of ("..._01 copy 2"), or its own. */
async function findCopies(group: Pending[]): Promise<number[]> {
  const hashes = await Promise.all(
    group.map(async (p) => {
      // Files of a different size cannot be copies, so most photos are never read in full.
      if (!group.some((x) => x !== p && x.file.size === p.file.size)) return p.url;
      const hash = await crypto.subtle.digest("SHA-256", await p.file.arrayBuffer());
      return Array.from(new Uint8Array(hash)).join();
    }),
  );
  return hashes.map((h) => {
    const alike = group.map((_, i) => i).filter((i) => hashes[i] === h);
    // The original has the shortest name.
    return alike.reduce((a, b) => (group[b].name.length < group[a].name.length ? b : a));
  });
}

/**
 * AI Baby: every newly added product is looked at once. The studio unticks what is not a flat lay
 * front (tags, packaging, backs, group shots, earlier results) and says which baby wears each
 * photo. Of identical items only one stays ticked. Whatever the person changes by hand is never overwritten.
 */
export function useBabySort(
  config: Config,
  active: boolean,
  pending: Pending[],
  setPending: Dispatch<SetStateAction<Pending[]>>,
) {
  const seen = useRef(new Set<string>());
  const queue = useRef<Pending[][]>([]);
  const running = useRef(0);
  useEffect(() => {
    if (!active) return;
    // Cancelled: the photos still waiting to be looked at are dropped.
    if (!pending.length) queue.current = [];
    const fresh = pending.filter((p) => !seen.current.has(p.url));
    if (!fresh.length) return;
    for (const p of fresh) seen.current.add(p.url);
    const patch = (urls: Set<string>, f: (p: Pending) => Partial<Pending>) =>
      setPending((all) => all.map((p) => (urls.has(p.url) ? { ...p, ...f(p) } : p)));

    const touched = new Set(fresh.map((p) => outfitKey(p.name, config.babyOutfit)));
    const groups = new Map<string, Pending[]>();
    for (const p of pending) {
      const key = outfitKey(p.name, config.babyOutfit);
      if (touched.has(key)) groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    const out = new Set(fresh.filter((p) => isNotFlatLay(p.name)).map((p) => p.url));
    const jobs = [...groups.values()]
      .map((g) => g.filter((p) => !isNotFlatLay(p.name)))
      // A folder arrives in any order; the babies are numbered in the order of the file names.
      .map((g) => g.sort((a, b) => byShot(a.name, b.name)))
      .filter((g) => g.length > 1 && !g.some((p) => p.touched));
    const waiting = new Set(jobs.flat().map((p) => p.url));
    patch(new Set([...out, ...waiting]), (p) => ({
      ...(out.has(p.url) && !p.touched ? { role: "supporting" as const } : {}),
      sorting: waiting.has(p.url),
    }));
    queue.current.push(...jobs);

    const next = async (): Promise<void> => {
      const group = queue.current.shift();
      if (!group) return;
      running.current++;
      let copyOf = group.map((_, i) => i);
      let sort: ProductSort | null = null;
      try {
        copyOf = await findCopies(group);
        const originals = group.filter((_, i) => copyOf[i] === i);
        if (originals.length > 1 && originals.length <= MAX_SORT_PHOTOS) {
          const form = new FormData();
          for (const p of originals)
            form.append("file", await makeReference(p.file, 640, 0.85), "p.jpg");
          sort = (await postForm<{ sort: ProductSort | null }>("/api/studio/baby-sort", form)).sort;
        }
      } catch (e) {
        toast.error(
          `The photos could not be sorted (${(e as Error).message}). Tick them and choose the baby yourself.`,
          { id: "baby-sort" },
        );
      }
      const { pack, photos } = withCopies(copyOf, sort);
      const at = new Map(group.map((p, i) => [p.url, i]));
      patch(new Set(at.keys()), (p) => {
        const s = photos[at.get(p.url)!];
        // Not sorted: only exact copies are unticked, the rest stays as it was.
        if (p.touched || (!sort && !pack)) return { sorting: false };
        return {
          sorting: false,
          role: s.use ? ("lead" as const) : ("supporting" as const),
          baby: s.baby,
          sortedBaby: s.baby,
          sameAs: s.same === null ? undefined : group[s.same].name,
          pack,
        };
      });
      running.current--;
      await next();
    };
    while (running.current < AT_ONCE && queue.current.length) void next();
    // Grouping changes do not sort again: the numbers already set stay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, pending]);
}
