/**
 * Footwear: flat lay photos of a shoe become two images. Card 1 is the same shoe as a flat lay in a
 * lifestyle setting, card 2 is a model from the waist down wearing it with a matched outfit.
 * Outfits, model scenes (background and pose in one photo) and flat lay backgrounds are all kept per
 * category.
 */
import { type Config, isFootwear } from "./config";
import { babySourceName, byShot, outfitKey, type BabyCollection, type SourceRole } from "./baby";
import { outputName } from "./naming";
import { sanitizeChildPrompt } from "./safety";

export const FLATLAY_CARD = 1;
export const MODEL_CARD = 2;

/** At most this many detail photos of a shoe go to the engine beside the main one. */
export const MAX_EXTRA_ANGLES = 4;

export type FootCategory = BabyCollection;

/* ───────────── Libraries ───────────── */

/** The first version kept one set of backgrounds for all categories; its photos wait here to be moved. */
export const FOOT_OLD_BACKGROUNDS = "foot-bg";
export const footBackgrounds = (category: string) => `foot-bg-${category}`;
export const footOutfits = (category: string) => `foot-outfit-${category}`;
export const footScenes = (category: string) => `foot-scene-${category}`;

export type FootReferenceKind = "footbg" | "footoutfit" | "footscene";

/** SQL LIKE patterns that find every footwear library. */
export const FOOT_LIBRARY_PATTERNS = [
  FOOT_OLD_BACKGROUNDS,
  footBackgrounds("c________"),
  footOutfits("c________"),
  footScenes("c________"),
];

export function footReferenceKind(library: string): FootReferenceKind | null {
  if (library === FOOT_OLD_BACKGROUNDS) return "footbg";
  const kind = /^foot-(bg|outfit|scene)-c[0-9a-f]{8}$/.exec(library)?.[1];
  return kind ? (`foot${kind}` as FootReferenceKind) : null;
}

/** What is read from a photo of each library: one short phrase per key. */
const READS: Record<FootReferenceKind, { about: string; keys: Record<string, string> }> = {
  footbg: {
    about:
      "This is a background reference for footwear flat lay photography. Describe the place so another photographer can photograph a different product there.",
    keys: {
      setting: "the place",
      surface: "the surface a product rests on, with its material, texture and colour",
      architecture: "steps, walls, edges, plants or props that frame the scene",
      light: "source, direction, softness, shadows and colour mood",
      camera: "height, angle and distance",
      arrangement:
        "when a product is in the photo, how it is placed and which way it points, without describing the product; otherwise the free spot where a pair of shoes would naturally rest",
    },
  },
  footoutfit: {
    about:
      "This photo shows an outfit, worn by a person or laid flat. Describe only the clothes, never the person, the shoes or the background.",
    keys: {
      garments: "every garment with its type, cut, length, fabric, colours and details",
      wearer: "who the clothes are made for: baby, girl, boy, teen girl, teen boy, woman or man",
      style: "the look and occasion, such as sport, casual, formal, beach or winter",
      hem: "where the hem ends, and whether it would hide shoes",
    },
  },
  footscene: {
    about:
      "This is a reference for a photo of a model in a place. Describe the pose and the place, never the clothes, the shoes or who the person is.",
    keys: {
      pose: "how the person stands, sits or walks, where the weight is, and exactly how the legs and feet are placed and turned",
      place: "the setting, the floor or ground, and what is behind",
      light: "source, direction, softness, shadows and colour mood",
      camera: "height, angle and distance",
      season: "the season and occasion the place suits",
    },
  },
};

export function footReadInstruction(kind: FootReferenceKind): string {
  const { about, keys } = READS[kind];
  const list = Object.entries(keys).map(([k, v]) => `${k}: ${v}.`);
  return `${about} Answer with JSON only, each value one short concrete phrase. ${list.join(" ")} Keys: ${Object.keys(keys).join(", ")}.`;
}

export function footReadSchema(kind: FootReferenceKind) {
  const keys = Object.keys(READS[kind].keys);
  return {
    type: "object",
    properties: Object.fromEntries(keys.map((k) => [k, { type: "string" }])),
    required: keys,
  };
}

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

