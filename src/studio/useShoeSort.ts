import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import { postForm } from "@/api";
import { makeReference } from "@/lib/image";
import { byShot, isNotFlatLay, outfitKey } from "@shared/baby";
import { arrangeShoes, shoeRoles, type ShoeSort } from "@shared/footwear";
import { MAX_DETAIL_SORT } from "@shared/references";
import type { Pending } from "./SourcesTab";

const AT_ONCE = 3;
const keyOf = (p: Pending) => outfitKey(p.name, "product");

/**
 * Footwear: every pair always has one main photo and at most a few details. The AI looks once at
 * each newly added pair, picks them and leaves out tags, boxes and repeats. Without its answer the
 * first photo is the main one and the next ones are details. Changes made by hand are kept.
 */
export function useShoeSort(
  active: boolean,
  pending: Pending[],
  setPending: Dispatch<SetStateAction<Pending[]>>,
) {
  const seen = useRef(new Set<string>());
  const queue = useRef<Pending[][]>([]);
  const running = useRef(0);
  const was = useRef(false);
  const handedOver = useRef(false);
  /** Answers that arrive after the person went to another approach are dropped. */
  const visit = useRef(0);

  useEffect(() => {
    if (active === was.current) return;
    was.current = active;
    handedOver.current = active;
    visit.current++;
    queue.current = [];
    running.current = 0;
    seen.current.clear();
    // The photos come from, or go to, an approach where every ticked photo is a lead.
    setPending((all) =>
      all.map((p) => ({
        ...p,
        chosen: undefined,
        sorting: false,
        touched: false,
        extra: undefined,
        role:
          isNotFlatLay(p.name) || (p.touched && p.role === "supporting") ? "supporting" : "lead",
      })),
    );
  }, [active, setPending]);

  // One main photo per pair, whatever was added, removed or unticked.
  useEffect(() => {
    if (!active) return;
    const roles = arrangeShoes(pending);
    if (roles.every((r, i) => r === pending[i].role)) return;
    setPending((all) => {
      const next = arrangeShoes(all);
      return all.map((p, i) => (p.role === next[i] ? p : { ...p, role: next[i] }));
    });
  }, [active, pending, setPending]);

  useEffect(() => {
    if (!active) return;
    // The photos were just reset for this approach: look at them once that is done.
    if (handedOver.current) {
      handedOver.current = false;
      return;
    }
    // Cancelled: the photos still waiting to be looked at are dropped.
    if (!pending.length) queue.current = [];
    const fresh = pending.filter((p) => !seen.current.has(p.url));
    if (!fresh.length) return;
    for (const p of fresh) seen.current.add(p.url);
    const jobs = [...new Set(fresh.map(keyOf))]
      .map((key) => pending.filter((p) => keyOf(p) === key))
      .filter((g) => !g.some((p) => p.touched))
      .map((g) =>
        g
          .filter((p) => !isNotFlatLay(p.name))
          .sort((a, b) => byShot(a.name, b.name))
          .slice(0, MAX_DETAIL_SORT),
      )
      .filter((g) => g.length > 1);
    if (!jobs.length) return;
    const patch = (urls: Set<string>, f: (p: Pending) => Partial<Pending>) =>
      setPending((all) => all.map((p) => (urls.has(p.url) ? { ...p, ...f(p) } : p)));
    patch(new Set(jobs.flat().map((p) => p.url)), () => ({ sorting: true }));
    queue.current.push(...jobs);

    const mine = visit.current;
    const next = async (): Promise<void> => {
      const group = queue.current.shift();
      if (!group) return;
      running.current++;
      let sort: ShoeSort | null = null;
      try {
        const form = new FormData();
        for (const p of group) form.append("file", await makeReference(p.file, 640, 0.85), "p.jpg");
        sort = (await postForm<{ sort: ShoeSort | null }>("/api/studio/shoe-sort", form)).sort;
      } catch (e) {
        if (visit.current === mine)
          toast.error(
            `The shoe details could not be chosen (${(e as Error).message}). You can choose them under each photo.`,
            { id: "shoe-sort" },
          );
      }
      if (visit.current !== mine) return;
      const roles = sort && shoeRoles(sort, group.length);
      const at = new Map(group.map((p, i) => [p.url, i]));
      patch(new Set(at.keys()), (p) => {
        const role = roles?.[at.get(p.url)!];
        return role ? { sorting: false, role, chosen: role } : { sorting: false };
      });
      running.current--;
      await next();
    };
    while (running.current < AT_ONCE && queue.current.length) void next();
  }, [active, pending, setPending]);
}
