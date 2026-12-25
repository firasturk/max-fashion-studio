/**
 * AI Baby: flat lay photos of a product become a photo of an AI-generated baby wearing it.
 * The photos of one outfit go to the engine together with one photo from the reference libraries
 * (standing, seated, lying), which sets the pose, the place, the light and the look of the baby.
 */
import {
  BABY_POSES,
  type BabyGender,
  type BabyGrouping,
  type BabyPose,
  type Config,
  cardsPerSource,
  isBaby,
  isFootwear,
} from "./config";
import { productId, productKey } from "./naming";
import { sanitizeChildPrompt } from "./safety";

export const BABY_POSE_LABEL: Record<BabyPose, string> = {
  standing: "Standing",
  seated: "Seated",
  lying: "Lying",
};

/** A special collection: its own standing, seated and lying photos, apart from the normal ones. */
export interface BabyCollection {
  id: string;
  name: string;
}

export function newCollectionId(): string {
  return `c${crypto.randomUUID().slice(0, 8)}`;
}

/** Reference-library id of one pose, in a special collection when one is given. */
export function babyLibrary(pose: BabyPose, collection?: string): string {
  return collection ? `baby-${pose}-${collection}` : `baby-${pose}`;
}

/** SQL LIKE patterns that find the libraries of every collection, the normal ones included. */
export const BABY_LIBRARY_PATTERNS = BABY_POSES.flatMap((p) => [
  babyLibrary(p),
  babyLibrary(p, "c________"),
]);

export function isBabyLibrary(id: string): boolean {
  return /^baby-(standing|seated|lying)(-c[0-9a-f]{8})?$/.test(id);
}

/** The pose of a baby library; null for any other library. */
export function babyPoseOf(library: string): BabyPose | null {
  return isBabyLibrary(library)
    ? (BABY_POSES.find((p) => library.startsWith(`baby-${p}`)) ?? null)
    : null;
}

/** The poses a batch uses, in library order. */
export function babyPoses(c: Pick<Config, "babyPoses">): BabyPose[] {
  return c.babyPoses ? BABY_POSES.filter((p) => c.babyPoses!.includes(p)) : [...BABY_POSES];
}

/** Images of one outfit take the poses in turn: standing, seated, lying, standing... */
export function babyPoseFor(poses: BabyPose[], card: number): BabyPose | null {
  return poses.length ? poses[(card - 1) % poses.length] : null;
}

/**
 * The reference photo of one baby in a pack: the pack goes through its library in order, starting
 * at the photo of the baby that was made first, so poses only repeat once all have been used.
 * `made` is that baby's number and photo.
 */
export function packReference(
  library: string[],
  made: { baby: number; ref: string },
  baby: number,
): string {
  const n = library.length;
  const from = Math.max(0, library.indexOf(made.ref));
  return library[(((from + baby - made.baby) % n) + n) % n] ?? made.ref;
}

/**
 * The reference photos a boy or a girl may use: those labelled for them and those for both (null).
 * A library without any is used in full. Without a known gender every photo may be used.
 */
export function refsForGender<T extends { gender: string | null }>(
  refs: T[],
  gender: "boy" | "girl" | null,
): T[] {
  const fit = refs.filter((r) => !gender || !r.gender || r.gender === gender);
  return fit.length ? fit : refs;
}

/** Of the genders a batch may need, those a library has no photo for, neither theirs nor for both. */
export function gendersWithoutRefs(
  refs: { gender: string | null }[],
  wanted: (BabyGender | null | undefined)[],
): ("boy" | "girl")[] {
  if (!refs.length) return [];
  return (["boy", "girl"] as const).filter(
    (g) =>
      wanted.some((w) => w === "auto" || w === g) && !refs.some((r) => !r.gender || r.gender === g),
  );
}

/* ───────────── Which photos make one outfit ───────────── */

const PRODUCT_NUMBER = /^(\d{6,})(?!\d)/;

function split(name: string): [string, string] {
  const at = name.lastIndexOf("/") + 1;
  return [name.slice(0, at), name.slice(at)];
}