/** One sentence: no full stop inside, so a filter can drop it without breaking the next one. */
const sentence = (v: unknown) =>
  (Array.isArray(v) ? v.join(", ") : String(v ?? ""))
    .trim()
    .replace(/[.!?]+\s+/g, "; ")
    .replace(/[.!?;\s]+$/, "");

/** "Garments: ... . Style: ... ." or "" when the answer cannot be used. */
export function parseFootRead(kind: FootReferenceKind, text: string): string {
  const d = parseJson(text);
  if (!d) return "";
  return Object.keys(READS[kind].keys)
    .filter((k) => sentence(d[k]))
    .map((k) => `${k[0].toUpperCase()}${k.slice(1)}: ${sentence(d[k])}.`)
    .join(" ");
}

/* ───────────── The main photo and the details of a pair ───────────── */

interface ShoePhoto {
  name: string;
  role: SourceRole;
}

/**
 * The roles every pair may have: one main photo and at most MAX_EXTRA_ANGLES details, of the
 * photos in use. The first main photo stays; without one, the first detail takes its place.
 */
export function arrangeShoes(photos: ShoePhoto[]): SourceRole[] {
  const out: SourceRole[] = photos.map(() => "supporting");
  const pairs = new Map<string, number[]>();
  photos.forEach((p, i) => {
    if (p.role === "supporting") return;
    const key = outfitKey(p.name, "product");
    pairs.set(key, [...(pairs.get(key) ?? []), i]);
  });
  for (const pair of pairs.values()) {
    pair.sort((a, b) => byShot(photos[a].name, photos[b].name));
    const main = pair.find((i) => photos[i].role === "lead") ?? pair[0];
    out[main] = "lead";
    for (const i of pair.filter((i) => i !== main).slice(0, MAX_EXTRA_ANGLES)) out[i] = "part";
  }
  return out;
}

/**
 * The roles after one photo is changed by hand. A new main photo turns the old one into a detail
 * when there is room. Null when the pair already has all the details it can have.
 */
export function changeShoeRole(
  photos: ShoePhoto[],
  at: number,
  role: SourceRole,
): SourceRole[] | null {
  const key = outfitKey(photos[at].name, "product");
  const others = photos.map((p, i) => i !== at && outfitKey(p.name, "product") === key);
  const details = photos.filter((p, i) => others[i] && p.role === "part").length;
  const full = details >= MAX_EXTRA_ANGLES;
  const hasMain = photos.some((p, i) => others[i] && p.role === "lead");
  // Without another main photo the first detail moves up, which leaves room for this one.
  if (role === "part" && full && hasMain) return null;
  return arrangeShoes(
    photos.map((p, i) => ({
      name: p.name,
      role:
        i === at
          ? role
          : role === "lead" && others[i] && p.role === "lead"
            ? full
              ? "supporting"
              : "part"
            : p.role,
    })),
  );
}

export interface ShoeSort {
  /** Position of the main photo. */
  main: number;
  /** Positions of the photos that show more of the shoes, most useful first. */
  details: number[];
}

export const SHOE_SORT_SCHEMA = {
  type: "object",
  properties: {
    first: { type: "string", enum: ["pair", "shoe", "other"] },
    best: { type: "integer" },
    details: { type: "array", items: { type: "integer" } },
  },
  required: ["first", "best", "details"],
};

export const SHOE_SORT_INSTRUCTION = `The attached images, numbered from 1 in order, are the photos of ONE pair of shoes of a footwear retailer. Answer with JSON only, with three keys. first: what image 1 shows: "pair" when both shoes of the pair are seen together and complete, "shoe" when it shows one shoe or only a part of the shoes, "other" when it is a price tag, a label, a box, packaging or an unrelated picture. best: the number of the photo that shows both shoes together, complete and most clearly, preferably from the front or a three-quarter angle; 0 when no photo shows the complete pair. details: the numbers of the photos, other than the main photo, that show something about the shoes the main photo does not show as clearly, most useful first, at most ${MAX_EXTRA_ANGLES}: the sole, the side, the heel, the toe, the laces, straps or closure, the inside, the material, the stitching or a logo. The main photo is image 1 when first is "pair", otherwise the photo in best. Choose details that differ from each other, so that together they show every side. Leave out of details: price tags, labels, boxes, packaging, near-identical repeats, other shoes or another colour, and photos too blurred to help. An empty list is a good answer when nothing adds to the main photo.`;

