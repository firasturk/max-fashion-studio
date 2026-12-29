/**
 * Images through the team's Higgsfield account (the same sign-in the Video page uses), for two jobs:
 * a model the team can pick for a batch (Seedream 5.5, Nano Banana Pro), and the stand-in that
 * keeps Google batches moving while Google's prepaid balance is empty.
 *
 * The reference photos are handed over by signed link (media_import_url), the image is submitted
 * with generate_image, and the finaliser polls jobs_wait, like the fal.ai path.
 */
import type { Env } from "./env";
import { StudioError, errorMessage } from "./errors";
import { Mcp } from "./video";

/** Model slugs carry this prefix so the batch config can tell the vendor apart. */
export const HFM_PREFIX = "hfm/";

export const HFM_NANO_BANANA_PRO = "hfm/nano_banana_pro";
export const HFM_SEEDREAM = "hfm/seedream_5_5";

export const HFM_MODELS: { slug: string; name: string }[] = [
  { slug: HFM_SEEDREAM, name: "Seedream 5.5 (Higgsfield account)" },
  { slug: HFM_NANO_BANANA_PRO, name: "Nano Banana Pro (Higgsfield account)" },
];

/** Images in flight on the Higgsfield account at once, across all batches. */
export const HFM_PARALLEL = 8;
export const HFM_TIMEOUT_MS = 20 * 60 * 1000;

export function isHfmModel(slug: string | undefined | null): boolean {
  return !!slug && slug.startsWith(HFM_PREFIX);
}

/** The model id on Higgsfield's side. */
export function hfmModelId(slug: string): string {
  return slug.slice(HFM_PREFIX.length);
}

/** Reference photos one request may carry. */
export function hfmMaxReferences(slug: string): number {
  return slug === HFM_SEEDREAM ? 10 : 14;
}