/**
 * The name results are numbered under: `Baby/170374972_front.jpg` -> `Baby/170374972.jpg`, so the
 * export is always `<product number>_0_1`. A name without a product number is kept.
 */
export function babySourceName(name: string): string {
  const [dir, file] = split(name);
  const number = PRODUCT_NUMBER.exec(file)?.[1];
  return number ? `${dir}${number}${/\.[^.]+$/.exec(file)?.[0] ?? ""}` : name;
}

/** Photos with the same key are worn together. */
export function outfitKey(name: string, by: BabyGrouping | undefined): string {
  if (by === "all") return "all";
  if (by === "folder") return `folder:${split(name)[0].toLowerCase()}`;
  return productKey(babySourceName(name));
}

export type SourceRole = "lead" | "part" | "supporting";

/** Where one photo goes: its role, and its baby when the product is a pack or a set. */
export interface OutfitPlace {
  role: SourceRole;
  baby: number | null;
}

export interface OutfitPhoto {
  name: string;
  selected: boolean;
  baby?: number;
  /** The product is sold as a pack or a set. */
  pack?: boolean;
}

/**
 * Sorts the photos of an AI Baby batch. Photos of one product with the same baby number are worn
 * together: the first one leads (it carries the result), the others are its parts, unselected
 * photos are not used. The babies of a pack or a set are numbered 1, 2, 3... without gaps, also
 * when there is only one. A normal product has one baby, without a number.
 */
export function placeOutfits(photos: OutfitPhoto[], by: BabyGrouping | undefined): OutfitPlace[] {
  const out: OutfitPlace[] = photos.map(() => ({ role: "supporting", baby: null }));
  const compare = new Intl.Collator("en", { numeric: true }).compare;
  const products = new Map<string, Map<number, number[]>>();
  const packs = new Set(photos.filter((p) => p.pack).map((p) => outfitKey(p.name, by)));
  photos
    .map((p, i) => ({ ...p, i }))
    .filter((p) => p.selected)
    .sort((a, b) => compare(a.name, b.name))
    .forEach((p) => {
      const key = outfitKey(p.name, by);
      const babies = products.get(key) ?? new Map<number, number[]>();
      products.set(key, babies);
      babies.set(p.baby ?? 1, [...(babies.get(p.baby ?? 1) ?? []), p.i]);
    });
  for (const [key, babies] of products) {
    const pack = babies.size > 1 || packs.has(key);
    [...babies.keys()]
      .sort((a, b) => a - b)
      .forEach((n, rank) => {
        babies.get(n)!.forEach((i, k) => {
          out[i] = { role: k ? "part" : "lead", baby: pack ? rank + 1 : null };
        });
      });
  }
  return out;
}

/** AI images one leading photo gives: always one per baby in a pack or set. */
export function cardsForSource(c: Config, baby: number | null | undefined): number {
  return isBaby(c.mode) && baby ? 1 : cardsPerSource(c);
}

type Picked = Omit<OutfitPhoto, "selected"> & { role: "lead" | "part" | "supporting" };

export function placePicked(photos: Picked[], by: BabyGrouping | undefined): OutfitPlace[] {
  return placeOutfits(
    photos.map((p) => ({ ...p, selected: p.role === "lead" })),
    by,
  );
}

/** How many AI images the selected photos will give. */
export function expectedImages(c: Config, photos: Picked[]): number {
  if (isFootwear(c.mode))
    return (
      placePicked(photos, "product").filter((p) => p.role === "lead").length * cardsPerSource(c)
    );
  if (!isBaby(c.mode)) return photos.filter((p) => p.role === "lead").length * cardsPerSource(c);
  return placePicked(photos, c.babyOutfit)
    .filter((p) => p.role === "lead")
    .reduce((n, p) => n + cardsForSource(c, p.baby), 0);
}

/**
 * Result name of a baby in a pack or set: `<product number>_1_<baby>`. The website then shows the
 * babies after the first picture and before the flat lays. `first` is the photo leading baby 1.
 */
export function packResultName(first: string, baby: number, ext: string): string {
  return `${productId(babySourceName(first))}_1_${baby}.${ext}`;
}