/** Null when the answer cannot be used: the photos then keep their order. */
export function parseShoeSort(text: string, total: number): ShoeSort | null {
  const d = parseJson(text);
  if (!d || !Array.isArray(d.details)) return null;
  const ok = (i: number) => Number.isInteger(i) && i >= 0 && i < total;
  const first = String(d.first);
  const details = [...new Set(d.details.map((n) => Number(n) - 1))].filter(
    (i) => ok(i) && !(i === 0 && first === "other"),
  );
  const best = Number(d.best) - 1;
  const main =
    first === "pair"
      ? 0
      : ok(best) && !(best === 0 && first === "other")
        ? best
        : first === "other"
          ? (details[0] ?? 0)
          : 0;
  return { main, details: details.filter((i) => i !== main).slice(0, MAX_EXTRA_ANGLES) };
}

export function shoeRoles(sort: ShoeSort, total: number): SourceRole[] {
  return Array.from({ length: total }, (_, i) =>
    i === sort.main ? "lead" : sort.details.includes(i) ? "part" : "supporting",
  );
}

/* ───────────── Matching ───────────── */

/** What goes with one shoe, stored with its first photo. A null reference was deleted since. */
export interface FootPicks {
  category: string;
  /** The category was chosen for this shoe; otherwise it follows the batch. */
  own?: boolean;
  outfit: string | null;
  scene: string | null;
  bg: string | null;
  /** What the shoe is, and why the outfit suits it. */
  shoe: string;
  reason: string;
}

export function parsePicks(json: string | null | undefined): FootPicks | null {
  return json ? (JSON.parse(json) as FootPicks) : null;
}

/** The shoe still has to be matched: never done, a picked photo is gone, or the category changed. */
export function needsMatch(
  picks: FootPicks | null | undefined,
  config: Pick<Config, "footCategory">,
): boolean {
  if (!picks || !picks.outfit || !picks.scene || !picks.bg) return true;
  return !picks.own && picks.category !== config.footCategory;
}

/** The images a new choice changes. */
export function changedCards(before: FootPicks | null, after: FootPicks): number[] {
  const cards: number[] = [];
  if (before?.bg !== after.bg) cards.push(FLATLAY_CARD);
  if (before?.outfit !== after.outfit || before?.scene !== after.scene) cards.push(MODEL_CARD);
  return cards;
}

export interface MatchLists {
  outfits: string[];
  scenes: string[];
  backgrounds: string[];
}

const numbers = { type: "array", items: { type: "integer" } };

export const MATCH_SCHEMA = {
  type: "object",
  properties: {
    shoe: { type: "string" },
    outfits: numbers,
    scenes: numbers,
    backgrounds: numbers,
    reason: { type: "string" },
  },
  required: ["shoe", "outfits", "scenes", "backgrounds", "reason"],
};

/** The lists hold what was read from every reference photo, in library order. */
export function matchInstruction(lists: MatchLists): string {
  const list = (title: string, items: string[]) =>
    `${title}:\n${items.map((t, i) => `${i + 1}. ${t || "(not described)"}`).join("\n")}`;
  return [
    "You are the stylist of a fashion retailer. The attached photos show ONE pair of shoes. Choose what they are photographed with.",
    "outfits: the numbers of up to 5 outfits that suit the shoes best, best first. Judge type and occasion, style, colours and season, and who the shoes are for. Never choose an outfit whose hem would hide the shoes unless every outfit does.",
    "scenes: the numbers of up to 5 model scenes that suit the shoes and the first outfit best, best first. The shoes must be clearly visible in the pose.",
    "backgrounds: the numbers of up to 5 flat lay backgrounds that suit the shoes best, best first; the shoes must stand out from the surface.",
    "shoe: what the shoes are, in one short phrase with type, colours, material and closure. reason: why the first outfit suits the shoes, in one short simple sentence without numbers.",
    list("OUTFITS", lists.outfits),
    list("MODEL SCENES", lists.scenes),
    list("FLAT LAY BACKGROUNDS", lists.backgrounds),
    "Answer with JSON only. Keys: shoe, outfits, scenes, backgrounds, reason.",
  ].join("\n\n");
}

