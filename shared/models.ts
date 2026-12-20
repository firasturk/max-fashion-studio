/**
 * Model library: the texts that build a model's profile sheets and that put a library model into
 * a generated image. Kept here so the wording is one place and can be tested.
 */

export const MODEL_CATEGORIES = ["women", "men"] as const;
export type ModelCategory = (typeof MODEL_CATEGORIES)[number];

/** Photos a profile is built from. */
export const MODEL_MIN_PHOTOS = 1;
export const MODEL_MAX_PHOTOS = 4;

export type SheetKind = "face" | "body";

/** A profile as the pages see it. */
export interface ModelInfo {
  id: string;
  name: string;
  category: ModelCategory;
  hair: string;
  photos: number;
  face: boolean;
  body: boolean;
  /** Both sheets exist, so a batch may use the profile. */
  ready: boolean;
  error: string | null;
  consentBy: string;
  consentAt: number;
  created: number;
  updated: number;
}

/** Hair styles the team can pick for a batch; "" keeps the model's own hair from the profile. */
export const HAIR_STYLES: { id: string; label: string; text: string }[] = [
  { id: "", label: "As in the profile", text: "" },
  {
    id: "down",
    label: "Down, loose waves",
    text: "worn down in soft loose waves with a middle parting",
  },
  {
    id: "straight",
    label: "Down, straight",
    text: "straight and sleek, worn down and tucked behind both ears, middle parting",
  },
  { id: "ponytail", label: "High ponytail", text: "tied up in a high, smooth ponytail" },
  {
    id: "low-pony",
    label: "Low ponytail",
    text: "tied back in a low, smooth ponytail at the nape with a middle parting",
  },
  {
    id: "bun",
    label: "Low bun",
    text: "pulled back into a sleek, neat low bun with a clean middle parting",
  },
  { id: "half-up", label: "Half up", text: "half up, half down, the top section tied back" },
  { id: "curls", label: "Defined curls", text: "worn down in full, defined curls" },
];

/** The words sent to the engine for a stored hair choice: a listed style, or the team's own words. */
export function hairText(choice: string | undefined | null): string {
  const c = (choice ?? "").trim();
  if (!c) return "";
  return HAIR_STYLES.find((h) => h.id === c)?.text ?? c;
}

/** What the team sees for a stored hair choice. */
export function hairLabel(choice: string | undefined | null): string {
  const c = (choice ?? "").trim();
  return HAIR_STYLES.find((h) => h.id === c)?.label ?? c;
}

const SHEET_FINISH =
  "Seamless pure white studio background, soft diffused studio lighting without harsh reflections, photorealistic unretouched commercial fashion photography, visible natural skin texture, sharp focus. No text, no labels, no captions, no watermark, no logos, no frame borders, no extra people, no props, no distorted anatomy, no beauty filter, no airbrushing, no plastic skin.";

const SHEET_PERSON =
  "the exact person in the attached reference photos: the same face and facial structure (face shape, jawline, nose, lips, eyes and eye colour, eyebrows, cheekbones), the same skin tone and age, the same hair colour, length, texture and parting, the same build and body proportions. Nothing about the person is improved, slimmed, aged, smoothed or changed";

/** Prompt for the face sheet: three angles and four expressions of the same person. */
export function faceSheetPrompt(): string {
  return [
    `Model reference sheet, head and shoulders, of ${SHEET_PERSON}.`,
    "Seven separate portraits of the same person on one sheet, evenly spaced. Top row, three portraits with a calm neutral expression: front view looking at the camera, three-quarter view, and side profile. Bottom row, four front-view portraits, each with one expression: a soft closed-mouth smile, an open natural smile showing teeth, a calm serious look, and a relaxed confident look with a slight head tilt.",
    "Identical person, hair and skin in all seven portraits. Natural everyday makeup as in the reference photos, nothing added. She or he wears a plain top like the one in the reference photos.",
    SHEET_FINISH,
  ].join(" ");
}

/** Prompt for the body sheet: four full-length views of the same person. */
export function bodySheetPrompt(): string {
  return [
    `Model reference sheet, full body, of ${SHEET_PERSON}.`,
    "Four consistent full-length views in one row, evenly spaced: front view, three-quarter view, side profile and back view, standing neutrally with relaxed arms and empty hands, the whole figure in frame from head to shoes in every view.",
    "The same simple, fitted outfit as in the reference photos in every view, so the real build, height and proportions are easy to read. Identical person, outfit and proportions across all four views.",
    SHEET_FINISH,
  ].join(" ");
}

/** Natural makeup is fixed for every image of a library model. */
export const TWIN_MAKEUP =
  "MAKEUP: natural everyday makeup only: even skin with its real texture, lips in the model's own natural colour, light mascara, natural brows. No bold or red lipstick, no smoky or heavy eye makeup, no eyeliner wings, no contouring, no glitter, no glam look.";