/** Swing tags and earlier AI results (`170507157_08_tag`, `170507157_1_2`), known by their name. */
export function isNotFlatLay(name: string): boolean {
  const stem = split(name)[1].replace(/\.[^.]+$/, "");
  return /[\s_-]tag\b/i.test(stem) || /^\d{6,}_[01]_\d{1,3}$/.test(stem);
}

/**
 * Order in which the photos of a product are looked at: by file name without the extension, so an
 * original (`_01`) comes before its copies (`_01 copy`, `_01 copy 2`) and is the one used.
 */
export function byShot(a: string, b: string): number {
  const stem = (name: string) => name.replace(/\.[^./]+$/, "");
  return stem(a).localeCompare(stem(b), "en", { numeric: true });
}

/** Product number shown next to a photo. */
export function outfitLabel(name: string): string {
  return productId(babySourceName(name)).split("/").pop() ?? name;
}

/* ───────────── Sorting a product's photos into babies ───────────── */

export const MAX_SORT_PHOTOS = 30;

export interface PhotoSort {
  use: boolean;
  baby: number;
  /** The design a front photo shows; null for every other photo. */
  item: number | null;
  /** Shows an item that is identical to the one in this photo (its position in the list). */
  same: number | null;
}

export interface ProductSort {
  pack: boolean;
  photos: PhotoSort[];
}

const PHOTO_KINDS = ["front", "back", "closeup", "group", "packaging", "tag", "worn"] as const;

export const SORT_SCHEMA = {
  type: "object",
  properties: {
    photos: {
      type: "array",
      items: {
        type: "object",
        properties: {
          photo: { type: "integer" },
          kind: { type: "string", enum: [...PHOTO_KINDS] },
          shows: { type: "string" },
          item: { type: "integer" },
          baby: { type: "integer" },
        },
        required: ["photo", "kind", "shows", "item", "baby"],
      },
    },
    pack: { type: "boolean" },
  },
  required: ["photos", "pack"],
};

export const SORT_INSTRUCTION =
  "The attached images, numbered from 1 in order, are all the photos of ONE baby clothing product of a retailer. The product is a single garment, one outfit, or a pack or set with several garments. Decide which garments are worn together by one baby, so that every different garment is worn once. Answer with JSON only, with two keys, photos and pack. photos: one entry per image. photo: its number. kind: front (one garment, or one outfit laid out together, seen whole from the front), back (seen from behind), closeup (a detail of one garment), group (parts of several garments of a pack overlapping or side by side), packaging (in a bag, box or on a hanger as sold), tag (a price tag or label), worn (on a person). shows: the garment type and colour in a few words. item: for front photos, the number of the design, starting at 1; 0 for every other kind. Compare colour, print, placement of the print, neckline, sleeves and shape: photos that show no visible difference have the same item number, even when they are separate pieces of a pack, and any real difference gives a new number. baby: for front and closeup photos, the number of the baby that wears this garment, starting at 1; 0 for every other kind. Rules for baby. A single garment or one outfit: everything is baby 1. A pack of garments of the same type (several tops, several bottoms, several bodysuits or rompers): each different garment gets its own baby. A set with several tops and the same number of bottoms: each baby gets one top and one bottom; pair them the way the packaging photo folds or stacks them together, and when that is not clear pair the first top with the first bottom, the second top with the second bottom, in photo order. Two photos of the same garment always have the same baby. Two garments that are worn over each other, such as a jacket and a T-shirt, belong to the same baby. Number the babies in photo order. pack: true when the product is sold as several pieces that are not one outfit (a pack of the same type of garment, identical or different, or a set with several tops or several bottoms), which group and packaging photos often show; false for a single garment or one outfit, also when that garment is photographed several times.";

/**
 * Null when the answer cannot be used: the photos then stay as the person selected them. An item
 * is used once; the other photos of identical items point to it with `same`.
 */