export interface MatchAnswer {
  shoe: string;
  reason: string;
  /** Positions in the lists, best first. Empty when the answer had none. */
  outfits: number[];
  scenes: number[];
  backgrounds: number[];
}

export function parseMatch(text: string, lists: MatchLists): MatchAnswer | null {
  const d = parseJson(text);
  if (!d) return null;
  const at = (v: unknown, size: number) =>
    [...new Set((Array.isArray(v) ? v : []).map((n) => Number(n) - 1))].filter(
      (n) => Number.isInteger(n) && n >= 0 && n < size,
    );
  return {
    shoe: sentence(d.shoe).slice(0, 300),
    reason: sentence(d.reason).slice(0, 300),
    outfits: at(d.outfits, lists.outfits.length),
    scenes: at(d.scenes, lists.scenes.length),
    backgrounds: at(d.backgrounds, lists.backgrounds.length),
  };
}

/**
 * The best suited photo among those used least so far, so a batch does not repeat one outfit while
 * another good one is free. `ranked` is best first; without one the whole library counts.
 */
export function pickSpread(ranked: number[], library: string[], used: Map<string, number>): string {
  const pool = ranked.length ? ranked.map((i) => library[i]) : library;
  const least = Math.min(...pool.map((id) => used.get(id) ?? 0));
  return pool.find((id) => (used.get(id) ?? 0) === least)!;
}

/* ───────────── Names ───────────── */

/** `<product number>_0_1` is always the flat lay and `<product number>_0_2` always the model. */
export function footResultName(source: string, card: number, ext: string): string {
  return outputName(babySourceName(source), card, ext);
}

/** Photos of one shoe always belong together by product number. */
export function photoGrouping(c: Pick<Config, "mode" | "babyOutfit">): Config["babyOutfit"] {
  return isFootwear(c.mode) ? "product" : c.babyOutfit;
}

/* ───────────── The prompts ───────────── */

export interface FootPromptInput {
  card: number;
  /** How many photos of the shoe are attached, first in the list. */
  photos: number;
  shoe?: string;
  /** What was read from the references. */
  background?: string;
  outfit?: string;
  scene?: string;
  extra?: string;
  edit?: string;
  /** The latest result is attached last. */
  revision?: boolean;
}

const LOCK =
  "FOOTWEAR IDENTITY LOCK (overrides everything else): the product photos are the single source of truth for the footwear. Any deviation is a failure; if unsure, copy the product photos exactly.";

const AVOID_SHOE =
  "redesigned footwear, altered strap layout, different sole, different heel height, recoloured footwear, changed material, added embellishments, missing details, distorted shoe shape, extra straps, wrong branding, blurry footwear, added text, watermark, white border";

/**
 * The fixed sentences avoid every word the child wording filter removes (see the test), because the
 * model may be a child; the free text goes through that filter first.
 */
