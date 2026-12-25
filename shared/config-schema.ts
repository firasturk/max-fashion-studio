import { z } from "zod";
import {
  BABY_GENDERS,
  BABY_GROUPINGS,
  BABY_POSES,
  INPUT_TYPES,
  MARKETS,
  MAX_COUNT,
  MODES,
  OUTPUT_FORMATS,
  RATIOS,
  SIZES,
  type Config,
} from "./config";

export const configSchema = z.object({
  mode: z.enum(MODES),
  /** Kept optional so batches saved before the category picker was removed still load. */
  category: z.string().max(80).optional(),
  input: z.enum(INPUT_TYPES),
  prompt: z.string().max(20000),
  ratio: z.enum(RATIOS),
  size: z.enum(SIZES),
  /** Engine model slug chosen for this batch; empty means the server default. */
  model: z.string().max(120).optional(),
  /** Images per original for modes 2-4. Mode 1 always produces six. */
  count: z.number().int().min(1).max(MAX_COUNT).default(1),
  /** Export format for the ZIP; PNG keeps the engine bytes, JPG/WebP are converted in the browser at export. */
  output: z.enum(OUTPUT_FORMATS).default("png"),
  outputQuality: z.number().int().min(50).max(100).default(90),
  /** Each JPG/WebP export fitted to 1-1.9 MB, or encoded at outputQuality. */
  outputSize: z.enum(["fit", "quality"]).default("fit"),
  /** Export: ship the untouched uploads next to the AI images. */
  originals: z.boolean().default(true),
  /** Economy mode: Google Flex tier at half price with slower, queued delivery. Google models only. */
  economy: z.boolean().default(false),
  /** Backdrop-colour mode: comma-separated colours, one image per colour. */
  colors: z.string().max(400).default("pure white, warm beige, light grey"),
  /** Skill workflow: which ready-made prompt-builder skill writes the per-image prompt. */
  skill: z.string().max(60).default("editorial"),
  /** Skill workflow: look of a generated face when the reference face is not visible. */
  market: z.enum(MARKETS).default("auto"),
  look: z.string().max(80).optional(),
  /** Studio backdrop for mode 1 cards 2-5; identical across the set. */
  backdrop: z.string().max(1000).default("warm beige seamless paper backdrop"),
  identity: z.string().max(160).optional(),
  twin: z.string().max(60).optional(),
  twinHair: z.string().max(160).optional(),
  modelDescription: z.string().max(4000),
  center: z.boolean(),
  babyPoses: z.array(z.enum(BABY_POSES)).max(BABY_POSES.length).optional(),
  babyOutfit: z.enum(BABY_GROUPINGS).optional(),
  babyGender: z.enum(BABY_GENDERS).optional(),
  babyCollection: z
    .string()
    .regex(/^(c[0-9a-f]{8})?$/)
    .optional(),
  footCategory: z
    .string()
    .regex(/^(c[0-9a-f]{8})?$/)
    .optional(),
  refs: z.array(z.string().min(1).max(80)).max(200).optional(),
});

/** Compile-time check that the schema produces exactly the shared Config shape. */
const _typed: z.ZodType<Config, z.ZodTypeDef, unknown> = configSchema;
void _typed;