export function parsePhotoSort(text: string, count: number): ProductSort | null {
  const d = parseJson(text);
  if (!d || !Array.isArray(d.photos)) return null;
  const read = new Map<number, { kind: string; baby: number; item: number }>();
  for (const p of d.photos as Record<string, unknown>[])
    read.set(Number(p?.photo), {
      kind: String(p?.kind),
      baby: Math.max(1, Number(p?.baby) || 1),
      // Without a usable number the photo counts as a design of its own.
      item: Number(p?.item) > 0 ? Number(p.item) : 1000 + Number(p?.photo),
    });
  const photos = Array.from(
    { length: count },
    (_, i) => read.get(i + 1) ?? { kind: "", baby: 1, item: 0 },
  );
  const fronts = photos.map((_, i) => i).filter((i) => photos[i].kind === "front");
  if (!fronts.length) return null;
  // A baby that wears nothing new is a repeat of the earlier baby in the same items.
  const kept: { baby: number; at: Map<number, number> }[] = [];
  const same = new Map<number, number>();
  for (const baby of new Set(fronts.map((i) => photos[i].baby))) {
    const mine = fronts.filter((i) => photos[i].baby === baby);
    const twin = kept.find((k) => mine.every((i) => k.at.has(photos[i].item)));
    const at = twin?.at ?? new Map<number, number>();
    for (const i of mine) {
      const first = at.get(photos[i].item);
      if (first === undefined) at.set(photos[i].item, i);
      else same.set(i, first);
    }
    if (!twin) kept.push({ baby, at });
  }
  const babyOf = (i: number) =>
    Math.max(1, kept.findIndex((k) => k.baby === photos[same.get(i) ?? i].baby) + 1);
  return {
    pack: d.pack === true || kept.length > 1,
    photos: photos.map((p, i) => ({
      // A close-up helps when there is one baby; in a pack only the fronts are used.
      use: (p.kind === "front" && !same.has(i)) || (p.kind === "closeup" && kept.length === 1),
      baby: babyOf(i),
      item: p.kind === "front" ? p.item : null,
      same: same.get(i) ?? null,
    })),
  };
}

/**
 * Puts exact copies of a file back beside the sorted photos and gives every photo of an identical
 * item its own baby number, so ticking it adds a baby. `copyOf` holds, for every photo, the
 * position of the photo it is a copy of, or its own position. `sort` covers only the photos that
 * are no copies; null when they were not sorted.
 */
export function withCopies(copyOf: number[], sort: ProductSort | null): ProductSort {
  const originals = copyOf.map((_, i) => i).filter((i) => copyOf[i] === i);
  const photos: PhotoSort[] = copyOf.map((o, i) => {
    const at = originals.indexOf(o);
    const p = sort?.photos[at] ?? { use: true, baby: 1, item: at + 1, same: null };
    const same = p.same === null ? null : originals[p.same];
    return o === i ? { ...p, same } : { ...p, use: false, same: same ?? o };
  });
  let last = Math.max(0, ...photos.filter((p) => p.same === null).map((p) => p.baby));
  const copies = new Map<number, number>();
  const numbers = new Map<string, number>();
  for (const p of photos) {
    if (p.same === null || p.item === null) continue;
    // The second top and the second bottom of a set belong to the same extra baby.
    const nth = (copies.get(p.same) ?? 0) + 1;
    copies.set(p.same, nth);
    const key = `${p.baby}:${nth}`;
    if (!numbers.has(key)) numbers.set(key, ++last);
    p.baby = numbers.get(key)!;
  }
  return { pack: !!sort?.pack || originals.length < copyOf.length, photos };
}

/* ───────────── Reading the photos ───────────── */

export interface OutfitRead {
  /** complete: dressed from top to bottom. top / bottom: only that half is in the photos. */
  covers: "complete" | "top" | "bottom";
  baby: "boy" | "girl" | "either";
  footwear: boolean;
  /** One short description per garment. */
  garments: string[];
}

export const OUTFIT_SCHEMA = {
  type: "object",
  properties: {
    garments: { type: "array", items: { type: "string" } },
    covers: { type: "string", enum: ["complete", "top", "bottom"] },
    baby: { type: "string", enum: ["boy", "girl", "either"] },
    footwear: { type: "boolean" },
  },
  required: ["garments", "covers", "baby", "footwear"],
};

