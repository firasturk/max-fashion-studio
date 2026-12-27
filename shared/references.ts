/** Choosing reference photos before generating, and the detail photos of Creative direction. */
import { BABY_POSES, isBaby, isFootwear, type BabyPose, type Config } from "./config";
import { cardsForSource, isNotFlatLay, outfitKey } from "./baby";
import { MAX_EXTRA_ANGLES } from "./footwear";
import { productKey, shotNumber } from "./naming";
import { isTagPhoto } from "./drive";
import { isCampaignShot } from "./paths";

/** Creative direction: at most this many extra photos show the engine more of the outfit. */
export const MAX_DETAIL_PHOTOS = 3;
/** The most photos of one product the AI looks at. */
export const MAX_DETAIL_SORT = 12;
/** Ticked reference photos in one batch. */
export const MAX_TICKED = 200;

/** Approaches where a reference photo can be chosen before generating. */
export function picksReferences(mode: string): boolean {
  return mode === "7" || isBaby(mode);
}

/** Creative direction: the other photos of a product show the engine more of the outfit. */
export function usesDetailPhotos(mode: string): boolean {
  return mode === "7";
}

/** The most detail photos one product can have; 0 when the approach has none. */
export function maxDetails(mode: string): number {
  return isFootwear(mode) ? MAX_EXTRA_ANGLES : usesDetailPhotos(mode) ? MAX_DETAIL_PHOTOS : 0;
}

/** Reference photo chosen for an image, by image number; stored with every photo of the product. */
export type RefPicks = Record<string, string>;

export function parseRefPicks(json: string | null | undefined): RefPicks {
  if (!json) return {};
  try {
    const d = JSON.parse(json) as unknown;
    if (!d || typeof d !== "object" || Array.isArray(d)) return {};
    return Object.fromEntries(
      Object.entries(d).filter(
        ([k, v]) => /^[1-9]$/.test(k) && typeof v === "string" && !!v && v.length <= 80,
      ),
    ) as RefPicks;
  } catch {
    return {};
  }
}

/** Photos with the same key are one product and share the reference choice of each image. */
export function pickKey(config: Pick<Config, "mode" | "babyOutfit">, name: string): string {
  return isBaby(config.mode) ? outfitKey(name, config.babyOutfit) : productKey(name);
}

/** The ticked photos of a library, or all of it when none of them is ticked. */
export function tickedOnly<T extends { id: string }>(library: T[], ticked: string[] = []): T[] {
  const wanted = new Set(ticked);
  const some = library.filter((r) => wanted.has(r.id));
  return some.length ? some : library;
}

/** AI Baby: a ticked photo brings its own pose, whatever poses are chosen for the batch. */
export function posesWithTicks(chosen: BabyPose[], ticked: BabyPose[]): BabyPose[] {
  return ticked.length ? BABY_POSES.filter((p) => ticked.includes(p)) : chosen;
}

export interface Slot {
  card: number;
  label: string;
  /** The other babies of a pack follow the first one. */
  follows: boolean;
}

/** The reference choices of one product: one per image, or the first baby of a pack. */
export function referenceSlots(config: Config, babies: (number | null | undefined)[]): Slot[] {
  if (!babies.length) return [];
  const pack = isBaby(config.mode) && babies.some((b) => !!b);
  if (pack)
    return [...new Set(babies)].map((_, i) => ({
      card: 1,
      label: `Baby ${i + 1}`,
      follows: i > 0,
    }));
  const word = isBaby(config.mode) ? "Image" : "Look";
  return Array.from({ length: cardsForSource(config, null) }, (_, i) => ({
    card: i + 1,
    label: `${word} ${i + 1}`,
    follows: false,
  }));
}

/* ───────────── Creative direction: sorting the photos of a product folder ───────────── */

/** A photo that is never worth looking at: tags and earlier results. */
const never = (name: string) => isTagPhoto(name) || isNotFlatLay(name);

export interface FolderShots<T> {
  main: T[];
  /** Other photos of the same product, which may show the outfit in more detail. */
  extra: T[];
}

