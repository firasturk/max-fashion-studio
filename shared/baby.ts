/**
 * AI Baby: flat lay photos of a product become a photo of an AI-generated baby wearing it.
 * The photos of one outfit go to the engine together with one photo from the reference libraries
 * (standing, seated, lying), which sets the pose, the place, the light and the look of the baby.
 */
import {
  BABY_POSES,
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

/**
 * Upload roles of an AI Baby batch. The first selected photo of each outfit leads it (it carries
 * the results and their name), the other selected ones are parts of the same outfit, the rest are
 * not used. `led` holds the outfits that already have a leading photo in the batch.
 */
export function outfitRoles(
  photos: { name: string; selected: boolean }[],
  by: BabyGrouping | undefined,
  led: Iterable<string> = [],
): SourceRole[] {
  const seen = new Set(led);
  const roles: SourceRole[] = photos.map(() => "supporting");
  const compare = new Intl.Collator("en", { numeric: true }).compare;
  photos
    .map((p, i) => ({ ...p, i }))
    .filter((p) => p.selected)
    .sort((a, b) => compare(a.name, b.name))
    .forEach((p) => {
      const key = outfitKey(p.name, by);
      roles[p.i] = seen.has(key) ? "part" : "lead";
      seen.add(key);
    });
  return roles;
}

/** How many AI images the selected photos will give. */
export function expectedImages(
  c: Config,
  photos: { name: string; role: "lead" | "supporting" }[],
): number {
  const leads = isBaby(c.mode)
    ? outfitRoles(
        photos.map((p) => ({ name: p.name, selected: p.role === "lead" })),
        c.babyOutfit,
      )
    : photos.map((p) => p.role);
  return leads.filter((r) => r === "lead").length * cardsPerSource(c);
}

/** Product number shown next to a photo. */
export function outfitLabel(name: string): string {
  return productId(babySourceName(name)).split("/").pop() ?? name;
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
  "The attached images are flat lay product photos of ONE baby outfit from a clothing retailer. Several photos may show the same garment (front, back, a close-up): count it once. Answer with JSON only. garments: one short phrase per garment with its type, colours, print or pattern, neckline, sleeve or leg length, closures and trims, only what is visible. covers: complete when the garments dress a baby from top to bottom (a top with a bottom, or a romper, sleepsuit or dress); top when only an upper garment is shown (a T-shirt, shirt, sweater, jacket or a short bodysuit without legs); bottom when only a lower garment is shown (trousers, leggings, shorts, a skirt, or dungarees with nothing under them). baby: boy, girl or either, judged only from the design of the outfit. footwear: true only when shoes or socks are in the photos. Keys: garments, covers, baby, footwear.";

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
  /** What was read from the reference photo. */
  notes?: string;
  extra?: string;
  edit?: string;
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
  const baby = p.outfit && p.outfit.baby !== "either" ? `baby ${p.outfit.baby}` : "baby";
  const notes = sanitizeChildPrompt(p.notes ?? "");
  const extra = sanitizeChildPrompt(p.extra ?? "");
  const edit = sanitizeChildPrompt(p.edit ?? "");
  const garments = sanitizeChildPrompt(
    (p.outfit?.garments ?? []).map((g) => `${garmentText(g)}.`).join("\n"),
  );
  const parts = [
    `Photorealistic catalogue photograph for a children's clothing retailer: one ${baby}, 12 to 18 months old, fully dressed in the exact outfit from ${inFlat}.`,
    `PRODUCT: ${flat} ${p.photos > 1 ? "are flat lay photos of one outfit. Some of them may show the same garment from the back or close up; the baby wears each garment once, and all of them together" : "is a flat lay photo of the outfit"}. Reproduce every garment exactly: the same design, colours, print, pattern scale and position, neckline, sleeves, length, fit, hems, seams, buttons, pockets, stitching, labels, garment text and fabric texture. Never redesign, restyle, recolour, simplify, add or remove a detail. The fabric falls in natural folds as worn clothing, not flat like the product photo. Hangers, tags, pins and the background of the flat lay are not part of the product.`,
    garments && `GARMENTS IN THE PHOTOS: ${garments}`,
    p.outfit
      ? COMPLETE_RULE[p.outfit.covers]
      : `COMPLETING THE OUTFIT: when the photos show only a top, add a very basic matching bottom; when they show only a bottom, add a very basic matching top. ${BASIC} When the outfit is already complete, add nothing.`,
    p.outfit?.footwear
      ? "FEET: the baby wears the shoes or socks from the product photos, unchanged."
      : p.outfit
        ? "FEET: no shoes and no socks. The baby is barefoot, unless the garment itself covers the feet."
        : "FEET: the baby is barefoot, unless shoes or socks are in the product photos or the garment itself covers the feet.",
    `REFERENCE: image ${ref} sets the photograph. Follow it closely for the pose, the place and background, the props, the light, the colour mood, the camera height and distance, and the general look, hair and expression of the baby. The baby is a new, AI-generated baby and never the same person as in image ${ref}. Take no clothing, footwear, headwear or accessory from image ${ref}.`,
    notes && `REFERENCE READ (facts taken from image ${ref}): ${notes}`,
    `POSE: ${POSE_RULE[p.pose]}, in the same pose as in image ${ref}, natural, comfortable and safe for this age. The outfit stays clearly visible and nothing hides it.`,
    "COMPOSITION: exactly one baby, centred in the frame with equal space left and right, completely inside the frame. The setting fills the whole frame to every edge, with no borders.",
    extra && `EXTRA REQUEST: ${extra}`,
    edit &&
      `REVISION of the existing result: ${edit} Change only what is requested; keep all other details.`,
    p.revision && "The LAST image is the existing result to revise.",
    `AVOID: a changed product, wrong colours, wrong print scale, missing or invented garment details, clothing from image ${ref}, a second baby, an adult, extra fingers, arms or legs, a doll-like or artificial look, a pasted-on look, added text, watermark, white border.`,
  ];
  return parts.filter(Boolean).join("\n\n");
}