export function buildFootwearPrompt(p: FootPromptInput): string {
  const several = p.photos > 1;
  const shoes = several ? `images 1 to ${p.photos}` : "image 1";
  const next = p.photos + 1;
  const clean = (t: string | undefined) => sanitizeChildPrompt(t ?? "");
  const shoe = clean(p.shoe && `${p.shoe}.`);
  const extra = clean(p.extra);
  const edit = clean(p.edit);
  const footwear = `FOOTWEAR (hero product, hard constraint): ${shoes} ${several ? "are product photos of one pair of shoes" : "is the product photo of the shoes"}. Reproduce this footwear identically: the same shape, silhouette, relative dimensions, colourway, material and surface texture, strap layout and weave, stitching, sole profile and colour, insole, hardware and branding.${several ? ` Image 1 is the main photo: it sets the shape, the relative dimensions and the colours of the pair. ${p.photos > 2 ? `Images 2 to ${p.photos} show` : "Image 2 shows"} the same shoes in more detail: copy the exact sole, stitching, material, closure and logo from there instead of guessing them, and never copy the crop, the viewpoint or the number of shoes of a detail photo.` : ""} The background of the product photos, tags, boxes and paper filling are not part of the product.${shoe ? ` The product: ${shoe}` : ""}`;
  const closing = [
    extra && `EXTRA REQUEST: ${extra}`,
    edit &&
      `REVISION of the existing result: ${edit} Change only what is requested; keep all other details.`,
    p.revision && "The LAST image is the existing result to revise.",
    LOCK,
  ];
  const parts =
    p.card === FLATLAY_CARD
      ? [
          `Photorealistic lifestyle product photograph for a footwear retailer: one pair of shoes, left and right, exactly the footwear from ${shoes}. Nobody is in the picture.`,
          footwear,
          `BACKGROUND: image ${next} sets the photograph. Follow it closely for the setting, the surface and its texture, the architecture, the light, the shadows, the colour mood and the camera height and angle. Any product, shoe, person or text in image ${next} is left out.`,
          clean(p.background) &&
            `BACKGROUND READ (facts taken from image ${next}): ${clean(p.background)}`,
          `ARRANGEMENT: place the pair anew so that it belongs in this setting, resting naturally on the surface. When a product lies or stands in image ${next}, the pair takes its place, position and direction. Otherwise the shoes are neatly side by side, one slightly ahead of the other to create depth, seen from a high three-quarter angle. Only the position and the direction of the shoes change, never the shoes themselves. Turn them no further than the product photos show, so that no unseen side has to be invented.`,
          "INTEGRATION: the shoes take the light of the setting, with soft contact shadows where they touch the surface, at a believable size and in the same perspective.",
          "COMPOSITION: the pair is centred, complete inside the frame, sharp and the clear focal point. The setting fills the whole frame to every edge.",
          ...closing,
          `AVOID: ${AVOID_SHOE}, a third shoe, a person, feet or hands, floating shoes, a pasted-on look.`,
        ]
      : [
          `Photorealistic lower-half photograph of a model wearing BOTH the exact footwear from ${shoes} on the feet and the exact outfit from image ${next}.`,
          footwear,
          "The shoes are on the feet at the correct scale and perspective, with a realistic fit: left shoe on the left foot, right shoe on the right foot.",
          `OUTFIT (hard constraint): image ${next} shows the outfit, worn or laid flat. Reproduce it faithfully: the same garment types, cut, length, fabric, colours, belt and details. Take only the clothes from image ${next}: never its shoes, its face, its person or its background.`,
          clean(p.outfit) && `OUTFIT READ (facts taken from image ${next}): ${clean(p.outfit)}`,
          `SCENE AND POSE: image ${next + 1} sets both the background and the pose. Follow it closely for the place, the ground, the light, the shadows, the colour mood, and the way the legs and feet are placed and turned. Never take clothes, shoes, a face or a person from image ${next + 1}. Only when a shoe would be hidden, move the foot just enough to show it.`,
          clean(p.scene) && `SCENE READ (facts taken from image ${next + 1}): ${clean(p.scene)}`,
          "MODEL: a new AI-generated model of the age the outfit and the shoes are made for, fully dressed in the outfit. A child is always in a natural pose for that age.",
          "FRAMING: from the waist down to just below the feet, so no face is in the picture. Both feet are fully visible, with the footwear centred, sharp, well lit and the visual focal point. Clothes never cover the shoes. The setting fills the whole frame to every edge.",
          ...closing,
          `AVOID: ${AVOID_SHOE}, shoes from image ${next} or image ${next + 1}, a changed outfit, a face, a second person, extra feet, legs or toes, hidden or cropped shoes, a pasted-on look.`,
        ];
  return parts.filter(Boolean).join("\n\n");
}
