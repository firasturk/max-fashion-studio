import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import { postForm } from "@/api";
import { makeReference } from "@/lib/image";
import { MAX_SORT_PHOTOS, isNotFlatLay, outfitKey, type PhotoSort } from "@shared/baby";
import type { Config } from "@shared/config";
import type { Pending } from "./SourcesTab";

const AT_ONCE = 3;

/**
 * AI Baby: every newly added product is looked at once. The studio unticks what is not a flat lay
 * front (tags, packaging, backs, group shots, earlier results) and says which baby wears each
 * photo. Whatever the person changes by hand is never overwritten.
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
      .map((g) => g.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })))
      .filter((g) => g.length > 1 && g.length <= MAX_SORT_PHOTOS && !g.some((p) => p.touched));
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
      let sorted: PhotoSort[] | null = null;
      try {
        const form = new FormData();
        for (const p of group) form.append("file", await makeReference(p.file, 640, 0.85), "p.jpg");
        sorted = (await postForm<{ photos: PhotoSort[] | null }>("/api/studio/baby-sort", form))
          .photos;
      } catch (e) {
        toast.error(
          `The photos could not be sorted (${(e as Error).message}). Tick them and choose the baby yourself.`,
          { id: "baby-sort" },
        );
      }
      const at = new Map(group.map((p, i) => [p.url, i]));
      patch(new Set(at.keys()), (p) => {
        const s = sorted?.[at.get(p.url)!];
        return {
          sorting: false,
          ...(s && !p.touched
            ? { role: s.use ? ("lead" as const) : ("supporting" as const), baby: s.baby }
            : {}),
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