/**
 * Photos of uploaded folders by product. A product keeps its _01/_02 shots as main photos. Without
 * them it is only used when it has several photos, and the AI then picks the main one.
 */
export function folderShots<T>(photos: T[], nameOf: (t: T) => string): Map<string, FolderShots<T>> {
  const out = new Map<string, FolderShots<T>>();
  for (const p of photos) {
    const key = productKey(nameOf(p));
    const g = out.get(key) ?? { main: [], extra: [] };
    if (isCampaignShot(nameOf(p))) g.main.push(p);
    else if (!never(nameOf(p))) g.extra.push(p);
    out.set(key, g);
  }
  for (const [key, g] of out) {
    g.extra.sort((a, b) => shotNumber(nameOf(a)) - shotNumber(nameOf(b)));
    if (!g.main.length && g.extra.length < 2) out.delete(key);
  }
  return out;
}

export interface DetailSort {
  /** Main photos that show no worn outfit (a tag, packaging), by position. */
  unusable: number[];
  /** Photos that show more of the outfit, most useful first. */
  details: number[];
  /** The photo to generate from when no main photo can be used. */
  best: number | null;
}

const integers = { type: "array", items: { type: "integer" } };

export const DETAIL_SCHEMA = {
  type: "object",
  properties: { unusable: integers, details: integers, best: { type: "integer" } },
  required: ["unusable", "details", "best"],
};

/** `main` photos come first in the attached list. */
export function detailInstruction(main: number, total: number): string {
  const which = main
    ? `Images 1 to ${main} are the MAIN photos the new pictures are made from; images ${main + 1} to ${total} are the other photos.`
    : `None of the ${total} images was chosen as the main photo yet.`;
  return `The attached images, numbered from 1 in order, are the photos of ONE product of a clothing retailer. ${which} Answer with JSON only, with three keys. unusable: the numbers of main photos that do not show the product worn or laid out at all, only a price tag, a label, packaging or an unrelated picture; otherwise an empty list. best: the number of the photo that shows the whole outfit best from the front, worn by a model when there is one. details: the numbers of the other photos that show something about the outfit the main photos do not show as clearly, most useful first, at most ${MAX_DETAIL_PHOTOS}: a close-up of the fabric, print, collar, buttons, seams, pocket or trim, the side, or the back. Leave out of details: main photos, price tags, care labels, packaging, near-identical repeats, photos of a different product or a different colour, and photos too blurred to help. An empty list is a good answer when nothing adds to the main photos.`;
}

/** Null when the answer cannot be used: the main photos then stay and no detail photo is added. */
export function parseDetailSort(text: string, main: number, total: number): DetailSort | null {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?/i, "")
        .replace(/```$/, ""),
    ) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!d || !Array.isArray(d.details)) return null;
  const list = (v: unknown) =>
    [...new Set((Array.isArray(v) ? v : []).map((n) => Number(n) - 1))].filter(
      (i) => Number.isInteger(i) && i >= 0 && i < total,
    );
  const unusable = list(d.unusable).filter((i) => i < main);
  const best = list([d.best])[0] ?? null;
  const needsBest = unusable.length === main;
  const chosen = needsBest && best !== null && !unusable.includes(best) ? best : null;
  return {
    unusable,
    details: list(d.details)
      .filter((i) => i >= main && i !== chosen)
      .slice(0, MAX_DETAIL_PHOTOS),
    best: chosen,
  };
}

/** The role of every photo after sorting, main photos first. */
export function detailRoles(
  sort: DetailSort | null,
  main: number,
  total: number,
): ("lead" | "part" | "supporting")[] {
  return Array.from({ length: total }, (_, i) => {
    if (i === sort?.best) return "lead";
    // Without another photo to use, a main photo stays, as it always did.
    if (i < main)
      return sort &&
        sort.unusable.includes(i) &&
        (sort.best !== null || sort.unusable.length < main)
        ? "supporting"
        : "lead";
    return sort?.details.includes(i) ? "part" : "supporting";
  });
}