export const OUTFIT_READ_INSTRUCTION =
  "The attached images are flat lay product photos of ONE baby outfit from a clothing retailer. Several photos may show the same garment (front, back, a close-up): count it once. Answer with JSON only. garments: one short phrase per garment with its type, colours, print or pattern, neckline, sleeve or leg length, closures and trims, only what is visible. covers: complete when the garments dress a baby from top to bottom (a top with a bottom, or a bodysuit, romper, sleepsuit or dress, which are worn on their own); top when only an upper garment is shown (a T-shirt, shirt, sweater or jacket, never a bodysuit); bottom when only a lower garment is shown (trousers, leggings, shorts, a skirt, or dungarees with nothing under them). baby: boy, girl or either, judged only from the design of the outfit. footwear: true only when shoes or socks are in the photos. Keys: garments, covers, baby, footwear.";

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const d = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?/i, "")
        .replace(/```$/, ""),
    ) as unknown;
    return d && typeof d === "object" ? (d as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Null when the answer cannot be used; the prompt then leaves the judgement to the engine. */
export function parseOutfitRead(text: string): OutfitRead | null {
  const d = parseJson(text);
  if (!d || !["complete", "top", "bottom"].includes(String(d.covers))) return null;
  return {
    covers: d.covers as OutfitRead["covers"],
    baby: d.baby === "boy" || d.baby === "girl" ? d.baby : "either",
    footwear: d.footwear === true,
    garments: (Array.isArray(d.garments) ? d.garments : [])
      .map((g) => String(g).trim())
      .filter(Boolean)
      .slice(0, 12),
  };
}

const REFERENCE_KEYS = ["pose", "place", "light", "camera", "hair", "expression"] as const;

export const BABY_REFERENCE_SCHEMA = {
  type: "object",
  properties: Object.fromEntries(REFERENCE_KEYS.map((k) => [k, { type: "string" }])),
  required: [...REFERENCE_KEYS],
};

export const BABY_REFERENCE_INSTRUCTION =
  "This is a reference photo for children's clothing catalogue photography. Describe it so another photographer can take a similar photo with a different baby. Answer with JSON only, each value one short concrete phrase. pose: how the baby stands, sits or lies, where the arms, hands, legs and feet are, and which way the head and eyes point. place: the setting, floor or surface, walls, furniture and props. light: its source, direction and softness, and the colour mood. camera: height, distance, angle and how much of the frame the baby fills. hair: colour, length and style. expression: the facial expression. Never describe the clothing and never name anyone. Keys: pose, place, light, camera, hair, expression.";

export function parseBabyReference(text: string): string {
  const d = parseJson(text);
  if (!d) return "";
  const v = (k: string) =>
    String(d[k] ?? "")
      .trim()
      .replace(/\.+$/, "");
  if (!v("pose") && !v("place")) return "";
  // One sentence each, so the child wording filter can drop one without losing the others.
  return REFERENCE_KEYS.filter(v)
    .map((k) => `${k[0].toUpperCase()}${k.slice(1)}: ${v(k)}.`)
    .join(" ");
}

/* ───────────── The prompt ───────────── */

/** The team's boy or girl choice: the product's own, else the batch's. Null leaves it to the clothes. */
export function chosenGender(
  c: Pick<Config, "babyGender">,
  product: BabyGender | null | undefined,
): "boy" | "girl" | null {
  const g = product ?? c.babyGender ?? "auto";
  return g === "auto" ? null : g;
}

/** What the clothes say, when they say it. */
export function readGender(outfit: OutfitRead | null | undefined): "boy" | "girl" | null {
  return outfit && outfit.baby !== "either" ? outfit.baby : null;
}

/** Garment words the child wording filter would take for body words. */
function garmentText(g: string): string {
  return g
    .replace(/\bchest\b/gi, "front")
    .replace(/\bneck\b/gi, "neckline")
    .replace(/\bshoulders?\b/gi, "top seam")
    .replace(/[.!?]+\s*/g, "; ")
    .replace(/;\s*$/, "");
}

const BASIC =
  "It is one plain colour that suits the outfit, with no print, no logo, no pattern and no trims. It is only there to finish the look and never covers the product or competes with it.";

const COMPLETE_RULE: Record<OutfitRead["covers"], string> = {
  complete:
    "COMPLETE OUTFIT: the photos show the whole outfit. Add no other garment and no accessory.",
  top: `MISSING BOTTOM: the photos show only the top. Complete the outfit with a very basic matching bottom. ${BASIC} Add nothing else.`,
  bottom: `MISSING TOP: the photos show only the bottom. Complete the outfit with a very basic matching top. ${BASIC} Add nothing else.`,
};

const POSE_RULE: Record<BabyPose, string> = {
  standing: "The baby is STANDING on both feet",
  seated: "The baby is SEATED, sitting upright",
  lying: "The baby is LYING down",
};

export interface BabyPromptInput {
  /** How many flat lay photos are attached, first in the list. */
  photos: number;
  pose: BabyPose;
  outfit?: OutfitRead | null;
  /** Chosen by the team: wins over the clothes and the reference photo. */
  gender?: "boy" | "girl" | null;
  /** What was read from the reference photo. */
  notes?: string;
  extra?: string;
  edit?: string;
  /**
   * Pack or set, for every baby after the first: the reference photo gives only the pose. The
   * baby and the room come from another baby's result, attached before the reference photo
   * (series), or from the existing result that is being revised (result).
   */
  room?: "series" | "result";
  /** The latest result is attached last. */
  revision?: boolean;
}

/**
 * Fixed prompt of the AI Baby approach. Its own sentences avoid every word the child wording
 * filter removes (see the test), and the free text goes through that filter piece by piece.
 */
export function buildBabyPrompt(p: BabyPromptInput): string {
  const flat = p.photos > 1 ? `Images 1 to ${p.photos}` : "Image 1";
  const inFlat = flat.replace("Image", "image");
  const series = p.room === "series";
  /** The finished image of the pack, when one is attached; the reference photo follows it. */
  const done = p.photos + 1;
  const ref = series ? done + 1 : done;
  const gender = p.gender ?? readGender(p.outfit);
  const baby = gender ? `baby ${gender}` : "baby";
  // With a choice made, the reference's hair is left out: it may belong to the other one.
  const leaveOut = p.room ? "Place|Light|Camera|Hair" : p.gender ? "Hair" : null;
  const notes = sanitizeChildPrompt(
    leaveOut
      ? (p.notes ?? "").replace(new RegExp(`\\b(?:${leaveOut}): [^.]*\\.\\s*`, "g"), "")
      : (p.notes ?? ""),
  );
  const extra = sanitizeChildPrompt(p.extra ?? "");
  const edit = sanitizeChildPrompt(p.edit ?? "");
  const garments = sanitizeChildPrompt(
    (p.outfit?.garments ?? []).map((g) => `${garmentText(g)}.`).join("\n"),
  );
  const poseRead = /\bPose: ([^.]+\.)/.exec(notes)?.[1];
  const parts = [
    `Photorealistic catalogue photograph for a children's clothing retailer: one ${baby}, 12 to 18 months old, fully dressed in the exact outfit from ${inFlat}.`,
    series &&
      `NEW POSE: this is the next photograph of a series, and the baby has moved. Image ${ref} is the pose photo: build the new photograph on it, with the baby in exactly the position shown there. Image ${done} is the photograph taken before: it shows who the baby is and which room it is, and its pose is over.${poseRead ? ` The new pose: ${poseRead}` : ""}`,
    p.gender &&
      `BOY OR GIRL: the baby is clearly a baby ${p.gender.toUpperCase()}, with ${p.gender === "boy" ? "a simple, short baby boy's haircut" : "soft, natural baby girl's hair"}. This is decided: it wins over the reference photo and over any guess from the clothes.`,
    `PRODUCT: ${flat} ${p.photos > 1 ? "are flat lay photos of one outfit. Some of them may show the same garment from the back or close up; the baby wears each garment once, and all of them together" : "is a flat lay photo of the outfit"}. Reproduce every garment exactly: the same design, colours, print, pattern scale and position, neckline, sleeves, length, fit, hems, seams, buttons, pockets, stitching, labels, garment text and fabric texture. Never redesign, restyle, recolour, simplify, add or remove a detail. The fabric falls in natural folds as worn clothing, not flat like the product photo. Hangers, tags, pins and the background of the flat lay are not part of the product.`,
    garments && `GARMENTS IN THE PHOTOS: ${garments}`,
    p.outfit
      ? series && p.outfit.covers !== "complete"
        ? `MISSING ${p.outfit.covers === "top" ? "BOTTOM" : "TOP"}: the photos show only the ${p.outfit.covers}. Complete the outfit with the very same basic ${p.outfit.covers === "top" ? "bottom" : "top"} the baby wears in image ${done}: the same garment in exactly the same colour, never another one. Add nothing else.`
        : COMPLETE_RULE[p.outfit.covers]
      : `COMPLETING THE OUTFIT: when the photos show only a top, add a very basic matching bottom; when they show only a bottom, add a very basic matching top. ${BASIC} A bodysuit, romper, sleepsuit or dress is complete on its own. When the outfit is already complete, add nothing.`,
    p.outfit?.footwear
      ? "FEET: the baby wears the shoes or socks from the product photos, unchanged."
      : p.outfit
        ? "FEET: no shoes and no socks. The baby is barefoot, unless the garment itself covers the feet."
        : "FEET: the baby is barefoot, unless shoes or socks are in the product photos or the garment itself covers the feet.",
    p.room
      ? `REFERENCE: image ${ref} sets only the POSE. Follow it closely for how the baby stands, sits or lies, the arms and legs, the way the baby is turned and looks, and the expression. Take nothing else from image ${ref}: not its place, background, props, light or colours, not the hair or the look of its baby, and no clothing, footwear, headwear, jewellery or accessory.${p.gender ? ` Image ${ref} never decides whether the baby is a boy or a girl.` : ""}`
      : `REFERENCE: image ${ref} sets the photograph. Follow it closely for the pose, the place and background, the props, the light, the colour mood, the camera height and distance, and the ${p.gender ? "expression" : "general look, hair and expression"} of the baby. The baby is a new, AI-generated baby and never the same person as in image ${ref}. Take no clothing, footwear, headwear, jewellery or accessory from image ${ref}.${p.gender ? ` Image ${ref} never decides whether the baby is a boy or a girl.` : ""}`,
    notes && `REFERENCE READ (facts taken from image ${ref}): ${notes}`,
    series &&
      `SAME SERIES: from image ${done} take the baby (the same face, hair and age) and the room (the same place, background, furniture, light and colour mood). Take the pose, the position of the arms and legs, and the direction of the head from image ${ref}, never from image ${done}. Toys and small props may move or be left out so that they fit the new pose. ${p.outfit ? "" : `When a basic top or bottom completes the outfit, it is exactly the same basic piece as in image ${done}. `}Take no product from image ${done}: the product comes from ${inFlat} only.`,
    p.room === "result" &&
      "SAME SERIES: the baby, the place, the background, the props and the light stay exactly as in the existing result.",
    `POSE: ${POSE_RULE[p.pose]}, in the same pose as in image ${ref}, natural, comfortable and safe for this age. The outfit stays clearly visible and nothing hides it.${series ? ` Next to image ${done}, the difference in pose is obvious at first sight.` : ""}`,
    "COMPOSITION: exactly one baby, centred in the frame with equal space left and right, completely inside the frame. The setting fills the whole frame to every edge, with no borders.",
    extra && `EXTRA REQUEST: ${extra}`,
    edit &&
      `REVISION of the existing result: ${edit} Change only what is requested; keep all other details.`,
    p.revision && "The LAST image is the existing result to revise.",
    `AVOID: ${series ? `repeating the pose of image ${done}, ` : ""}a changed product, wrong colours, wrong print scale, missing or invented garment details, clothing from image ${ref}, a second baby, an adult, ${p.gender ? `a baby ${p.gender === "boy" ? "girl" : "boy"}, ` : ""}earrings, jewellery, hair clips or bows that are not in the product photos, extra fingers, arms or legs, a doll-like or artificial look, a pasted-on look, added text, watermark, white border.`,
  ];
  return parts.filter(Boolean).join("\n\n");
}
