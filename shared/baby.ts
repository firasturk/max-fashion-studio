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

/** The poses a batch uses, in library order. */
export function babyPoses(c: Pick<Config, "babyPoses">): BabyPose[] {
  return c.babyPoses ? BABY_POSES.filter((p) => c.babyPoses!.includes(p)) : [...BABY_POSES];
}

/** Images of one outfit take the poses in turn: standing, seated, lying, standing... */
export function babyPoseFor(poses: BabyPose[], card: number): BabyPose | null {
  return poses.length ? poses[(card - 1) % poses.length] : null;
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

/** Where one photo goes: its role, and its baby when the product has more than one. */
export interface OutfitPlace {
  role: SourceRole;
  baby: number | null;
}

/**
 * Sorts the photos of an AI Baby batch. Photos of one product with the same baby number are worn
 * together: the first one leads (it carries the result), the others are its parts, unselected
 * photos are not used. A product with two or more babies is a pack or a set; its babies are
 * numbered 1, 2, 3... without gaps. A product with one baby has no number.
 */
export function placeOutfits(
  photos: { name: string; selected: boolean; baby?: number }[],
  by: BabyGrouping | undefined,
): OutfitPlace[] {
  const out: OutfitPlace[] = photos.map(() => ({ role: "supporting", baby: null }));
  const compare = new Intl.Collator("en", { numeric: true }).compare;
  const products = new Map<string, Map<number, number[]>>();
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
  for (const babies of products.values())
    [...babies.keys()]
      .sort((a, b) => a - b)
      .forEach((n, rank) =>
        babies.get(n)!.forEach((i, at) => {
          out[i] = { role: at ? "part" : "lead", baby: babies.size > 1 ? rank + 1 : null };
        }),
      );
  return out;
}

/** AI images one leading photo gives: always one per baby in a pack or set. */
export function cardsForSource(c: Config, baby: number | null | undefined): number {
  return isBaby(c.mode) && baby ? 1 : cardsPerSource(c);
}

type Picked = { name: string; role: "lead" | "supporting"; baby?: number };

export function placePicked(photos: Picked[], by: BabyGrouping | undefined): OutfitPlace[] {
  return placeOutfits(
    photos.map((p) => ({ name: p.name, selected: p.role === "lead", baby: p.baby })),
    by,
  );
}

/** How many AI images the selected photos will give. */
export function expectedImages(c: Config, photos: Picked[]): number {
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

/** Product number shown next to a photo. */
export function outfitLabel(name: string): string {
  return productId(babySourceName(name)).split("/").pop() ?? name;
}

/* ───────────── Sorting a product's photos into babies ───────────── */

export const MAX_SORT_PHOTOS = 30;

export interface PhotoSort {
  use: boolean;
  baby: number;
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
          baby: { type: "integer" },
        },
        required: ["photo", "kind", "shows", "baby"],
      },
    },
  },
  required: ["photos"],
};

export const SORT_INSTRUCTION =
  "The attached images, numbered from 1 in order, are all the photos of ONE baby clothing product of a retailer. The product is a single garment, one outfit, or a pack or set with several garments. Decide which garments are worn together by one baby, so that every different garment is worn once. Answer with JSON only: photos, one entry per image. photo: its number. kind: front (one garment, or one outfit laid out together, seen whole from the front), back (seen from behind), closeup (a detail of one garment), group (parts of several garments of a pack overlapping or side by side), packaging (in a bag, box or on a hanger as sold), tag (a price tag or label), worn (on a person). shows: the garment type and colour in a few words. baby: for front and closeup photos, the number of the baby that wears this garment, starting at 1; 0 for every other kind. Rules for baby. A single garment or one outfit: everything is baby 1. A pack of garments of the same type (several tops, several bottoms, several bodysuits or rompers): each different garment gets its own baby. A set with several tops and the same number of bottoms: each baby gets one top and one bottom; pair them the way the packaging photo folds or stacks them together, and when that is not clear pair the first top with the first bottom, the second top with the second bottom, in photo order. Two photos of the same garment always have the same baby. Two garments that are worn over each other, such as a jacket and a T-shirt, belong to the same baby. Number the babies in photo order.";

