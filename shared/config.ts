export const MODES = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"] as const;
export const MARKETS = ["auto", "arab", "european", "mixed"] as const;
export const INPUT_TYPES = ["model", "mannequin", "flatlay"] as const;
export const RATIOS = ["2:3", "3:4", "4:5", "1:1"] as const;
export const SIZES = ["1K", "2K", "4K"] as const;
export const OUTPUT_FORMATS = ["png", "jpg", "webp"] as const;
export const MAX_COUNT = 6;
export type Mode = (typeof MODES)[number];
/** The order the team sees, most used first. The ids stay fixed: saved batches refer to them. */
export const MODE_ORDER: Mode[] = ["7", "10", "11", "1", "2", "3", "4", "5", "6", "8", "9"];
/** The number on an approach's card, for example "01": its place in the order. */
export function modeNumber(id: Mode): string {
  return String(MODE_ORDER.indexOf(id) + 1).padStart(2, "0");
}
/** Skill campaign approaches: 5 keeps the real model's face, 8 generates a new model. They share skills, references and notes. */
export function isSkillCampaign(mode: string): boolean {
  return mode === "5" || mode === "8";
}
/** Approaches whose prompt is written per image by the prompt builder. */
export function usesBuilder(mode: string): boolean {
  return mode === "5" || mode === "7" || mode === "8";
}
/** Approaches that take product folders: only the _01/_02 shots are kept and each product runs as a set. */
export function usesProductSets(mode: string): boolean {
  return usesBuilder(mode) || isNoPrompt(mode);
}
/** No prompt: a background photo and a pose photo from the libraries replace the written prompt. */
export const NO_PROMPT_MODE = "9";
export function isNoPrompt(mode: string): boolean {
  return mode === NO_PROMPT_MODE;
}
/** Reference-library ids of the No prompt approach. */
export const NP_BACKGROUNDS = "np-bg";
export const NP_POSES = "np-pose";
/** AI Baby: flat lay photos of an outfit, worn by an AI-generated baby (see shared/baby.ts). */
export const BABY_MODE = "10";
export function isBaby(mode: string): boolean {
  return mode === BABY_MODE;
}
/** Footwear: flat lay photos of shoes give a lifestyle flat lay and a model shot (see shared/footwear.ts). */
export const FOOTWEAR_MODE = "11";
export function isFootwear(mode: string): boolean {
  return mode === FOOTWEAR_MODE;
}
/** Approaches that start from flat lay photos, several of which may show one product. */
export function usesFlatLays(mode: string): boolean {
  return isBaby(mode) || isFootwear(mode);
}
export const BABY_POSES = ["standing", "seated", "lying"] as const;
export type BabyPose = (typeof BABY_POSES)[number];
/** Which selected photos are worn together: one product number, one folder, or all of them. */
export const BABY_GROUPINGS = ["product", "folder", "all"] as const;
export type BabyGrouping = (typeof BABY_GROUPINGS)[number];
/** auto: judged from the clothes. */
export const BABY_GENDERS = ["auto", "boy", "girl"] as const;
export type BabyGender = (typeof BABY_GENDERS)[number];
/** The person in the upload is replaced by an AI-generated model; only what is worn is kept. */
export function newModelMode(mode: string): boolean {
  return mode === "8";
}
export type Market = (typeof MARKETS)[number];
export type InputType = (typeof INPUT_TYPES)[number];
export type Ratio = (typeof RATIOS)[number];
export type Size = (typeof SIZES)[number];
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** Batch configuration. Validated on the server by configSchema in config-schema.ts; kept zod-free here so the client bundle stays small. */
export interface Config {
  mode: Mode;
  /** Kept optional so batches saved before the category picker was removed still load. */
  category?: string;
  input: InputType;
  prompt: string;
  ratio: Ratio;
  size: Size;
  /** Engine model slug chosen for this batch; empty means the server default. */
  model?: string;
  /** Images per original for modes 2-4. Mode 1 always produces six. */
  count: number;
  /** Export format for the ZIP; PNG keeps the engine bytes, JPG/WebP are converted in the browser at export. */
  output: OutputFormat;
  outputQuality: number;
  /** "fit": each JPG/WebP export is re-encoded to land between 1 and 1.9 MB; "quality": use outputQuality as is. */
  outputSize: "fit" | "quality";
  /** Export: ship the untouched uploads next to the AI images (not offered for approach 1). */
  originals?: boolean;
  /** Economy mode: Google Flex tier at half price with slower, queued delivery. Google models only. */
  economy: boolean;
  /** Backdrop-colour mode: comma-separated colours, one image per colour. */
  colors: string;
  /** Skill workflow: which ready-made prompt-builder skill writes the per-image prompt. */
  skill: string;
  /** Skill workflow: look of a generated face when the reference face is not visible. */
  market: Market;
  /** Skill workflow: id of a saved look whose prompt leads the direction instead of the reference photos. */
  look?: string;
  /** Studio backdrop for mode 1 cards 2-5; identical across the set. */
  backdrop: string;
  identity?: string;
  /** Builder approaches: id of a model-library profile; the outfit is then worn by that model. */
  twin?: string;
  /** Library model: hair style for the batch (a listed style id or free words); empty keeps the model's own. */
  twinHair?: string;
  modelDescription: string;
  center: boolean;
  /** AI Baby: the pose libraries in use, and which photos make one outfit. */
  babyPoses?: BabyPose[];
  babyOutfit?: BabyGrouping;
  /** AI Baby: id of a special collection of reference photos; empty uses the normal libraries. */
  babyCollection?: string;
  /** AI Baby: boy or girl for the whole batch; a product may have its own choice. */
  babyGender?: BabyGender;
  /** Footwear: the category whose outfits and model scenes are used; a shoe may have its own. */
  footCategory?: string;
  /** AI Baby and Creative direction: the only reference photos used; empty uses the whole library. */
  refs?: string[];
}