/** "image 2" or "images 2 and 3", for a number of sheets attached after the outfit photo. */
function sheetImages(count: number): string {
  return count > 1 ? `images 2 to ${count + 1}` : "image 2";
}

/**
 * Engine-facing rule for a batch that uses a library model: the outfit comes from image 1, the
 * person from the model sheets attached after it.
 */
export function twinRule(count: number, hair = ""): string {
  const sheets = sheetImages(count);
  return [
    `LIBRARY MODEL (highest priority): the person wearing the outfit is the model shown in the model sheets (${sheets}), NOT the person in image 1. Reproduce that model exactly: identical face and facial structure (face shape, jawline, nose, lips, eyes and eye colour, eyebrows, cheekbones), identical skin tone and age, and the body, build, height and proportions shown in the full-body sheet; no identity change, no beautifying, no averaging, no different person. The expression is one of the model's own expressions as shown in the face sheet.`,
    `The model sheets are identity references only: never copy their white background, their multi-view layout, their poses or the clothes worn in them, and show the model once only. From image 1 take ONLY what is worn (every garment, the footwear and any accessories or bags, identical in colour, print, construction, length and fit) and the framing; never the face, hair, skin or body of the person in image 1.`,
    hair
      ? `HAIR: the model's own hair colour and texture from the sheets, styled as follows: ${hair}. Neat and settled.`
      : "HAIR: the model's own hairstyle exactly as in the sheets: same length, colour, parting, texture and styling. Neat and settled.",
    TWIN_MAKEUP,
  ].join(" ");
}

/** Added to the AVOID line of an image that uses a library model. */
export const TWIN_AVOID =
  "the face of the person in the outfit photo, a face different from the model sheets, changed eye colour, changed skin tone, changed body proportions, model sheet layout, several views of the model, white sheet background, bold lipstick, red lipstick, smoky eyes, heavy makeup, contouring";

/** What the prompt builder is told when the batch uses a library model. */
export function twinBuilderRule(hair = ""): string {
  return `LIBRARY MODEL RULE (overrides the FACE rule and anything else about the person): the person in image 1 is never reproduced. The model in the output is a specific library model whose reference sheets are attached to the image engine separately; you do not see them. Treat the face as NO_FACE regardless of visibility, and never describe, invent or borrow a face, skin tone, age, build or body for the model: in the FACE & HAIR section write only that the model is the library model shown in the attached model sheets, reproduced exactly (face, skin tone, body and proportions), with one of that model's own natural expressions, ${hair ? `the hair styled as follows: ${hair}` : "the model's own hairstyle as in the sheets"}, and natural everyday makeup (no bold lipstick, no heavy eye makeup). Take from image 1 ONLY the garments, footwear, accessories and bags, kept exactly as worn, plus the framing. Write the opening line as: "Use the attached first image as the single source of truth for the outfit only; the model is the library model shown in the attached model sheets. Replace the plain background completely with the new setting described below."`;
}

/** Question put to the vision model before a profile is stored. */
export const MODEL_CHECK_INSTRUCTION =
  "These photos are meant to show one adult fashion model for a model profile. Return JSON: people (how many different people appear across the photos), adult (true only if every person shown is clearly an adult, 18 or older; false for a child or a teenager, and false when unsure), faceVisible (true if at least one photo shows the face clearly from the front or three-quarter), fullBody (true if at least one photo shows the person from head to feet), hair (the person's hair in under twelve words: colour, length, texture).";

export const MODEL_CHECK_SCHEMA = {
  type: "object",
  properties: {
    people: { type: "integer" },
    adult: { type: "boolean" },
    faceVisible: { type: "boolean" },
    fullBody: { type: "boolean" },
    hair: { type: "string" },
  },
  required: ["people", "adult", "faceVisible", "fullBody", "hair"],
};

export interface ModelCheck {
  people: number;
  adult: boolean;
  faceVisible: boolean;
  fullBody: boolean;
  hair: string;
}

/** Reads the vision model's answer; anything unreadable counts as not usable. */
export function parseModelCheck(text: string): ModelCheck {
  try {
    const m = text.match(/\{[\s\S]*\}/);
    const d = JSON.parse(m ? m[0] : text) as Partial<ModelCheck>;
    return {
      people: Number.isFinite(d.people) ? Number(d.people) : 0,
      adult: d.adult === true,
      faceVisible: d.faceVisible === true,
      fullBody: d.fullBody === true,
      hair: typeof d.hair === "string" ? d.hair.slice(0, 120) : "",
    };
  } catch {
    return { people: 0, adult: false, faceVisible: false, fullBody: false, hair: "" };
  }
}

/** Why a set of photos cannot become a profile, or null when it can. */
export function modelCheckProblem(c: ModelCheck): string | null {
  if (c.people < 1) return "No person could be seen in these photos.";
  if (c.people > 1) return "These photos show more than one person. Use photos of one model only.";
  if (!c.adult) return "Model profiles are for adult models only.";
  if (!c.faceVisible) return "Add a photo that shows the model's face clearly from the front.";
  return null;
}