/** Null when the answer cannot be used: the photos then stay as the person selected them. */
export function parsePhotoSort(text: string, count: number): PhotoSort[] | null {
  const d = parseJson(text);
  if (!d || !Array.isArray(d.photos)) return null;
  const read = new Map<number, { kind: string; baby: number }>();
  for (const p of d.photos as { photo?: unknown; kind?: unknown; baby?: unknown }[])
    read.set(Number(p?.photo), { kind: String(p?.kind), baby: Math.max(1, Number(p?.baby) || 1) });
  const photos = Array.from({ length: count }, (_, i) => read.get(i + 1) ?? { kind: "", baby: 1 });
  const fronts = photos.filter((p) => p.kind === "front");
  if (!fronts.length) return null;
  const babies = [...new Set(fronts.map((p) => p.baby))];
  return photos.map((p) => ({
    // A close-up helps when there is one baby; in a pack only the fronts are used.
    use: p.kind === "front" || (p.kind === "closeup" && babies.length === 1),
    baby: Math.max(1, babies.indexOf(p.baby) + 1),
  }));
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
  /** Pack or set: the result of another baby of the same product follows the reference photo. */
  sibling?: boolean;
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
  const ref = p.photos + 1;
  const read = p.outfit && p.outfit.baby !== "either" ? p.outfit.baby : null;
  const gender = p.gender ?? read;
  const baby = gender ? `baby ${gender}` : "baby";
  // With a choice made, the reference's hair is left out: it may belong to the other one.
  const notes = sanitizeChildPrompt(
    p.gender ? (p.notes ?? "").replace(/\bHair: [^.]*\.\s*/, "") : (p.notes ?? ""),
  );
  const extra = sanitizeChildPrompt(p.extra ?? "");
  const edit = sanitizeChildPrompt(p.edit ?? "");
  const garments = sanitizeChildPrompt(
    (p.outfit?.garments ?? []).map((g) => `${garmentText(g)}.`).join("\n"),
  );
  const parts = [
    `Photorealistic catalogue photograph for a children's clothing retailer: one ${baby}, 12 to 18 months old, fully dressed in the exact outfit from ${inFlat}.`,
    p.gender &&
      `BOY OR GIRL: the baby is clearly a baby ${p.gender.toUpperCase()}, with ${p.gender === "boy" ? "a simple, short baby boy's haircut" : "soft, natural baby girl's hair"}. This is decided: it wins over the reference photo and over any guess from the clothes.`,
    `PRODUCT: ${flat} ${p.photos > 1 ? "are flat lay photos of one outfit. Some of them may show the same garment from the back or close up; the baby wears each garment once, and all of them together" : "is a flat lay photo of the outfit"}. Reproduce every garment exactly: the same design, colours, print, pattern scale and position, neckline, sleeves, length, fit, hems, seams, buttons, pockets, stitching, labels, garment text and fabric texture. Never redesign, restyle, recolour, simplify, add or remove a detail. The fabric falls in natural folds as worn clothing, not flat like the product photo. Hangers, tags, pins and the background of the flat lay are not part of the product.`,
    garments && `GARMENTS IN THE PHOTOS: ${garments}`,
    p.outfit
      ? COMPLETE_RULE[p.outfit.covers]
      : `COMPLETING THE OUTFIT: when the photos show only a top, add a very basic matching bottom; when they show only a bottom, add a very basic matching top. ${BASIC} A bodysuit, romper, sleepsuit or dress is complete on its own. When the outfit is already complete, add nothing.`,
    p.outfit?.footwear
      ? "FEET: the baby wears the shoes or socks from the product photos, unchanged."
      : p.outfit
        ? "FEET: no shoes and no socks. The baby is barefoot, unless the garment itself covers the feet."
        : "FEET: the baby is barefoot, unless shoes or socks are in the product photos or the garment itself covers the feet.",
    `REFERENCE: image ${ref} sets the photograph. Follow it closely for the pose, the place and background, the props, the light, the colour mood, the camera height and distance, and the ${p.gender ? "expression" : "general look, hair and expression"} of the baby. The baby is a new, AI-generated baby and never the same person as in image ${ref}. Take no clothing, footwear, headwear, jewellery or accessory from image ${ref}.${p.gender ? ` Image ${ref} never decides whether the baby is a boy or a girl.` : ""}`,
    notes && `REFERENCE READ (facts taken from image ${ref}): ${notes}`,
    p.sibling &&
      `SAME SERIES: image ${ref + 1} is a finished photograph from this shoot, with the baby wearing another item of the same pack. Take the same photograph again with the clothes changed: the same baby with the same face and hair, the same place, props, light, camera and pose. Here image ${ref + 1} decides who the baby is. ${p.outfit?.covers === "complete" ? "" : `When a basic top or bottom completes the outfit, it is exactly the same basic piece as in image ${ref + 1}. `}Take no product from image ${ref + 1}: the product comes from ${inFlat} only.`,
    `POSE: ${POSE_RULE[p.pose]}, in the same pose as in image ${ref}, natural, comfortable and safe for this age. The outfit stays clearly visible and nothing hides it.`,
    "COMPOSITION: exactly one baby, centred in the frame with equal space left and right, completely inside the frame. The setting fills the whole frame to every edge, with no borders.",
    extra && `EXTRA REQUEST: ${extra}`,
    edit &&
      `REVISION of the existing result: ${edit} Change only what is requested; keep all other details.`,
    p.revision && "The LAST image is the existing result to revise.",
    `AVOID: a changed product, wrong colours, wrong print scale, missing or invented garment details, clothing from image ${ref}, a second baby, an adult, ${p.gender ? `a baby ${p.gender === "boy" ? "girl" : "boy"}, ` : ""}earrings, jewellery, hair clips or bows that are not in the product photos, extra fingers, arms or legs, a doll-like or artificial look, a pasted-on look, added text, watermark, white border.`,
  ];
  return parts.filter(Boolean).join("\n\n");
}