export const FABRIC_CARD = 6;
export const MODE1_CARDS = 6;

/** Colours for the backdrop-colour workflow, in order, at most MAX_COUNT. */
export function backdropColors(c: Config): string[] {
  const list = (c.colors || "")
    .split(/[,\n;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return (list.length ? list : ["pure white"]).slice(0, MAX_COUNT);
}

/** How many generation tasks one lead upload creates. */
export function cardsPerSource(c: Config): number {
  if (c.mode === "1") return MODE1_CARDS;
  if (c.mode === "6") return backdropColors(c).length;
  if (isFootwear(c.mode)) return 2; // the flat lay and the model
  return Math.min(MAX_COUNT, Math.max(1, c.count || 1));
}

/** Default lifestyle/background direction; editable per batch. */
export const DEFAULT_PROMPT =
  "Premium lifestyle environment with natural lighting and uncluttered surroundings. Preserve the exact product.";

/** Distinct background scenes, one per card, for "fresh background" and lifestyle variety. */
export const SCENES = [
  "Sunlit city street with pale stone facades and soft morning light.",
  "Modern glass-and-concrete building entrance, bright overcast daylight.",
  "Minimal cafe terrace with warm wood and neutral walls.",
  "Quiet residential lane with white walls and green foliage.",
  "Rooftop with a hazy skyline and golden-hour light.",
  "Contemporary art-gallery interior with white walls and soft daylight.",
];

/** What must never change on the garment. */
export const FIDELITY = "colour, print, seams, silhouette and fit";

export const DEFAULT_CONFIG: Config = {
  mode: "5",
  input: "model",
  /** The skill workflow writes its own scene text, so the default prompt is empty there. */
  prompt: "",
  ratio: "1:1",
  size: "2K",
  count: 1,
  backdrop: "warm beige seamless paper backdrop",
  market: "auto",
  skill: "editorial",
  economy: false,
  output: "jpg",
  outputQuality: 90,
  outputSize: "fit",
  originals: true,
  colors: "pure white, warm beige, light grey",
  modelDescription: "Adult model, natural proportions, understated fashion styling.",
  center: true,
  babyPoses: [...BABY_POSES],
  babyOutfit: "product",
  babyCollection: "",
  babyGender: "auto",
  footCategory: "",
};

/** Validation that depends on more than one field. Returns an error message or null. */
export function validateConfig(c: Config): string | null {
  if (c.mode === "4" && c.input !== "model") return "Fresh backgrounds need a real model photo.";
  if (c.mode === "3" && c.input !== "model") return "New poses need a real model photo.";
  if (c.mode === "2" && c.input !== "model") return "New face lifestyle needs a real model photo.";
  if (c.mode === "5" && c.input !== "model") return "Skill campaign needs a real model photo.";
  if (c.mode === "8" && c.input !== "model")
    return "Skill campaign (new model) needs a real model photo.";
  if (c.mode === "7" && c.input !== "model") return "Creative direction needs a real model photo.";
  if (isBaby(c.mode)) {
    if (c.input !== "flatlay") return "AI Baby needs flat lay photos.";
    if (c.babyPoses && !c.babyPoses.length) return "AI Baby: choose at least one pose.";
  }
  if (isFootwear(c.mode)) {
    if (c.input !== "flatlay") return "Footwear needs flat lay photos.";
    if (!c.footCategory) return "Footwear: choose a category first.";
  }
  return null;
}

/** A library model is used: only the builder approaches can take one. */
export function usesTwin(c: Pick<Config, "mode" | "twin">): boolean {
  return !!c.twin && usesBuilder(c.mode);
}

/** Whether an uploaded file with this role creates generation tasks under this config. */
export function createsTasks(_c: Config, role: "lead" | "part" | "supporting"): boolean {
  return role === "lead";
}

/** Modes that ship the untouched originals inside the export ZIP. */
export function exportsOriginals(c: Config): boolean {
  return c.mode !== "1" && c.originals !== false;
}