const SEEDREAM_RATIOS = new Set(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"]);

/** Seedream 5.5 has no 4:5 or 5:4 frame; the nearest one it has is used instead. */
export function hfmRatio(slug: string, ratio: string): string {
  if (slug !== HFM_SEEDREAM || SEEDREAM_RATIOS.has(ratio)) return ratio;
  const [w, h] = ratio.split(":").map(Number);
  if (!w || !h) return "3:4";
  return w < h ? "3:4" : w > h ? "4:3" : "1:1";
}

export function hfmResolution(size: string): string {
  return size === "1K" ? "1k" : size === "4K" ? "4k" : "2k";
}

/**
 * While Google is empty a Google batch runs here: Nano Banana Pro first (the same model the looks
 * are tuned for), and Seedream 5.5 for the automatic second try of an image.
 */
export function standInModel(attempts: number): string {
  return attempts >= 1 ? HFM_SEEDREAM : HFM_NANO_BANANA_PRO;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** The job id in the answer to generate_image, wherever that answer carries it. */
export function imageJobIdOf(data: unknown): string | null {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return null;
  const lists = [
    (d.wait_args as { jobs?: unknown } | undefined)?.jobs,
    d.jobs,
    d.results,
    d.generations,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list as Record<string, unknown>[]) {
      if (isId(item?.job_id)) return item.job_id;
      if (isId(item?.id)) return item.id;
    }
  }
  if (Array.isArray(d.job_ids) && isId(d.job_ids[0])) return d.job_ids[0];
  if (isId(d.job_id)) return d.job_id;
  if (isId(d.id)) return d.id;
  return null;
}

export type ImageJobState =
  | { state: "pending" }
  | { state: "done"; url: string }
  | { state: "failed"; message: string; retryable: boolean };

const FAILED = ["failed", "nsfw", "ip_detected", "canceled", "cancelled", "lookup_failed"];

/** Reads one image job out of a jobs_wait answer. */
export function imageJobStateOf(data: unknown, jobId: string): ImageJobState {
  const jobs = (data as { jobs?: Record<string, unknown>[] } | null)?.jobs ?? [];
  const job = jobs.find((j) => j.job_id === jobId);
  if (!job) return { state: "pending" };
  const status = String(job.status ?? "").toLowerCase();
  const url = typeof job.result_url === "string" ? job.result_url : "";
  if (FAILED.includes(status)) {
    const detail = typeof job.error === "string" ? `: ${job.error.slice(0, 200)}` : "";
    if (status === "nsfw" || status === "ip_detected")
      return {
        state: "failed",
        message: `Higgsfield's content checker refused this image (${status})${detail}`,
        retryable: false,
      };
    return {
      state: "failed",
      message: `Higgsfield could not make this image (${status})${detail}`,
      retryable: status !== "lookup_failed",
    };
  }
  if (/^https:\/\//.test(url)) return { state: "done", url };
  return { state: "pending" };
}

/** `hfm:<model slug>:<job id>`: the finaliser needs both, and the log records which model made it. */
export function encodeHfmHandle(model: string, jobId: string): string {
  return `hfm:${model}:${jobId}`;
}

export function decodeHfmHandle(requestId: string): { model: string; jobId: string } {
  const rest = requestId.slice("hfm:".length);
  const cut = rest.lastIndexOf(":");
  return { model: rest.slice(0, cut), jobId: rest.slice(cut + 1) };
}

/** Higgsfield's own words for an empty balance or a full queue, as errors the engine understands. */
export function hfmError(e: unknown): StudioError {
  const text = errorMessage(e);
  if (e instanceof StudioError && e.status === 428) return new StudioError(e.message, 428, true);
  if (/credit|balance|billing|subscription|plan/i.test(text) && /insufficient|not enough|out of|exhaust|used up|upgrade|no /i.test(text))
    return new StudioError(
      `Higgsfield: credits are used up (${text.slice(0, 160)}). Add credits at higgsfield.ai.`,
      502,
      true,
    );
  if (/concurren|too many|rate.?limit|queue is full|slow down/i.test(text))
    return new StudioError(`Higgsfield rate limit (429): ${text.slice(0, 160)}`, 429);
  return e instanceof StudioError ? e : new StudioError(`Higgsfield: ${text.slice(0, 200)}`, 502);
}

export interface HfmJob {
  model: string;
  prompt: string;
  /** Public (signed) links to the input images; Higgsfield fetches them itself. */
  imageUrls: string[];
  aspectRatio: string;
  size: string;
  /** What the picture is, in Higgsfield's own list (portrait_fashion, product, edit). */
  useCase: string;
}

/** Hands the photos over and starts one image. Returns the request id the finaliser polls. */
export async function submitHfmImage(env: Env, job: HfmJob): Promise<string> {
  const mcp = new Mcp(env);
  try {
    const medias: { role: string; value: string }[] = [];
    for (const url of job.imageUrls.slice(0, hfmMaxReferences(job.model))) {
      const data = (await mcp.call("media_import_url", { url, type: "image" })) as {
        media_id?: unknown;
      };
      if (!isId(data?.media_id)) throw new StudioError("Higgsfield could not read a photo.", 502);
      medias.push({ role: "image_references", value: data.media_id });
    }
    const data = await mcp.call("generate_image", {
      params: {
        model: hfmModelId(job.model),
        prompt: job.prompt,
        aspect_ratio: hfmRatio(job.model, job.aspectRatio),
        resolution: hfmResolution(job.size),
        medias,
        use_case: job.useCase,
        count: 1,
        use_unlim: false,
      },
    });
    const id = imageJobIdOf(data);
    if (!id) {
      console.error("[hfm] no job id", JSON.stringify(data).slice(0, 400));
      throw new StudioError("Higgsfield did not start the image.", 502);
    }
    return encodeHfmHandle(job.model, id);
  } catch (e) {
    throw hfmError(e);
  }
}

/** One snapshot of up to twelve jobs (jobs_wait takes no more in one call). */
export async function hfmJobStates(
  env: Env,
  jobIds: string[],
): Promise<Map<string, ImageJobState>> {
  const out = new Map<string, ImageJobState>();
  const mcp = new Mcp(env);
  for (let i = 0; i < jobIds.length; i += 12) {
    const group = jobIds.slice(i, i + 12);
    const data = await mcp.call("jobs_wait", {
      jobs: group.map((job_id, index) => ({ index, job_id })),
      timeout_seconds: 0,
    });
    for (const id of group) out.set(id, imageJobStateOf(data, id));
  }
  return out;
}
