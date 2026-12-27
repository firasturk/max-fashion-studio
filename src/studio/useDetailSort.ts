import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import { postForm } from "@/api";
import { makeReference } from "@/lib/image";
import { productKey } from "@shared/naming";
import { MAX_DETAIL_SORT, detailRoles, type DetailSort } from "@shared/references";
import type { Pending } from "./SourcesTab";

const AT_ONCE = 3;

/**
 * Creative direction: every newly added product folder is looked at once. Its _01/_02 photos stay
 * the main photos and up to three others are used for outfit detail. When no main photo can be
 * used, the best other photo takes its place. Whatever the person changes by hand is kept.
 */
export function useDetailSort(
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
    const fresh = pending.filter((p) => p.extra && !seen.current.has(p.url));
    if (!fresh.length) return;
    for (const p of fresh) seen.current.add(p.url);
    const patch = (urls: Set<string>, f: (p: Pending) => Partial<Pending>) =>
      setPending((all) => all.map((p) => (urls.has(p.url) ? { ...p, ...f(p) } : p)));

    const jobs = [...new Set(fresh.map((p) => productKey(p.name)))]
      .map((key) => pending.filter((p) => productKey(p.name) === key))
      .filter((g) => !g.some((p) => p.touched))
      .map((g) =>
        [...g.filter((p) => !p.extra), ...g.filter((p) => p.extra)].slice(0, MAX_DETAIL_SORT),
      )
      .filter((g) => g.length > 1);
    patch(new Set(jobs.flat().map((p) => p.url)), () => ({ sorting: true }));
    queue.current.push(...jobs);

    const next = async (): Promise<void> => {
      const group = queue.current.shift();
      if (!group) return;
      running.current++;
      const main = group.filter((p) => !p.extra).length;
      let sort: DetailSort | null = null;
      try {
        const form = new FormData();
        form.append("main", String(main));
        for (const p of group) form.append("file", await makeReference(p.file, 640, 0.85), "p.jpg");
        sort = (await postForm<{ sort: DetailSort | null }>("/api/studio/detail-sort", form)).sort;
      } catch (e) {
        toast.error(
          `The detail photos could not be chosen (${(e as Error).message}). You can choose them under each photo.`,
          { id: "detail-sort" },
        );
      }
      const roles = detailRoles(sort, main, group.length);
      const at = new Map(group.map((p, i) => [p.url, i]));
      patch(new Set(at.keys()), (p) =>
        p.touched ? { sorting: false } : { sorting: false, role: roles[at.get(p.url)!] },
      );
      running.current--;
      await next();
    };
    while (running.current < AT_ONCE && queue.current.length) void next();
  }, [active, pending, setPending]);
}
