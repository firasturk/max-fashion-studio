/**
 * Batch engine: moves tasks through queued -> processing -> finalizing -> ready/review/failed.
 * It is driven from three places with the same function: the client's periodic tick,
 * the engine webhook, and the Worker cron trigger, so a batch keeps moving with the tab closed.
 * Every state transition is an atomic conditional UPDATE, so concurrent drivers never
 * submit the same task twice or store the same result twice.
 */
import type { Env } from "./env";
import { colourHex } from "@shared/colours";
import { logEvent } from "./events";
import { activeMemoryLines, learn } from "./memory";
import { solidPng } from "@shared/png";
import { concurrency, fansOut, googleWidth, vertexWidth, type ImageJob } from "./env";
import { all, first, run, now, uuid } from "./db";
import { makeThumb } from "./thumbs";
import { HiggsfieldClient, downloadImage, type GenerationJob } from "./higgsfield";
import {
  manualQA,
  reviewWithGoogle,
  reviewWithOpenAI,
  type ReviewJob,
  type ReviewSubject,
} from "./review";
import { shoeFiles } from "./shoes";
import { costsShown, estimateCost } from "@shared/pricing";
import { notify } from "./notify";
import {
  StudioError,
  errorMessage,
  isFatalEngineError,
  isTransientEngineError,
  isDailyQuota,
  isRateLimit,
  retryAfterMs,
  isCreditsDepleted,
  creditsMessage,
} from "./errors";
import {
  buildPrompt,
  buildCompactPrompt,
  buildEditorialPrompt,
  buildNoPromptPrompt,
  RECENTER_SUFFIX,
  type PromptImages,
} from "@shared/prompts";
import {
  askVisionClaude,
  buildBriefWithClaude,
  buildBriefWithGoogle,
  buildBriefWithOpenAI,
  planRun,
  type EditorialBrief,
  type EditorialRequest,
  askVisionOpenAI,
  FRAMING_CHECK_INSTRUCTION,
  FRAMING_SCHEMA,
  parseFramingCheck,
  SCENE_READ_INSTRUCTION,
  SCENE_SCHEMA,
  parseSceneNotes,
  POSE_READ_INSTRUCTION,
  POSE_SCHEMA,
  parsePoseNotes,
  type Framing,
  FINE_FRAMING_SKILLS,
  coarseFraming,
  framingForSkill,
  isFraming,
  wordCount,
  ZAID_MAX_WORDS,
  ZAID_MIN_WORDS,
  type FramingCheck,
} from "./editorial";
import {
  FABRIC_CARD,
  backdropColors,
  isBaby,
  isFootwear,
  isNoPrompt,
  type BabyGender,
  BABY_POSES,
  type BabyPose,
  NP_BACKGROUNDS,
  NP_POSES,
  usesTwin,
  type Config,
} from "@shared/config";
import { parseDirectionRules, ruleOn } from "@shared/direction-rules";
import type { QA } from "@shared/types";
import {
  deleteSetting,
  getSetting,
  resolveAnthropicKey,
  resolveEngineKey,
  resolveEngineModel,
  resolveFalKey,
  resolveGoogleKey,
  resolveGoogleAuth,
  resolveOpenAIKey,
  setSetting,
} from "./settings";
import { GoogleImageClient, isGoogleModel } from "./google";
import { VertexImageClient } from "./vertex";
import { RUNNER_LOCATIONS, visionGoogle } from "./vision";
import { FAL_MODELS, FalClient, decodeFalHandle, encodeFalHandle, isFalModel } from "./fal";
import { signObjectUrl } from "./signed";
import { videoConnected } from "./video";
import {
  HFM_PARALLEL,
  HFM_TIMEOUT_MS,
  decodeHfmHandle,
  hfmJobStates,
  isHfmModel,
  standInModel,
  submitHfmImage,
  type ImageJobState,
} from "./hfmcp";
import { twinFor } from "./twin";
import { hairText } from "@shared/models";
import {
  isChildSubject,
  isContentPolicyError,
  sanitizeChildPrompt,
  sanitizePrompt,
} from "@shared/safety";
import {
  BABY_LIBRARY_PATTERNS,
  BABY_REFERENCE_INSTRUCTION,
  BABY_REFERENCE_SCHEMA,
  OUTFIT_READ_INSTRUCTION,
  OUTFIT_SCHEMA,
  babyLibrary,
  babyPoseFor,
  packReference,
  readGender,
  refsForGender,
  chosenGender,
  babyPoses,
  babyPoseOf,
  buildBabyPrompt,
  isBabyLibrary,
  outfitKey,
  parseBabyReference,
  parseOutfitRead,
  type OutfitRead,
} from "@shared/baby";
import {
  FLATLAY_CARD,
  FOOT_LIBRARY_PATTERNS,
  MAX_EXTRA_ANGLES,
  buildFootwearPrompt,
  footReadInstruction,
  footReadSchema,
  footReferenceKind,
  parseFootRead,
  parsePicks,
  type FootReferenceKind,
} from "@shared/footwear";
import { productKey, shotNumber } from "@shared/naming";
import {
  MAX_DETAIL_PHOTOS,
  parseRefPicks,
  posesWithTicks,
  tickedOnly,
  usesDetailPhotos,
} from "@shared/references";
import { listSkills, resolveSkill } from "./skills";
import { centeringApplies } from "@shared/prompts";
import { OpenAIImageClient, isOpenAIModel, type ImageBytes } from "./openai";

interface BatchRow {
  id: string;
  owner: string;
  config: string;
  state: string;
}

interface TaskRow {
  id: string;
  batch: string;
  source: string;
  card: number;
  status: string;
  /** Engine override for this image after a content checker refused it on the batch's engine. */
  model: string | null;
  output: string | null;
  error: string | null;
  output_engine_url: string | null;
  edit: string | null;
  /** R2 key of a pose reference attached in the assistant chat for the pending revision. */
  edit_ref: string | null;
  attempts: number;
  recenter: number;
  request_id: string | null;
  lease: string | null;
  leased_at: number | null;
  updated: number;
  prompt: string;
  brief: string | null;
}

interface SourceRow {
  id: string;
  name: string;
  key: string;
  reference_key: string | null;
  mime: string;
  engine_url: string | null;
  /** Verified crop, stored after the first framing check: "LOWER_BODY|true|jeans, sneakers". */
  framing: string | null;
  /** Per-photo skill inside a Zaid creative direction batch; null = the batch's skill. */
  skill: string | null;
  /** AI Baby pack or set: the baby this photo belongs to. */
  baby: number | null;
  /** AI Baby: boy or girl chosen for this product; null follows the batch. */
  gender: BabyGender | null;
  /** Footwear: JSON FootPicks matched to this shoe. */
  picks: string | null;
  /** JSON RefPicks: the reference photo chosen for each image of the product. */
  ref_picks: string | null;
}

const SUBMIT_TIMEOUT_MS = 3 * 60 * 1000; // processing without a request id for this long = lost (page reload, dropped tick)
const FAL_PARALLEL = 24;
const BUILDER_PARALLEL = 8; // prompts being written at once, across all ticks and the cron (reference copies are 1600 px)
const WRITING = "Writing the prompt…";
const WRITING_STALE_MS = 4 * 60 * 1000; // a prompt "being written" this long belongs to a cut-off invocation
const ENGINE_TIMEOUT_MS = 45 * 60 * 1000; // engine still pending after this = give up
const OPENAI_TIMEOUT_MS = 12 * 60 * 1000; // a synchronous OpenAI edit is lost after this
const FINALIZE_TIMEOUT_MS = 2 * 60 * 1000; // finalizing this long = the saving job was cut off
const QUEUE_TIMEOUT_MS = 5 * 60 * 1000; // a queued generation no consumer picked up by then is sent again
const GOOGLE_TIMEOUT_MS = 20 * 60 * 1000; // a standard-tier Google generation still pending after this = give up
const MAX_AUTO_ATTEMPTS = 2; // one automatic retry for transient engine failures / off-centre

export function keyLooksValid(key: string | null | undefined): key is string {
  return !!key && /^[^:\s]+:[^:\s]+$/.test(key);
}

export async function engineConfigured(env: Env): Promise<boolean> {
  return keyLooksValid((await resolveEngineKey(env)).key);
}

export async function makeClient(
  env: Env,
  key?: string,
  model?: string,
): Promise<HiggsfieldClient> {
  const apiKey = key ?? (await resolveEngineKey(env)).key;
  if (!apiKey)
    throw new StudioError("Higgsfield is not connected. Add the API key in Connection.", 428, true);
  return new HiggsfieldClient({
    apiKey,
    baseUrl: env.HIGGSFIELD_BASE_URL || "https://api.higgsfield.ai",
    model: model || (await resolveEngineModel(env)),
  });
}

function webhookUrl(env: Env, batchId: string): string | undefined {
  if (!env.PUBLIC_BASE_URL || !env.WEBHOOK_TOKEN) return undefined;
  const u = new URL("/api/hooks/engine", env.PUBLIC_BASE_URL);
  u.searchParams.set("token", env.WEBHOOK_TOKEN);
  u.searchParams.set("batch", batchId);
  return u.toString();
}

export type Background = (p: Promise<unknown>) => void;

/**
 * How a driver wants synchronous engines (OpenAI, Google standard tier) handled. Their generation
 * runs inside the Worker, and a request's waitUntil is cut off ~30 s after the response, so only
 * a driver that keeps its connection open (the client tick, held until the jobs settle) or the
 * cron (15 min budget) may start them. Quick mutations defer them to the next tick.
 */
export interface DriveOptions {
  background?: Background;
  deferSync?: boolean;
}

/** Either Google path: Vertex (the Cloud project's credits) when connected, else the AI Studio key. */
export type GoogleEngine = GoogleImageClient | VertexImageClient;

export async function makeGoogleClient(env: Env, key?: string): Promise<GoogleEngine> {
  if (key) return new GoogleImageClient(key);
  const { auth } = await resolveGoogleAuth(env);
  if (!auth)
    throw new StudioError(
      "Google is not connected. Add the AI Studio key or the Google Cloud service account in Connection.",
      428,
      true,
    );
  return "vertex" in auth ? new VertexImageClient(auth.vertex) : new GoogleImageClient(auth.key);
}

/** The AI Studio client only (background Flex jobs exist there alone). */
export async function makeGoogleApiClient(env: Env): Promise<GoogleImageClient> {
  const apiKey = (await resolveGoogleKey(env)).key;
  if (!apiKey)
    throw new StudioError("Google is not connected. Add the API key in Connection.", 428, true);
  return new GoogleImageClient(apiKey);
}

export async function makeFalClient(env: Env, key?: string): Promise<FalClient> {
  const apiKey = key ?? (await resolveFalKey(env)).key;
  if (!apiKey)
    throw new StudioError("fal.ai is not connected. Add the API key in Connection.", 428, true);
  return new FalClient(apiKey);
}

export async function makeOpenAIClient(env: Env, key?: string): Promise<OpenAIImageClient> {
  const apiKey = key ?? (await resolveOpenAIKey(env)).key;
  if (!apiKey)
    throw new StudioError("OpenAI is not connected. Add the API key in Connection.", 428, true);
  return new OpenAIImageClient(apiKey);
}

/**
 * Advance one batch as far as it can go right now. Safe to call concurrently.
 * `background` (waitUntil) lets synchronous engines finish after the HTTP response; without it they run inline.
 */
export async function advanceBatch(
  env: Env,
  batchId: string,
  options: DriveOptions = {},
): Promise<void> {
  const batch = await first<BatchRow>(
    env.DB,
    "SELECT id, owner, config, state FROM batches WHERE id = ?",
    batchId,
  );
  if (!batch) return;
  const config = JSON.parse(batch.config) as Config;
  // A batch saved without a model means "the default at the time it runs"; routing (Google /
  // OpenAI / Higgsfield) keys off the slug, so resolve it before anything looks at it.
  if (!config.model) config.model = await resolveEngineModel(env);

  await finalizeInFlight(env, batch, config);

  if (batch.state === "running") {
    await submitNext(env, batch, config, options);
    await settleIdle(env, batch, config);
  }
}

async function finalizeInFlight(env: Env, batch: BatchRow, config: Config): Promise<void> {
  const inflight = await all<TaskRow>(
    env.DB,
    "SELECT * FROM tasks WHERE batch = ? AND status IN ('processing','finalizing') ORDER BY leased_at",
    batch.id,
  );
  if (!inflight.length) return;
  const client = (await engineConfigured(env)) ? await makeClient(env) : null;
  const onHiggsfield: TaskRow[] = [];

  for (const task of inflight) {
    const age = now() - (task.leased_at ?? now());
    if (task.status === "finalizing") {
      // A saving job that never reported back (the isolate was evicted mid-way). Synchronous
      // engines lose the bytes, so the task fails with its previous result kept; polled engines
      // still hold the image, so the task goes back to processing and is fetched again.
      if (now() - task.updated < FINALIZE_TIMEOUT_MS) continue;
      if (!task.request_id || task.request_id.startsWith("sync:"))
        await failTask(
          env,
          task,
          "Saving the result was interrupted. Retry this image.",
          task.output,
        );
      else
        await run(
          env.DB,
          "UPDATE tasks SET status = 'processing', updated = ? WHERE id = ? AND status = 'finalizing'",
          now(),
          task.id,
        );
      continue;
    }
    if (!task.request_id) {
      // The submission died with the request that carried it (a page reload, a closed tab, a dropped
      // connection). Put it back in the queue automatically; only repeated losses fail the image.
      if (age > SUBMIT_TIMEOUT_MS) {
        console.error("[lost submission]", {
          task: task.id,
          batch: batch.id,
          attempts: task.attempts,
          lastStage: task.error,
        });
        // An interrupted submission costs nothing: the attempt's estimate is taken back, and it
        // gets more automatic tries than an engine failure.
        const estimate = await attemptPrice(env, taskConfig(config, task), task);
        await run(
          env.DB,
          "UPDATE tasks SET cost = MAX(0, cost - ?) WHERE id = ?",
          estimate,
          task.id,
        );
        if (task.attempts <= MAX_AUTO_ATTEMPTS + 2)
          await requeue(env, task, "submission was interrupted, starting again");
        else
          await failTask(env, task, "Submission was interrupted. Retry this image.", task.output);
      }
      continue;
    }
    if (task.request_id.startsWith("google:")) {
      await finalizeGoogleFlex(env, batch, config, task);
      continue;
    }
    if (task.request_id.startsWith("fal:")) {
      await finalizeFal(env, batch, config, task);
      continue;
    }
    if (task.request_id.startsWith("hfm:")) {
      onHiggsfield.push(task);
      continue;
    }
    if (task.request_id.startsWith("queue:")) {
      // Handed to the queue; the consumer takes it over within seconds. Much longer means the
      // message was lost, so the image goes back to the queue without losing an attempt.
      if (age > QUEUE_TIMEOUT_MS) {
        await run(env.DB, "UPDATE tasks SET attempts = MAX(0, attempts - 1) WHERE id = ?", task.id);
        await requeue(env, task, "the queued generation never started, sending again");
      }
      continue;
    }
    if (task.request_id.startsWith("openai:") || task.request_id.startsWith("sync:")) {
      // Synchronous engine: the background job finalises the task itself; only guard against a lost isolate.
      if (age > OPENAI_TIMEOUT_MS)
        await failTask(
          env,
          task,
          "The OpenAI generation did not finish in time. Retry this image.",
          task.output,
        );
      continue;
    }
    if (!client) continue;
    let status;
    try {
      status = await client.status(task.request_id);
    } catch (e) {
      // A transient status error is retried on the next tick; a fatal one pauses the batch.
      if (isFatalEngineError(e)) await pauseBatch(env, batch.id, errorMessage(e));
      continue;
    }
    if (status.state === "pending") {
      if (age > ENGINE_TIMEOUT_MS)
        await failTask(
          env,
          task,
          "The engine did not finish in time. Retry this image.",
          task.output,
        );
      continue;
    }
    if (status.state === "failed") {
      if (
        isContentPolicyError(status.message) &&
        (await retryAfterRefusal(env, taskConfig(config, task), task, status.message))
      )
        continue;
      if (status.retryable && task.attempts < MAX_AUTO_ATTEMPTS)
        await requeue(env, task, status.message);
      else await failTask(env, task, status.message, task.output);
      continue;
    }
    // Claim the finalisation so a concurrent driver does not download and store the same image.
    const claimed = await run(
      env.DB,
      "UPDATE tasks SET status = 'finalizing', updated = ? WHERE id = ? AND status = 'processing' AND request_id = ?",
      now(),
      task.id,
      task.request_id,
    );
    if (!claimed) continue;
    try {
      await storeResult(env, batch, config, task, status.url);
    } catch (e) {
      // Put it back so the next tick retries the download; the engine result still exists.
      await run(
        env.DB,
        "UPDATE tasks SET status = 'processing', error = ?, updated = ? WHERE id = ? AND status = 'finalizing'",
        errorMessage(e, "Could not store the result."),
        now(),
        task.id,
      );
    }
  }
  if (onHiggsfield.length) await finalizeHfm(env, batch, config, onHiggsfield);
}

async function storeResult(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  url: string,
): Promise<void> {
  await storeResultBytes(env, batch, config, task, await downloadImage(url), url);
}

async function storeResultBytes(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  result: ImageBytes,
  url: string | null,
): Promise<void> {
  const ext = /jpe?g/i.test(result.mime) ? "jpg" : /webp/i.test(result.mime) ? "webp" : "png";
  const key = `${batch.owner}/${batch.id}/output/${task.id}/${uuid()}.${ext}`;
  await env.BUCKET.put(key, result.bytes, {
    httpMetadata: { contentType: result.mime || "image/png" },
  });
  // The review grid shows this size; making it now means the page never waits for it.
  await makeThumb(env, key, 480);
  // Save the image before the (slow) automatic review so an evicted isolate never loses a paid
  // result; the review then upgrades the status if it is still waiting for it.
  await run(
    env.DB,
    "UPDATE tasks SET status = 'review', output = ?, output_engine_url = ?, qa = ?, edit = NULL, edit_ref = NULL, recenter = 0, request_id = NULL, lease = NULL, leased_at = NULL, error = NULL, updated = ? WHERE id = ? AND status = 'finalizing'",
    key,
    url,
    JSON.stringify(manualQA("Automatic review still running. Check manually.")),
    now(),
    task.id,
  );

  const subject: ReviewSubject = isFootwear(config.mode)
    ? task.card === FLATLAY_CARD
      ? "shoes"
      : "shoes-worn"
    : task.card === FABRIC_CARD && !isBaby(config.mode)
      ? "fabric"
      : "garment";
  let qa: QA;
  // While Google's balance is empty its review cannot run either: the image waits for a person.
  const empty = await googleEmpty(env);
  const googleKey = empty ? null : (await resolveGoogleAuth(env)).auth;
  const openaiKey = googleKey ? null : (await resolveOpenAIKey(env)).key;
  if (googleKey || openaiKey) {
    try {
      const source = await first<SourceRow>(
        env.DB,
        "SELECT * FROM sources WHERE id = ?",
        task.source,
      );
      if (!source) throw new StudioError("Original unavailable for review.");
      const shoe = isFootwear(config.mode) ? await shoeOf(env, source) : null;
      const originals = shoe
        ? await Promise.all(shoe.keys.map((k) => objectBytes(env, k)))
        : [await sourceBytes(env, source)];
      // Studio cards must show the same face as card 1.
      let identity: ImageBytes | undefined;
      if (config.mode === "1" && task.card > 1 && task.card < FABRIC_CARD) {
        const firstCard = await first<{ output: string | null }>(
          env.DB,
          "SELECT output FROM tasks WHERE batch = ? AND source = ? AND card = 1",
          batch.id,
          task.source,
        );
        if (firstCard?.output) identity = await outputBytes(env, firstCard);
      }
      // A library model: the result must show the face of the profile's face sheet.
      const twin = await twinFor(env, config).catch(() => null);
      if (twin) identity = await objectBytes(env, twin.keys[0]);
      const job: ReviewJob = { originals, result, subject, identity, details: shoe?.details };
      try {
        qa = googleKey
          ? await reviewWithGoogle(googleKey, job)
          : await reviewWithOpenAI(openaiKey!, job);
      } catch (e) {
        if (googleKey && isCreditsDepleted(e)) await markGoogleEmpty(env, e);
        const oa = googleKey ? (await resolveOpenAIKey(env)).key : null;
        if (oa && googleUnavailable(e)) qa = await reviewWithOpenAI(oa, job);
        else throw e;
      }
    } catch (e) {
      qa = manualQA(`Automatic review unavailable (${errorMessage(e)}). Check manually.`);
    }
  } else {
    qa = empty
      ? manualQA("Automatic review is paused while Google's balance is empty. Check manually.")
      : manualQA();
  }

  const wantsCenter = centeringApplies(config, task.card);
  // An off-centre result is flagged for review, never regenerated on its own: each image is
  // generated once, and a second pass only happens when the team asks for a revision.

  const status = qa.automated
    ? qa.productConcern || qa.sameFace === false || (wantsCenter && !qa.centered)
      ? "review"
      : "ready"
    : "review";
  // Only while nobody approved or re-queued it in the meantime.
  await run(
    env.DB,
    "UPDATE tasks SET status = ?, qa = ?, updated = ? WHERE id = ? AND status = 'review' AND output = ?",
    status,
    JSON.stringify(qa),
    now(),
    task.id,
    key,
  );
  await logEvent(env, {
    kind: "engine.result",
    actor: "engine",
    batch: batch.id,
    task: task.id,
    source: task.source,
    skill: config.skill,
    mode: config.mode,
    data: {
      status,
      model: task.model || config.model,
      attempts: task.attempts,
      revision: !!task.edit,
      concern: qa.productConcern || (qa.sameFace === false ? "different face" : "") || "",
      centered: qa.centered,
    },
  });
}

async function failTask(
  env: Env,
  task: TaskRow,
  message: string,
  previousOutput: string | null,
): Promise<void> {
  // Any earlier result stays visible for review; only a task with nothing to show is marked failed.
  const status = previousOutput ? "review" : "failed";
  await run(
    env.DB,
    "UPDATE tasks SET status = ?, error = ?, edit = NULL, edit_ref = NULL, recenter = 0, request_id = NULL, lease = NULL, leased_at = NULL, updated = ? WHERE id = ? AND status IN ('processing','finalizing')",
    status,
    message.slice(0, 500),
    now(),
    task.id,
  );
  await logEvent(env, {
    kind: "engine.failed",
    actor: "engine",
    batch: task.batch,
    task: task.id,
    source: task.source,
    data: { error: message.slice(0, 300), model: task.model, attempts: task.attempts },
  });
}

/**
 * A generation attempt that threw: the engine produced nothing, so the recorded attempt cost is
 * refunded; a transient failure gets one automatic retry, anything else fails the task.
 */
async function settleFailedAttempt(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  e: unknown,
): Promise<void> {
  const refund = await attemptPrice(env, config, task);
  await run(env.DB, "UPDATE tasks SET cost = MAX(0, cost - ?) WHERE id = ?", refund, task.id);
  const message = errorMessage(e, "Generation failed.");
  console.error(
    `[attempt failed] ${task.id} attempt=${task.attempts} ${e instanceof Error ? e.name : ""} ${message.slice(0, 300)}`,
  );
  // The Higgsfield sign-in is gone: nothing is wrong with the image, so it stays queued and the
  // batch waits for an admin to sign in again.
  if (
    isHfmModel(config.model) &&
    e instanceof StudioError &&
    e.status === 428 &&
    !(await ownModelIsGoogle(env, batch, task))
  ) {
    await run(env.DB, "UPDATE tasks SET attempts = MAX(0, attempts - 1) WHERE id = ?", task.id);
    await requeue(env, task, message);
    await pauseBatch(env, batch.id, `${message} Then resume the batch.`);
    return;
  }
  // The Higgsfield account was standing in for an empty Google balance and could not take this
  // image (no credits, sign-in expired, an answer it did not expect, no prompt writer left): the
  // batch waits, as it did before there was a stand-in, and no image is failed over it.
  if (
    isHfmModel(config.model) &&
    (await ownModelIsGoogle(env, batch, task)) &&
    !isRateLimit(e) &&
    !isContentPolicyError(message) &&
    !(isTransientEngineError(e) && task.attempts < MAX_AUTO_ATTEMPTS)
  ) {
    await run(env.DB, "UPDATE tasks SET attempts = MAX(0, attempts - 1) WHERE id = ?", task.id);
    const reason = `Google's prepaid balance is empty, and the stand-in (the Higgsfield account) could not make this image: ${message.slice(0, 220)} Top up Google (aistudio.google.com, Billing), then resume the batch.`;
    await requeue(env, task, reason);
    await pauseBatch(env, batch.id, reason);
    return;
  }
  // Google's prepaid balance is empty: while the Higgsfield account is connected the image goes
  // there instead, the attempt is given back, and the batch keeps running.
  if (isCreditsDepleted(e) && isGoogleModel(config.model)) {
    await markGoogleEmpty(env, e);
    if (await videoConnected(env)) {
      await run(env.DB, "UPDATE tasks SET attempts = MAX(0, attempts - 1) WHERE id = ?", task.id);
      await requeue(env, task, STAND_IN_NOTE);
      return;
    }
  }
  // The engine an image was moved to after a refusal is not usable (disabled, or out of credits):
  // try the next one, and never pause the whole batch over it.
  if (task.model && (isModelUnavailable(message) || isCreditsDepleted(e))) {
    const next = await contentFallbackModel(env, config.model, [task.model]);
    if (next) {
      await run(env.DB, "UPDATE tasks SET model = ? WHERE id = ?", next, task.id);
      await requeue(env, task, `${task.model} is not available; trying ${next}. ${message}`);
    } else {
      await run(env.DB, "UPDATE tasks SET model = NULL WHERE id = ?", task.id);
      await failTask(
        env,
        task,
        `No other connected engine accepts this photo. Last engine (${task.model}): ${message}`,
        task.output,
      );
    }
    return;
  }
  if (isCreditsDepleted(e)) {
    await requeue(env, task, creditsMessage(e));
    await pauseBatch(env, batch.id, creditsMessage(e));
    return;
  }
  if (isContentPolicyError(message) && (await retryAfterRefusal(env, config, task, message)))
    return;
  // A vendor rate limit is not the image's fault: wait as asked (at least 15 s), keep the image
  // queued and give the attempt back, so a throttled project never fails images one by one.
  if (isRateLimit(e)) {
    console.error("[rate limit]", message.slice(0, 400));
    const wait = Math.max(15_000, retryAfterMs(e));
    enginePausedUntil = Math.max(enginePausedUntil, now() + wait);
    if (isGoogleModel(task.model || config.model)) await narrowVertex(env);
    await run(env.DB, "UPDATE tasks SET attempts = MAX(0, attempts - 1) WHERE id = ?", task.id);
    await requeue(env, task, `Engine rate limited; retrying in ${Math.round(wait / 1000)} s.`);
    return;
  }
  if (isTransientEngineError(e) && task.attempts < MAX_AUTO_ATTEMPTS)
    await requeue(env, task, message);
  else await failTask(env, task, message, task.output);
  if (isFatalEngineError(e)) await pauseBatch(env, batch.id, message);
}

let enginePausedUntil = 0; // after a vendor rate limit, no image is submitted before this time (per isolate)
/** After a Vertex rate limit the width is halved for this long (shared through a setting, since
 * the queue consumers and the cron run in different isolates). */
const VERTEX_THROTTLE_MS = 2 * 60 * 1000;
const VERTEX_THROTTLED_UNTIL = "vertex_throttled_until";

async function narrowVertex(env: Env): Promise<void> {
  await setSetting(env, VERTEX_THROTTLED_UNTIL, String(now() + VERTEX_THROTTLE_MS));
}

/**
 * Google answered "prepaid balance empty". Remembered for ten minutes (a setting, since the queue
 * consumers and the cron run in different isolates); after that Google is tried again, so the
 * studio goes back to it on its own once the balance is topped up.
 */
const GOOGLE_EMPTY = "google_empty";
const GOOGLE_EMPTY_MS = 10 * 60 * 1000;
const STAND_IN_NOTE =
  "Google's prepaid balance is empty; this image is being made on the Higgsfield account instead.";

interface GoogleEmpty {
  until: number;
  since: number;
  message: string;
}

async function readGoogleEmpty(env: Env): Promise<GoogleEmpty | null> {
  try {
    const v = JSON.parse((await getSetting(env, GOOGLE_EMPTY)) || "null") as GoogleEmpty | null;
    return v && typeof v.until === "number" ? v : null;
  } catch {
    return null;
  }
}

export async function googleEmpty(env: Env): Promise<GoogleEmpty | null> {
  const v = await readGoogleEmpty(env);
  return v && now() < v.until ? v : null;
}

/** Called when Google's key is saved again: the next image goes straight back to Google. */
export async function clearGoogleEmpty(env: Env): Promise<void> {
  await deleteSetting(env, GOOGLE_EMPTY);
}

export async function markGoogleEmpty(env: Env, e: unknown): Promise<void> {
  const previous = await readGoogleEmpty(env);
  // Several images hit the empty balance in the same second: one of them records it.
  if (previous && previous.until - now() > GOOGLE_EMPTY_MS - 60_000) return;
  const fresh = !previous || now() > previous.until + 30 * 60 * 1000;
  await setSetting(
    env,
    GOOGLE_EMPTY,
    JSON.stringify({
      until: now() + GOOGLE_EMPTY_MS,
      since: fresh ? now() : previous!.since,
      // Worded so that every later check reads it as an empty balance, whichever call found it.
      message: `Google credits are used up. ${errorMessage(e).slice(0, 240)}`,
    } satisfies GoogleEmpty),
  );
  if (!fresh) return;
  const standIn = await videoConnected(env);
  console.log(`[google empty] ${errorMessage(e).slice(0, 200)}; stand-in=${standIn}`);
  if (standIn)
    await notify(
      env,
      "Google's balance is empty",
      "Batches keep running: images are made on the Higgsfield account (Nano Banana Pro, then Seedream 5.5) until Google is topped up (aistudio.google.com, Billing). The studio goes back to Google on its own within ten minutes of the top-up.",
    );
}

/** The batch (or the Google model a refusal moved this image to) is Google's own. */
async function ownModelIsGoogle(env: Env, batch: BatchRow, task: TaskRow): Promise<boolean> {
  if (task.model) return isGoogleModel(task.model);
  const own = (JSON.parse(batch.config) as Config).model || (await resolveEngineModel(env));
  return isGoogleModel(own);
}

/** Google batches run on the Higgsfield account: Google is empty and that account is connected. */
async function standInActive(env: Env): Promise<boolean> {
  return !!(await googleEmpty(env)) && (await videoConnected(env));
}

/**
 * The config an image runs with right now: its own engine after a refusal, and the Higgsfield
 * stand-in for a Google model while Google's balance is empty. `attempts` is the count before
 * this attempt was claimed.
 */
export async function effectiveConfig(
  env: Env,
  config: Config,
  task: TaskRow,
  attempts = task.attempts,
): Promise<Config> {
  const cfg = taskConfig(config, task);
  if (isGoogleModel(cfg.model) && (await standInActive(env)))
    return { ...cfg, model: standInModel(attempts), economy: false };
  return cfg;
}

/**
 * Vertex runs at full width until Google throttles it, then at half width for a couple of
 * minutes. With the queue every image has its own invocation, so the width is the quota's; without
 * it the isolate's six connections cap it.
 */
async function googleParallel(env: Env, vertex: boolean): Promise<number> {
  const full = !fansOut(env) ? concurrency(env) : vertex ? vertexWidth(env) : googleWidth(env);
  const until = Number((await getSetting(env, VERTEX_THROTTLED_UNTIL)) ?? 0);
  return now() < until ? Math.max(3, Math.floor(full / 2)) : full;
}

async function requeue(env: Env, task: TaskRow, message: string): Promise<void> {
  await run(
    env.DB,
    "UPDATE tasks SET status = 'queued', error = ?, request_id = NULL, lease = NULL, leased_at = NULL, updated = ? WHERE id = ? AND status = 'processing'",
    `Retrying: ${message}`.slice(0, 500),
    now(),
    task.id,
  );
}

export async function pauseBatch(env: Env, batchId: string, reason: string | null): Promise<void> {
  const changed = await run(
    env.DB,
    "UPDATE batches SET state = 'paused', last_error = ?, updated = ? WHERE id = ? AND state != 'paused'",
    reason ? reason.slice(0, 500) : null,
    now(),
    batchId,
  );
  if (changed && reason) {
    const row = await first<{ name: string }>(
      env.DB,
      "SELECT name FROM batches WHERE id = ?",
      batchId,
    );
    await notify(env, `Batch paused: ${row?.name ?? batchId}`, reason);
  }
}

/** Tasks that may start now: card 1 and the fabric card always; cards 2-5 once card 1 has a result. */
async function eligibleQueued(
  env: Env,
  batch: BatchRow,
  config: Config,
  limit: number,
): Promise<TaskRow[]> {
  const queued = await all<TaskRow & { source_name: string }>(
    env.DB,
    "SELECT t.*, s.name AS source_name FROM tasks t JOIN sources s ON s.id = t.source WHERE t.batch = ? AND t.status = 'queued' ORDER BY s.name, t.card",
    batch.id,
  );
  // The highest shot (_02 before _01) leads every set; the others follow its scene and light.
  if (SKILL_MODES.has(config.mode)) return setAwareQueue(env, batch, queued, limit, true);
  if (isBaby(config.mode)) {
    // Baby 1 of a pack goes first and the others wait to follow it. When it fails, the next one leads.
    const packs = await packTasks(env, batch, config);
    const waits = new Set<string>();
    for (const pack of packs.values()) {
      if (pack.some((t) => !!t.output)) continue;
      const lead = pack.findIndex((t) => t.status !== "failed");
      for (const t of pack.slice(lead + 1)) waits.add(t.id);
    }
    return queued.filter((t) => !waits.has(t.id)).slice(0, limit);
  }
  if (config.mode !== "1") return queued.slice(0, limit);
  const out: TaskRow[] = [];
  for (const t of queued) {
    if (t.card === 1 || t.card === FABRIC_CARD) {
      out.push(t);
    } else {
      const firstCard = await first<{ status: string; output: string | null }>(
        env.DB,
        "SELECT status, output FROM tasks WHERE batch = ? AND source = ? AND card = 1",
        batch.id,
        t.source,
      );
      const ready = (r: { status: string; output: string | null } | null) =>
        !!r?.output && !["processing", "finalizing", "queued"].includes(r.status);
      if (!ready(firstCard)) continue;
      if (t.card > 2) {
        const studioCard = await first<{ status: string; output: string | null }>(
          env.DB,
          "SELECT status, output FROM tasks WHERE batch = ? AND source = ? AND card = 2",
          batch.id,
          t.source,
        );
        if (!ready(studioCard)) continue;
      }
      out.push(t);
    }
    if (out.length >= limit) break;
  }
  return out;
}

async function submitNext(
  env: Env,
  batch: BatchRow,
  config: Config,
  { background, deferSync }: DriveOptions,
): Promise<void> {
  const openai = isOpenAIModel(config.model);
  const google = isGoogleModel(config.model);
  const fal = isFalModel(config.model);
  const hfm = isHfmModel(config.model);
  const sync = openai || (google && !config.economy);
  // Without the queue a synchronous engine holds this request open, so HTTP drivers leave it to
  // the cron; with the queue the submission is a message and any driver may send it.
  if (sync && deferSync && !fansOut(env)) return;
  if (fal) {
    if (!(await resolveFalKey(env)).key) {
      await pauseBatch(
        env,
        batch.id,
        "fal.ai is not connected. Add the API key in Connection and resume.",
      );
      return;
    }
  } else if (openai) {
    if (!(await resolveOpenAIKey(env)).key) {
      await pauseBatch(
        env,
        batch.id,
        "OpenAI is not connected. Add the API key in Connection and resume.",
      );
      return;
    }
  } else if (google) {
    if (!(await resolveGoogleAuth(env)).auth) {
      await pauseBatch(
        env,
        batch.id,
        "Google is not connected. Add the AI Studio key or the Google Cloud service account in Connection and resume.",
      );
      return;
    }
  } else if (hfm) {
    if (!(await videoConnected(env))) {
      await pauseBatch(
        env,
        batch.id,
        "The Higgsfield account is not connected. Connect it on the Video page and resume.",
      );
      return;
    }
  } else if (!(await engineConfigured(env))) {
    await pauseBatch(
      env,
      batch.id,
      "Higgsfield is not connected. Add the API key in Connection and resume.",
    );
    return;
  }
  if (now() < enginePausedUntil) return; // a vendor asked us to wait
  const vertexActive = google ? !!(await resolveGoogleAuth(env)).vertex : false;
  // Google's limits are per project, so with the queue the width is shared by every running batch
  // (ten people at once share it; one person alone gets all of it). Other engines are capped per batch.
  const shared = google && fansOut(env);
  const processing = await first<{ n: number }>(
    env.DB,
    shared
      ? "SELECT COUNT(*) AS n FROM tasks WHERE status IN ('processing','finalizing') AND (request_id IS NULL OR request_id LIKE 'queue:%' OR request_id LIKE 'sync:%')"
      : "SELECT COUNT(*) AS n FROM tasks WHERE batch = ? AND status IN ('processing','finalizing')",
    ...(shared ? [] : [batch.id]),
  );
  // Synchronous engines hold a connection per image, so they are capped; fal.ai queues on its side.
  const slots =
    (fal
      ? FAL_PARALLEL
      : hfm
        ? HFM_PARALLEL
        : google
          ? await googleParallel(env, vertexActive)
          : concurrency(env)) - (processing?.n ?? 0);
  if (slots <= 0) return;
  // Prompts are written ahead of submission: every set leader first, then the followers whose
  // leader already has a prompt, so a follower only waits for the leader's image, not its text.
  // Without the queue the briefs are written ahead here (a few at a time, inside this invocation);
  // with it, every consumer writes the brief for its own image, so nothing waits on the builder.
  if (SKILL_MODES.has(config.mode) && !fansOut(env))
    await prepareBriefs(env, batch, config, await briefPool(env, batch));
  let candidates = await eligibleQueued(env, batch, config, slots);
  if (SKILL_MODES.has(config.mode) && !fansOut(env))
    candidates = candidates.filter((t) => !!t.brief);
  const client =
    openai || google || fal || hfm ? null : await makeClient(env, undefined, config.model);
  let hfmRoom: number | null = null;

  for (const task of candidates) {
    // An image moved to another engine after a refusal runs on that engine, with that engine's
    // rules; a Google image runs on the Higgsfield account while Google's balance is empty.
    const cfg = await effectiveConfig(env, config, task);
    const tHfm = isHfmModel(cfg.model);
    if (tHfm) {
      // The Higgsfield account takes a few images at a time, whichever batch they come from.
      // Images still on their way there (claimed or queued) count too.
      if (hfmRoom === null) {
        const busy = await first<{ n: number }>(
          env.DB,
          "SELECT COUNT(*) AS n FROM tasks WHERE status IN ('processing','finalizing') AND (request_id IS NULL OR request_id LIKE 'queue:%' OR request_id LIKE 'hfm:%')",
        );
        hfmRoom = HFM_PARALLEL - (busy?.n ?? 0);
      }
      if (hfmRoom <= 0) continue;
      hfmRoom--;
    }
    const tFal = isFalModel(cfg.model);
    const tGoogle = isGoogleModel(cfg.model);
    const tOpenai = isOpenAIModel(cfg.model);
    // Economy (Flex, background) exists on the AI Studio path only; Vertex always runs synchronously.
    const economy = !!cfg.economy && !vertexActive;
    const syncEngine = tOpenai || (tGoogle && !economy);
    if (deferSync && syncEngine && !fansOut(env)) continue;
    const token = uuid();
    const claimed = await run(
      env.DB,
      "UPDATE tasks SET status = 'processing', lease = ?, leased_at = ?, request_id = NULL, attempts = attempts + 1, error = 'Submitting to the engine…', updated = ? WHERE id = ? AND status = 'queued'",
      token,
      now(),
      now(),
      task.id,
    );
    if (!claimed) continue;
    const attemptCost = await attemptPrice(env, cfg, task);
    await run(env.DB, "UPDATE tasks SET cost = cost + ? WHERE id = ?", attemptCost, task.id);
    try {
      const requestId = tFal
        ? await submitFalTask(env, batch, cfg, task)
        : tHfm
          ? fansOut(env)
            ? await enqueueImage(env, batch, task, token)
            : await submitHfmTask(env, batch, cfg, task)
          : tGoogle && economy
          ? await submitGoogleBackgroundTask(env, batch, cfg, task)
          : syncEngine && fansOut(env)
            ? await enqueueImage(env, batch, task, token)
            : tOpenai || tGoogle
              ? await submitOpenAITask(env, batch, cfg, task, token, background)
              : await submitTask(
                  env,
                  client ?? (await makeClient(env, undefined, cfg.model)),
                  batch,
                  cfg,
                  task,
                );
      await run(
        env.DB,
        "UPDATE tasks SET request_id = ?, updated = ? WHERE id = ? AND lease = ?",
        requestId,
        now(),
        task.id,
        token,
      );
    } catch (e) {
      await settleFailedAttempt(
        env,
        batch,
        cfg,
        { ...task, status: "processing", attempts: task.attempts + 1 },
        e,
      );
      if (isFatalEngineError(e)) return;
    }
  }
}

/** The batch config with the image's own engine when a refusal moved it to another one. */
function taskConfig(config: Config, task: TaskRow): Config {
  return task.model ? { ...config, model: task.model } : config;
}

/** Models the Connection dialog found disabled on their vendor (the cached model list). */
async function disabledModels(env: Env): Promise<Set<string>> {
  try {
    const cached = await getSetting(env, "engine_models_cache");
    if (!cached) return new Set();
    const parsed = JSON.parse(cached) as { models?: { slug: string; enabled?: boolean }[] };
    return new Set((parsed.models ?? []).filter((m) => m.enabled === false).map((m) => m.slug));
  } catch {
    return new Set();
  }
}

function vendorOf(model: string | undefined | null): string {
  return isFalModel(model)
    ? "fal"
    : isHfmModel(model)
      ? "hfm"
      : isOpenAIModel(model)
      ? "openai"
      : isGoogleModel(model)
        ? "google"
        : "higgsfield";
}

/**
 * Another connected engine for a photo a content checker refused: the same model through another
 * vendor first, then the rest. Vendors already tried (and models the Connection dialog found
 * disabled) are skipped. Null when nothing else is connected.
 */
async function contentFallbackModel(
  env: Env,
  current: string | undefined,
  tried: (string | undefined | null)[] = [],
): Promise<string | null> {
  const disabled = await disabledModels(env);
  const triedModels = new Set([current, ...tried].filter(Boolean) as string[]);
  // On Google, another Nano Banana generation on the same account comes first: one model's
  // checker often refuses a photo the other accepts, and it costs no other vendor's credits.
  if (isGoogleModel(current) && (await resolveGoogleAuth(env)).auth) {
    const sibling = ["gemini-3.1-flash-image", "gemini-2.5-flash-image", "gemini-3-pro-image"].find(
      (m) => !triedModels.has(m) && !disabled.has(m),
    );
    if (sibling) return sibling;
  }
  const candidates: string[] = [];
  if (await engineConfigured(env)) candidates.push("nano-banana-pro");
  if ((await resolveGoogleAuth(env)).auth) candidates.push("gemini-3-pro-image");
  if ((await resolveFalKey(env)).key) candidates.push(FAL_MODELS[0].slug);
  if ((await resolveOpenAIKey(env)).key) candidates.push("gpt-image-1");
  const used = new Set([...triedModels].map((m) => vendorOf(m)));
  return candidates.find((m) => !used.has(vendorOf(m)) && !disabled.has(m)) ?? null;
}

/** The vendor says this model is not available on the account (disabled, unknown, no access). */
function isModelUnavailable(message: string): boolean {
  return /disabled on your|does not exist on|model_disabled|model_not_found|not available (to|on) this/i.test(
    message,
  );
}

/**
 * A content checker refused the image: move it to another engine once, else send it once more
 * with the short plain prompt, else fail it. True when a retry was queued.
 */
async function retryAfterRefusal(
  env: Env,
  config: Config,
  task: TaskRow,
  message: string,
): Promise<boolean> {
  if (task.attempts > MAX_AUTO_ATTEMPTS + 1) return false;
  // Only the Backdrop colour approach moves a refused photo to another model: the other
  // approaches depend on the engine chosen for the batch (skills, faces, mood boards).
  const canMove =
    config.mode === "6" &&
    (!task.model || (isGoogleModel(task.model) && isGoogleModel(config.model)));
  if (canMove) {
    const fallback = await contentFallbackModel(env, config.model, [task.model]);
    if (fallback) {
      const from = task.model ?? config.model ?? "the batch engine";
      await run(env.DB, "UPDATE tasks SET model = ? WHERE id = ?", fallback, task.id);
      await logEvent(env, {
        kind: "engine.moved",
        actor: "engine",
        batch: task.batch,
        task: task.id,
        source: task.source,
        mode: config.mode,
        data: { from, to: fallback, reason: message.slice(0, 200) },
      });
      console.log(`[refused] task ${task.id}: ${from} refused the photo, moving to ${fallback}`);
      await requeue(
        env,
        task,
        `the content checker refused this photo on ${from}; trying ${fallback}. ${message}`,
      );
      return true;
    }
  }
  if (!/content check/i.test(task.error ?? "")) {
    await requeue(
      env,
      task,
      `the content check refused the full prompt; trying a short plain one. ${message}`,
    );
    return true;
  }
  return false;
}

/** Upload the inference reference once per source and cache the engine URL. */
async function sourceEngineUrl(
  env: Env,
  client: HiggsfieldClient,
  source: SourceRow,
): Promise<string> {
  if (source.engine_url) return source.engine_url;
  const obj =
    (await env.BUCKET.get(source.reference_key || source.key)) ??
    (await env.BUCKET.get(source.key));
  if (!obj) throw new StudioError("Original unavailable.", 404);
  const url = await client.upload(
    await obj.arrayBuffer(),
    obj.httpMetadata?.contentType || source.mime,
  );
  await run(env.DB, "UPDATE sources SET engine_url = ? WHERE id = ?", url, source.id);
  return url;
}

async function identityEngineUrl(
  env: Env,
  client: HiggsfieldClient,
  owner: string,
  identityId: string,
): Promise<string> {
  const row = await first<{ id: string; key: string; engine_url: string | null }>(
    env.DB,
    "SELECT id, key, engine_url FROM identities WHERE id = ? AND owner = ?",
    identityId,
    owner,
  );
  if (!row) throw new StudioError("Identity reference unavailable.", 404);
  if (row.engine_url) return row.engine_url;
  const obj = await env.BUCKET.get(row.key);
  if (!obj) throw new StudioError("Identity reference unavailable.", 404);
  const url = await client.upload(
    await obj.arrayBuffer(),
    obj.httpMetadata?.contentType || "image/jpeg",
  );
  await run(env.DB, "UPDATE identities SET engine_url = ? WHERE id = ?", url, row.id);
  return url;
}

/** Latest stored result as an engine URL: the cached CDN URL, or a fresh upload from R2. */
async function outputEngineUrl(
  env: Env,
  client: HiggsfieldClient,
  task: Pick<TaskRow, "id" | "output" | "output_engine_url">,
): Promise<string> {
  if (task.output_engine_url) return task.output_engine_url;
  if (!task.output) throw new StudioError("Result unavailable.", 404);
  const obj = await env.BUCKET.get(task.output);
  if (!obj) throw new StudioError("Result unavailable.", 404);
  const url = await client.upload(
    await obj.arrayBuffer(),
    obj.httpMetadata?.contentType || "image/png",
  );
  await run(env.DB, "UPDATE tasks SET output_engine_url = ? WHERE id = ?", url, task.id);
  return url;
}

/** Runs the prompt-builder skill once per card and stores the brief; revisions and retries reuse it. */
async function ensureBrief(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  source: SourceRow,
): Promise<EditorialBrief> {
  if (task.brief) {
    const cached = JSON.parse(task.brief) as EditorialBrief;
    // A mood photo removed from the library since the brief was written is not used again:
    // the brief is rebuilt with a photo that still exists.
    if (!cached.mood || (await referenceExists(env, cached.mood))) return cached;
    console.log(
      `[missing reference] task ${task.id}: mood ${cached.mood} removed, rebuilding brief`,
    );
  }
  const image = await sourceBytes(env, source);
  // Zaid creative direction: the photo's own skill, else the batch's, else Zaid's own mood board.
  const skillId =
    config.mode === "7"
      ? source.skill || config.skill || "zaid"
      : source.skill || config.skill || "editorial";
  // Step 0, before any skill text is read: what does the upload actually show? Checked once per
  // upload with a tiny dedicated vision call and stored, so every card and retry uses the same fact.
  const check = await uploadFraming(env, source, image, FINE_FRAMING_SKILLS.has(skillId));
  const siblings = await all<{ card: number; brief: string | null }>(
    env.DB,
    "SELECT card, brief FROM tasks WHERE batch = ? AND source = ? AND id != ? AND brief IS NOT NULL ORDER BY card",
    batch.id,
    task.source,
    task.id,
  );
  const used = siblings.map((t) => {
    const b = JSON.parse(t.brief!) as EditorialBrief;
    return { scene: b.scene, pose: b.pose };
  });
  // Scenes from the owner's other recent batches, so every new batch does not open on the same street.
  const recentRows = await all<{ brief: string }>(
    env.DB,
    "SELECT t.brief FROM tasks t JOIN batches b ON b.id = t.batch WHERE b.owner = ? AND t.batch != ? AND t.brief IS NOT NULL ORDER BY t.updated DESC LIMIT 12",
    batch.owner,
    batch.id,
  );
  // Every mood photo already used in this batch (all products), newest first, then the owner's
  // last few hundred images from other batches, so a reference photo is not picked twice while
  // unused ones remain.
  const batchMoods = await all<{ mood: string }>(
    env.DB,
    "SELECT json_extract(brief, '$.mood') AS mood FROM tasks WHERE batch = ? AND id != ? AND brief IS NOT NULL AND json_extract(brief, '$.mood') IS NOT NULL ORDER BY updated DESC",
    batch.id,
    task.id,
  );
  const pastMoods = await all<{ mood: string }>(
    env.DB,
    "SELECT json_extract(t.brief, '$.mood') AS mood FROM tasks t JOIN batches b ON b.id = t.batch WHERE b.owner = ? AND t.batch != ? AND t.brief IS NOT NULL AND json_extract(t.brief, '$.mood') IS NOT NULL ORDER BY t.updated DESC LIMIT 300",
    batch.owner,
    batch.id,
  );
  const recentBriefs = recentRows.map((r) => JSON.parse(r.brief) as EditorialBrief);
  const recent = recentBriefs.map((b) => b.scene).filter(Boolean);
  const library = await all<{ id: string }>(
    env.DB,
    "SELECT id FROM refs WHERE skill = ? ORDER BY created",
    skillId,
  );
  const usedReferences = [...batchMoods, ...pastMoods].map((r) => r.mood).filter(Boolean);
  const req: EditorialRequest = {
    image,
    run: task.card,
    recent,
    skill: skillId,
    skillDef: skillId === "zaid" ? undefined : await resolveSkill(env, skillId),
    zaid: config.mode === "7",
    references: (config.mode === "7" ? tickedOnly(library, config.refs) : library).map((r) => r.id),
    usedReferences,
    direction: config.mode === "7" ? config.prompt : undefined,
    rules: config.mode === "7" ? await directionRules(env) : undefined,
    market: config.market || "auto",
    preference: config.mode === "7" ? "" : config.prompt,
    aspectRatio: config.ratio,
    used,
    newModel: config.mode === "8",
    twin: usesTwin(config) ? { hair: hairText(config.twinHair) } : undefined,
    uploadFraming: framingForSkill(check.framing, skillId),
    memory: await activeMemoryLines(env, skillId),
    visibleGarments: check.garments,
    handsInPockets: check.handsInPockets,
    backView: check.backView,
  };
  // A saved look leads instead of the reference photos: same scene, pose and light, no mood photo.
  // A reference photo chosen for this image comes before both.
  const chosen = config.mode === "7" ? await chosenReference(env, source, task.card) : null;
  const look =
    config.look && !chosen
      ? await first<{
          name: string;
          prompt: string;
          negative: string;
          scene: string;
          pose: string;
          light: string;
        }>(
          env.DB,
          "SELECT name, prompt, negative, scene, pose, light FROM looks WHERE id = ?",
          config.look,
        )
      : null;
  if (look) req.look = look;
  // Draw the scene here so the mood photo attached to the builder is the one the text names.
  const leader = await setLeader(env, batch, task, source);
  const leaderBrief = leader ? (JSON.parse(leader.brief) as EditorialBrief) : null;
  const leaderMood =
    leaderBrief?.mood && (await referenceExists(env, leaderBrief.mood))
      ? leaderBrief.mood
      : undefined;
  const plan = leaderBrief
    ? { scene: leaderBrief.scene || null, mood: leaderMood }
    : chosen
      ? { scene: null, mood: chosen.id }
      : look
        ? { scene: look.scene || null }
        : planRun(req);
  req.scene = plan.scene;
  if (plan.mood) {
    req.reference = plan.mood;
    req.extraImages = [await referenceBytes(env, plan.mood)];
  }
  if (leader && leaderBrief) {
    // The prompt builder gets the sibling's scene, light and pose as text only. Inlining the 2K
    // sibling image (base64, several copies) with several prompts in flight exhausted the Worker's
    // memory and silently killed the request. The image engine still receives the sibling image.
    req.set = {
      scene: leaderBrief.scene,
      light: leaderBrief.light,
      pose: leaderBrief.pose,
      hasImage: false,
    };
  }
  // The builder follows the image engine's vendor when possible (OpenAI model -> OpenAI builder),
  // so one key is enough and errors come from a single provider.
  const google = (await resolveGoogleAuth(env)).auth;
  const openai = (await resolveOpenAIKey(env)).key;
  if (!google && !openai)
    throw new StudioError(
      "The editorial prompt builder needs a Google or OpenAI key in Connection.",
      428,
      true,
    );
  const preferOpenAI = isOpenAIModel(config.model) ? !!openai : !google;
  const build = async (): Promise<EditorialBrief> => {
    if (preferOpenAI) {
      try {
        return await buildBriefWithOpenAI(openai!, req);
      } catch (e) {
        // OpenAI throttled, or its key rejected: Google writes this prompt instead of the batch waiting.
        if (google && (isRateLimit(e) || isBadKey(e))) {
          console.log(
            `[builder] OpenAI unavailable, using Google: ${errorMessage(e).slice(0, 160)}`,
          );
          return buildBriefWithGoogle(google, req);
        }
        throw e;
      }
    }
    // Google's balance is known to be empty: go straight to the stand-ins instead of asking it again.
    const known = await googleEmpty(env);
    if (known) return standInBrief(new StudioError(known.message, 502));
    try {
      return await buildBriefWithGoogle(google!, req);
    } catch (e) {
      if (isCreditsDepleted(e)) await markGoogleEmpty(env, e);
      // Every Google text model blocked this photo's prompt request: OpenAI writes it when it can;
      // if it cannot (no key credit, its own refusal), Google's verdict stands.
      if (openai && isContentPolicyError(errorMessage(e))) {
        try {
          return await buildBriefWithOpenAI(openai, req);
        } catch (e2) {
          console.error(`[builder] OpenAI stand-in failed: ${errorMessage(e2).slice(0, 160)}`);
          throw e;
        }
      }
      // Gemini refuses some Cloudflare regions, a drained prepaid balance, or throttles the key;
      // another vendor takes over for this prompt.
      if (googleUnavailable(e) || isRateLimit(e)) return standInBrief(e);
      throw e;
    }
  };
  /**
   * Google cannot write this prompt (`cause`): OpenAI writes it when it can, then Claude when
   * Google is out of reach altogether. When nobody can, Google's own error is the verdict.
   */
  const standInBrief = async (cause: unknown): Promise<EditorialBrief> => {
    const claude = googleUnavailable(cause) ? (await resolveAnthropicKey(env)).key : null;
    if (openai) {
      console.log(
        `[builder] Google unavailable, using OpenAI: ${errorMessage(cause).slice(0, 160)}`,
      );
      try {
        return await buildBriefWithOpenAI(openai, req);
      } catch (e2) {
        // A rejected OpenAI key is not this image's fault: keep Google's own verdict (a rate
        // limit waits and retries) instead of failing the image on the stand-in's error.
        if (isBadKey(e2)) {
          console.error(`[builder] OpenAI key rejected: ${errorMessage(e2).slice(0, 160)}`);
          if (!claude) throw cause;
        } else if (!claude) throw e2;
        else console.error(`[builder] OpenAI stand-in failed: ${errorMessage(e2).slice(0, 160)}`);
      }
    }
    if (claude) {
      console.log(`[builder] Google unavailable, using Claude: ${errorMessage(cause).slice(0, 160)}`);
      try {
        return await buildBriefWithClaude(claude, req);
      } catch (e3) {
        console.error(`[builder] Claude stand-in failed: ${errorMessage(e3).slice(0, 160)}`);
      }
    }
    throw cause;
  };
  let brief = await build();
  // Zaid creative direction: a short draft gets one more attempt with the shortfall spelled out.
  // Children keep the standard length: long body-and-skin description is what content checkers refuse.
  if (
    config.mode === "7" &&
    !isChildSubject(brief.subject, config.skill) &&
    wordCount(brief.prompt) < ZAID_MIN_WORDS
  ) {
    const words = wordCount(brief.prompt);
    console.log(`[short prompt] task ${task.id}: ${words} words, rebuilding`);
    req.expand = `YOUR PREVIOUS DRAFT WAS REJECTED: it was ${words} words, below the mandatory minimum of ${ZAID_MIN_WORDS}. Write it again, same facts and the same scene, ${ZAID_MIN_WORDS}-${ZAID_MAX_WORDS} words: expand every section with more concrete, specific sentences (each background element and its material, where the light lands on each one, every garment detail, the pose joint by joint). Do not pad with repetition.`;
    const longer = await build();
    if (wordCount(longer.prompt) > words) brief = longer;
  }
  if (plan.mood) brief.mood = plan.mood;
  if (leader) brief.setOf = leader.id;
  // The verified crop is binding: the builder's own reading never replaces it.
  brief.framing = framingForSkill(check.framing, skillId);
  await run(env.DB, "UPDATE tasks SET brief = ? WHERE id = ?", JSON.stringify(brief), task.id);
  // The row in hand carries it too: the prompt assembly that follows in the same invocation asks
  // for the brief again, and must not pay for (and wait on) a second build.
  task.brief = JSON.stringify(brief);
  return brief;
}

/**
 * Queued tasks whose prompt is not written yet, in writing order: every set leader (the highest
 * shot of each product), then the followers whose leader already has a prompt.
 */
async function briefPool(env: Env, batch: BatchRow): Promise<TaskRow[]> {
  const rows = await all<TaskRow & { source_name: string; has_brief: number }>(
    env.DB,
    "SELECT t.*, s.name AS source_name, (t.brief IS NOT NULL) AS has_brief FROM tasks t JOIN sources s ON s.id = t.source WHERE t.batch = ? ORDER BY s.name, t.card",
    batch.id,
  );
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${productKey(r.source_name)}#${r.card}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const leaders: TaskRow[] = [];
  const followers: TaskRow[] = [];
  for (const g of groups.values()) {
    const leader = [...g].sort((a, b) => shotNumber(b.source_name) - shotNumber(a.source_name))[0];
    const groupHasBrief = g.some((r) => r.has_brief);
    for (const r of g) {
      if (r.status !== "queued" || r.has_brief) continue;
      if (r.id === leader.id || g.length === 1) leaders.push(r);
      else if (groupHasBrief) followers.push(r);
    }
  }
  return [...leaders, ...followers];
}

/**
 * Skill campaigns: write the prompts for queued images first, a few at a time, before anything is
 * submitted. Each prompt is a 20-40 s vision call; keeping it out of the submission step means a
 * tick never holds a prompt and a generation in one go, and a lost tick costs nothing already written.
 * Returns the candidates that have a prompt now; the rest wait for the next tick.
 */
let builderPausedUntil = 0; // after a vendor rate limit, no prompt is written before this time (per isolate)

async function prepareBriefs(
  env: Env,
  batch: BatchRow,
  config: Config,
  candidates: TaskRow[],
): Promise<TaskRow[]> {
  const needs = candidates.filter((t) => !t.brief);
  if (!needs.length) return candidates;
  const ready = new Set(candidates.filter((t) => !!t.brief).map((t) => t.id));
  if (now() < builderPausedUntil) return candidates.filter((t) => ready.has(t.id));
  // Several invocations (the held tick, the cron) run at once: each claims tasks up to a shared cap.
  const inFlight = await first<{ n: number }>(
    env.DB,
    "SELECT COUNT(*) AS n FROM tasks WHERE batch = ? AND status = 'queued' AND brief IS NULL AND error = ? AND updated > ?",
    batch.id,
    WRITING,
    now() - WRITING_STALE_MS,
  );
  const room = BUILDER_PARALLEL - (inFlight?.n ?? 0);
  if (room <= 0) return candidates.filter((t) => ready.has(t.id));
  const claimed: TaskRow[] = [];
  for (const task of needs) {
    if (claimed.length >= room) break;
    const ok = await run(
      env.DB,
      "UPDATE tasks SET error = ?, updated = ? WHERE id = ? AND status = 'queued' AND brief IS NULL AND (error IS NULL OR error != ? OR updated < ?)",
      WRITING,
      now(),
      task.id,
      WRITING,
      now() - WRITING_STALE_MS,
    );
    if (ok) claimed.push(task);
  }
  await Promise.allSettled(
    claimed.map(async (task) => {
      const source = await first<SourceRow>(
        env.DB,
        "SELECT * FROM sources WHERE id = ?",
        task.source,
      );
      if (!source) return;
      try {
        await ensureBrief(env, batch, config, task, source);
        ready.add(task.id);
        await run(
          env.DB,
          "UPDATE tasks SET error = NULL WHERE id = ? AND status = 'queued'",
          task.id,
        );
      } catch (e) {
        // An empty prepaid balance will not clear by waiting or retrying: stop the batch and say so.
        if (isCreditsDepleted(e)) {
          console.error(`[builder] credits depleted: ${errorMessage(e).slice(0, 200)}`);
          await run(
            env.DB,
            "UPDATE tasks SET error = NULL, updated = ? WHERE id = ? AND status = 'queued'",
            now(),
            task.id,
          );
          await pauseBatch(env, batch.id, creditsMessage(e));
          return;
        }
        if (isRateLimit(e)) {
          const detail = errorMessage(e);
          console.log(`[builder] rate limited: ${detail.slice(0, 300)}`);
          // A used-up daily or free-tier quota will not clear by waiting: stop and say so.
          if (isDailyQuota(e)) {
            const vendor = /google/i.test(detail) ? "Google" : "OpenAI";
            await pauseBatch(
              env,
              batch.id,
              `${vendor}'s prompt-builder quota for today is used up (${detail.slice(0, 160)}). Raise the quota or enable billing for that key, or connect the other provider in Connection, then resume.`,
            );
            return;
          }
          // Stay in the queue and wait as long as the vendor asked; the next tick resumes.
          const wait = retryAfterMs(e);
          builderPausedUntil = Math.max(builderPausedUntil, now() + wait);
          await run(
            env.DB,
            "UPDATE tasks SET error = ?, updated = ? WHERE id = ? AND status = 'queued'",
            `Prompt builder is rate limited by ${/google/i.test(detail) ? "Google" : "OpenAI"}; retrying in ${Math.round(wait / 1000)} s.`,
            now(),
            task.id,
          );
          return;
        }
        if (isTransientEngineError(e)) return; // next tick tries again
        await run(
          env.DB,
          "UPDATE tasks SET status = 'failed', error = ?, updated = ? WHERE id = ? AND status = 'queued'",
          errorMessage(e, "Prompt builder failed.").slice(0, 500),
          now(),
          task.id,
        );
        if (isFatalEngineError(e)) await pauseBatch(env, batch.id, errorMessage(e));
      }
    }),
  );
  return candidates.filter((t) => ready.has(t.id));
}

/** What one No prompt image is built from; stored on the task so retries reuse the same choice. */
interface NoPromptPlan {
  np: true;
  bg: string | null;
  pose: string | null;
  framing: Framing;
  handsInPockets: boolean;
  backView: boolean;
  /** What the vision model read from the background photo: light, shadows, camera, standing spot. */
  scene?: string;
  /** What the vision model read from the pose photo: stance, hands, head, gaze. */
  poseNotes?: string;
}

/**
 * Picks the background and the pose for a No prompt image and stores the choice on the task.
 * The background is a random photo from the library, never the same one twice until every photo
 * has been used once in the batch. The pose comes from the photos whose framing matches the
 * upload's, chosen the same way.
 */
async function noPromptPlan(
  env: Env,
  batch: BatchRow,
  task: TaskRow,
  source: SourceRow,
): Promise<NoPromptPlan> {
  if (task.brief) {
    const stored = JSON.parse(task.brief) as Partial<NoPromptPlan>;
    // A plan whose background or pose was deleted from the library since is made again.
    if (
      stored.np &&
      (!stored.bg || (await referenceExists(env, stored.bg))) &&
      (!stored.pose || (await referenceExists(env, stored.pose)))
    )
      return stored as NoPromptPlan;
  }
  const check = await uploadFraming(env, source, await sourceBytes(env, source));
  const backgrounds = await all<{ id: string }>(
    env.DB,
    "SELECT id FROM refs WHERE skill = ? ORDER BY created",
    NP_BACKGROUNDS,
  );
  if (!backgrounds.length)
    throw new StudioError(
      "The No prompt approach needs background photos: add them in the Backgrounds library first.",
      428,
      true,
    );
  const poses = await all<{ id: string; framing: string | null }>(
    env.DB,
    "SELECT id, framing FROM refs WHERE skill = ? ORDER BY created",
    NP_POSES,
  );
  // The pose library and No prompt work with the four coarse crops.
  const wanted = coarseFraming(check.framing);
  const fallback = wanted === "THREE_QUARTER" ? "FULL_BODY" : wanted;
  const byFraming = (f: string) => poses.filter((p) => coarseFraming(p.framing) === f);
  const pool =
    byFraming(wanted).length > 0
      ? byFraming(wanted)
      : byFraming(fallback).length > 0
        ? byFraming(fallback)
        : poses;
  // Random choice, spread evenly: a photo is picked at random among the ones used least so far
  // in this batch, so nothing repeats until the whole library has been used once.
  const used = new Map<string, number>();
  for (const row of await all<{ brief: string }>(
    env.DB,
    "SELECT brief FROM tasks WHERE batch = ? AND id != ? AND brief LIKE '{\"np\":true%'",
    batch.id,
    task.id,
  )) {
    try {
      const other = JSON.parse(row.brief) as Partial<NoPromptPlan>;
      for (const id of [other.bg, other.pose]) if (id) used.set(id, (used.get(id) ?? 0) + 1);
    } catch {
      // an unreadable plan counts for nothing
    }
  }
  const plan: NoPromptPlan = {
    np: true,
    bg: pickLeastUsed(backgrounds, used),
    pose: pool.length ? pickLeastUsed(pool, used) : null,
    framing: coarseFraming(check.framing),
    handsInPockets: check.handsInPockets,
    backView: check.backView,
  };
  // The reads are cached on the reference rows, so only the first batch after an upload pays for them.
  if (plan.bg) plan.scene = await referenceNotes(env, plan.bg, "scene");
  if (plan.pose) plan.poseNotes = await referenceNotes(env, plan.pose, "pose");
  task.brief = JSON.stringify(plan);
  await run(env.DB, "UPDATE tasks SET brief = ? WHERE id = ?", task.brief, task.id);
  return plan;
}

/** What an AI Baby image is made from, stored on the task. */
interface BabyPlan {
  baby: true;
  pose: BabyPose;
  ref: string;
  outfit: OutfitRead | null;
  notes?: string;
  /** Pack: the reference photo gives only the pose; the baby and the room are those of the pack. */
  room?: true;
}

/** The other selected photos of the outfit this photo leads, in name order. */
async function outfitParts(
  env: Env,
  config: Pick<Config, "babyOutfit">,
  source: SourceRow,
): Promise<SourceRow[]> {
  const rows = await all<SourceRow>(
    env.DB,
    "SELECT * FROM sources WHERE batch = (SELECT batch FROM sources WHERE id = ?) AND role = 'part' ORDER BY name",
    source.id,
  );
  const key = outfitKey(source.name, config.babyOutfit);
  return rows.filter((r) => outfitKey(r.name, config.babyOutfit) === key && r.baby === source.baby);
}

/** Creative direction: the photos that show more of the outfit this photo leads, in name order. */
async function detailParts(
  env: Env,
  config: Pick<Config, "mode">,
  source: Pick<SourceRow, "id" | "name">,
): Promise<SourceRow[]> {
  if (!usesDetailPhotos(config.mode)) return [];
  const rows = await all<SourceRow>(
    env.DB,
    "SELECT * FROM sources WHERE batch = (SELECT batch FROM sources WHERE id = ?) AND role = 'part' ORDER BY name",
    source.id,
  );
  const key = productKey(source.name);
  return rows.filter((r) => productKey(r.name) === key).slice(0, MAX_DETAIL_PHOTOS);
}

/** Estimated price of one attempt at an image, its detail photos and correction included. */
async function attemptPrice(env: Env, config: Config, task: TaskRow): Promise<number> {
  const source = usesDetailPhotos(config.mode)
    ? await first<{ id: string; name: string }>(
        env.DB,
        "SELECT id, name FROM sources WHERE id = ?",
        task.source,
      )
    : null;
  const details = source ? (await detailParts(env, config, source)).length : 0;
  const cfg = { ...config, model: config.model || (await resolveEngineModel(env)) };
  return (
    estimateCost(cfg, 1, [task.card], details).total + (task.edit || task.recenter ? 0.008 : 0)
  );
}

/** The reference photo the team chose for this image, while it is still in the library. */
async function chosenReference(
  env: Env,
  source: SourceRow,
  card: number,
): Promise<{ id: string; skill: string } | null> {
  const id = parseRefPicks(source.ref_picks)[card];
  if (!id) return null;
  return (
    (await first<{ id: string; skill: string }>(
      env.DB,
      "SELECT id, skill FROM refs WHERE id = ?",
      id,
    )) ?? null
  );
}

/** The photos of the pair this photo leads, as the engine and the review get them. */
async function shoeOf(env: Env, source: SourceRow) {
  const parts = (await outfitParts(env, { babyOutfit: "product" }, source)).slice(
    0,
    MAX_EXTRA_ANGLES,
  );
  return { ...(await shoeFiles(env, [source, ...parts])), parts };
}

/**
 * What a footwear image is made from: the photos of the shoe (`keys`), then the references matched
 * to it, in engine order. The flat lay takes the background, the model the outfit and the scene.
 */
async function footwearPlan(
  env: Env,
  task: Pick<TaskRow, "card">,
  source: SourceRow,
): Promise<{ keys: string[]; parts: SourceRow[]; refs: string[]; shoe: string; details: string }> {
  const picks = parsePicks(source.picks);
  const refs = !picks ? [] : task.card === FLATLAY_CARD ? [picks.bg] : [picks.outfit, picks.scene];
  if (!picks || !refs.every((id) => !!id))
    throw new StudioError("Match the shoes with an outfit first, in the Match tab.", 428, true);
  for (const id of refs)
    if (!(await referenceExists(env, id!)))
      throw new StudioError(
        "A photo matched to these shoes was deleted from its library: choose another one in the Match tab.",
        428,
        true,
      );
  return { ...(await shoeOf(env, source)), refs: refs as string[], shoe: picks.shoe };
}

type PackTask = TaskRow & {
  source_name: string;
  source_baby: number;
};

/** The images of every pack or set in a batch, by product, baby 1 first. */
async function packTasks(
  env: Env,
  batch: BatchRow,
  config: Config,
): Promise<Map<string, PackTask[]>> {
  const packs = new Map<string, PackTask[]>();
  for (const t of await all<PackTask>(
    env.DB,
    "SELECT t.*, s.name AS source_name, s.baby AS source_baby FROM tasks t JOIN sources s ON s.id = t.source WHERE t.batch = ? AND s.baby IS NOT NULL ORDER BY s.baby",
    batch.id,
  )) {
    const key = outfitKey(t.source_name, config.babyOutfit);
    packs.set(key, [...(packs.get(key) ?? []), t]);
  }
  return packs;
}

/**
 * The finished image the other babies of a pack follow, so they show the same baby in the same
 * room, each in a pose of its own: the first baby that has a result. A revision follows its own result instead.
 */
async function packSibling(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  source: SourceRow,
): Promise<PackTask | null> {
  if (!source.baby || task.output) return null;
  const packs = await packTasks(env, batch, config);
  const pack = packs.get(outfitKey(source.name, config.babyOutfit)) ?? [];
  return pack.find((t) => t.id !== task.id && !!t.output) ?? null;
}

/**
 * Chooses the reference photo of an AI Baby image: the image's number picks the pose, then a photo
 * of that library is picked at random among those used least in the batch. A ticked library
 * without photos is left out.
 */
async function babyPlan(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  source: SourceRow,
  parts: SourceRow[],
  sibling: PackTask | null,
): Promise<BabyPlan> {
  if (task.brief) {
    const stored = JSON.parse(task.brief) as Partial<BabyPlan>;
    if (stored.baby && stored.ref && (await referenceExists(env, stored.ref)))
      return stored as BabyPlan;
  }
  const libraryOf = (p: BabyPose) => babyLibrary(p, config.babyCollection);
  // A pack stays standing, seated or lying like its first result, in the same room. Each baby takes
  // the pose of another photo of that library; the order is fixed, so babies that start at the same
  // moment never pick the same one.
  const made = sibling?.brief ? (JSON.parse(sibling.brief) as Partial<BabyPlan>) : null;
  if (sibling && made?.baby && made.pose && made.ref) {
    const photos = await all<{ id: string; gender: string | null }>(
      env.DB,
      "SELECT id, gender FROM refs WHERE skill = ? ORDER BY created, id",
      libraryOf(made.pose),
    );
    if (photos.length) {
      const outfit = await readOutfit(env, source, parts);
      const library = refsForGender(
        photos,
        chosenGender(config, source.gender) ?? readGender(made.outfit ?? outfit),
      );
      const plan: BabyPlan = {
        baby: true,
        pose: made.pose,
        ref: packReference(
          library.map((r) => r.id),
          { baby: sibling.source_baby, ref: made.ref },
          source.baby ?? 1,
        ),
        outfit: outfit && { ...outfit, baby: made.outfit?.baby ?? outfit.baby },
        room: true,
      };
      plan.notes = await referenceNotes(env, plan.ref, "baby");
      task.brief = JSON.stringify(plan);
      await run(env.DB, "UPDATE tasks SET brief = ? WHERE id = ?", task.brief, task.id);
      return plan;
    }
  }
  const library = await all<{ id: string; skill: string; gender: string | null }>(
    env.DB,
    `SELECT id, skill, gender FROM refs WHERE skill IN (${BABY_POSES.map(() => "?").join(", ")}) ORDER BY created`,
    ...BABY_POSES.map(libraryOf),
  );
  // The photo the team chose for this image also gives the pose.
  const picked = await chosenReference(env, source, task.card);
  const pickedPose = picked && babyPoseOf(picked.skill);
  if (picked && pickedPose) {
    const plan: BabyPlan = {
      baby: true,
      pose: pickedPose,
      ref: picked.id,
      outfit: await readOutfit(env, source, parts),
      notes: await referenceNotes(env, picked.id, "baby"),
    };
    task.brief = JSON.stringify(plan);
    await run(env.DB, "UPDATE tasks SET brief = ? WHERE id = ?", task.brief, task.id);
    return plan;
  }
  const ticked = new Set(config.refs ?? []);
  const chosen = posesWithTicks(
    babyPoses(config),
    BABY_POSES.filter((p) => library.some((r) => r.skill === libraryOf(p) && ticked.has(r.id))),
  );
  const refs = tickedOnly(
    library.filter((r) => chosen.some((p) => libraryOf(p) === r.skill)),
    config.refs,
  );
  const poses = chosen.filter((p) => refs.some((r) => r.skill === libraryOf(p)));
  const pose = babyPoseFor(poses, task.card);
  if (!pose)
    throw new StudioError(
      config.babyCollection
        ? "The collection chosen for this batch has no reference photos for the chosen poses: add some, or choose another collection."
        : "AI Baby needs reference photos: add some to the Standing, Seated or Lying library first.",
      428,
      true,
    );
  const used = new Map<string, number>();
  for (const row of await all<{ ref: string | null }>(
    env.DB,
    "SELECT json_extract(brief, '$.ref') AS ref FROM tasks WHERE batch = ? AND id != ? AND brief LIKE '{\"baby\":true%'",
    batch.id,
    task.id,
  ))
    if (row.ref) used.set(row.ref, (used.get(row.ref) ?? 0) + 1);
  const outfit = await readOutfit(env, source, parts);
  const plan: BabyPlan = {
    baby: true,
    pose,
    ref: pickLeastUsed(
      refsForGender(
        refs.filter((r) => r.skill === libraryOf(pose)),
        chosenGender(config, source.gender) ?? readGender(outfit),
      ),
      used,
    ),
    outfit,
  };
  plan.notes = await referenceNotes(env, plan.ref, "baby");
  task.brief = JSON.stringify(plan);
  await run(env.DB, "UPDATE tasks SET brief = ? WHERE id = ?", task.brief, task.id);
  return plan;
}

/**
 * What the flat lay photos show: the garments, whether a top or a bottom is missing, boy or girl.
 * Kept in the leading photo's `framing` column, so every image of the outfit follows one answer
 * even when they start at the same moment: the first answer stored wins.
 */
async function readOutfit(
  env: Env,
  source: SourceRow,
  parts: SourceRow[],
): Promise<OutfitRead | null> {
  const stored = async () => {
    const row = await first<{ framing: string | null }>(
      env.DB,
      "SELECT framing FROM sources WHERE id = ?",
      source.id,
    );
    return row?.framing ? parseOutfitRead(row.framing) : null;
  };
  const known = await stored();
  if (known) return known;
  try {
    const photos: ImageBytes[] = [];
    for (const s of [source, ...parts]) photos.push(await sourceBytes(env, s));
    const read = parseOutfitRead(
      await askVision(env, OUTFIT_READ_INSTRUCTION, photos, OUTFIT_SCHEMA),
    );
    if (!read) return null;
    await run(
      env.DB,
      "UPDATE sources SET framing = ? WHERE id = ? AND framing IS NULL",
      JSON.stringify(read),
      source.id,
    );
    return (await stored()) ?? read;
  } catch (e) {
    console.error("[ai baby] outfit read failed", errorMessage(e));
    return null;
  }
}

/** A random item among those used the fewest times. */
function pickLeastUsed(items: { id: string }[], used: Map<string, number>): string {
  const min = Math.min(...items.map((i) => used.get(i.id) ?? 0));
  const pool = items.filter((i) => (used.get(i.id) ?? 0) === min);
  return pool[Math.floor(Math.random() * pool.length)].id;
}

export type ReferenceKind = "scene" | "pose" | "baby" | FootReferenceKind;

/** How the photos of a library are read; null for the libraries the prompt builder looks at itself. */
export function referenceKind(library: string): ReferenceKind | null {
  if (library === NP_POSES) return "pose";
  if (library === NP_BACKGROUNDS) return "scene";
  return isBabyLibrary(library) ? "baby" : footReferenceKind(library);
}

/**
 * The vision read of a No prompt reference: for a background, the light, shadows, camera and the
 * spot the model stands on; for a pose, stance, hands, head and gaze. Cached in refs.notes.
 */
export async function referenceNotes(
  env: Env,
  id: string,
  kind: ReferenceKind,
): Promise<string | undefined> {
  const row = await first<{ notes: string | null }>(
    env.DB,
    "SELECT notes FROM refs WHERE id = ?",
    id,
  );
  if (row?.notes === UNREADABLE) return undefined;
  if (row?.notes) return row.notes;
  try {
    const notes = await runReferenceRead(env, await referenceBytes(env, id), kind);
    if (notes) await run(env.DB, "UPDATE refs SET notes = ? WHERE id = ?", notes, id);
    return notes || undefined;
  } catch (e) {
    console.error(`[references] ${kind} read failed`, errorMessage(e));
    return undefined;
  }
}

const READ_LIBRARIES = [
  NP_BACKGROUNDS,
  NP_POSES,
  ...BABY_LIBRARY_PATTERNS,
  ...FOOT_LIBRARY_PATTERNS,
];

/** Stored in refs.notes when a photo could not be read twice, so the cron stops paying for it. */
const UNREADABLE = "-";

/**
 * Cron warm-up: reads a few No prompt, AI Baby and footwear references that have no notes yet (photos added before the
 * reads existed, or whose read failed at upload), so a batch never waits for them.
 */
export async function readPendingReferences(env: Env, limit = 4): Promise<number> {
  const rows = await all<{ id: string; skill: string }>(
    env.DB,
    `SELECT id, skill FROM refs WHERE (${READ_LIBRARIES.map(() => "skill LIKE ?").join(" OR ")}) AND notes IS NULL ORDER BY created LIMIT ?`,
    ...READ_LIBRARIES,
    limit,
  );
  if (!rows.length) return 0;
  const google = (await resolveGoogleAuth(env)).auth;
  const openai = (await resolveOpenAIKey(env)).key;
  if (!google && !openai) return 0;
  let done = 0;
  await Promise.all(
    rows.map(async (r) => {
      const notes = await referenceNotes(env, r.id, referenceKind(r.skill) ?? "baby");
      if (notes) done++;
      // Still nothing after the upload-time attempt and this one: leave it alone from now on.
      else
        await run(
          env.DB,
          "UPDATE refs SET notes = ? WHERE id = ? AND notes IS NULL",
          UNREADABLE,
          r.id,
        );
    }),
  );
  return done;
}

/**
 * One vision call: Google first; when Google refuses the region, is out of credits or throttles,
 * OpenAI answers instead. A rejected OpenAI key is never the verdict: Google's own error is kept
 * (and logged) so the batch shows what actually went wrong.
 */
export async function askVision(
  env: Env,
  instruction: string,
  images: ImageBytes[],
  schema: unknown,
): Promise<string> {
  const google = (await resolveGoogleAuth(env)).auth;
  const openai = (await resolveOpenAIKey(env)).key;
  if (!google && !openai) throw new StudioError("Connect Google or OpenAI first.", 428, true);
  if (!google) return askVisionOpenAI(openai!, instruction, images, fetch, "gpt-4.1-mini");
  // OpenAI answers when it can, then Claude when Google is out of reach altogether (empty balance,
  // refused region). When nobody can, Google's own error is the verdict.
  const standIn = async (cause: unknown): Promise<string> => {
    const claude = googleUnavailable(cause) ? (await resolveAnthropicKey(env)).key : null;
    if (openai) {
      console.error(`[vision] Google failed, trying OpenAI: ${errorMessage(cause).slice(0, 200)}`);
      try {
        return await askVisionOpenAI(openai, instruction, images, fetch, "gpt-4.1-mini");
      } catch (e2) {
        if (isBadKey(e2)) {
          console.error(`[vision] OpenAI key rejected: ${errorMessage(e2).slice(0, 160)}`);
          if (!claude) throw cause;
        } else if (!claude) throw e2;
        else console.error(`[vision] OpenAI stand-in failed: ${errorMessage(e2).slice(0, 160)}`);
      }
    }
    if (claude) {
      console.error(`[vision] Google failed, trying Claude: ${errorMessage(cause).slice(0, 200)}`);
      try {
        return await askVisionClaude(claude, instruction, images, schema);
      } catch (e3) {
        console.error(`[vision] Claude stand-in failed: ${errorMessage(e3).slice(0, 160)}`);
      }
    }
    throw cause;
  };
  const known = await googleEmpty(env);
  if (known) return standIn(new StudioError(known.message, 502));
  try {
    return await visionGoogle(env, google, instruction, images, schema);
  } catch (e) {
    if (isCreditsDepleted(e)) await markGoogleEmpty(env, e);
    if (!(googleUnavailable(e) || isRateLimit(e))) throw e;
    return standIn(e);
  }
}

/** One brand-memory learning run: the text model reads the recent events and proposes lessons. */
export async function runLearning(
  env: Env,
): Promise<{ added: number; updated: number; events: number }> {
  const skills = await listSkills(env);
  return learn(env, (instruction, schema) => askVision(env, instruction, [], schema), [
    "zaid",
    ...skills.map((s) => s.id),
  ]);
}

/** Runs the scene or pose read on an image and returns the sentences for the engine ("" if unreadable). */
export async function runReferenceRead(
  env: Env,
  image: ImageBytes,
  kind: ReferenceKind,
): Promise<string> {
  if (kind === "baby")
    return parseBabyReference(
      await askVision(env, BABY_REFERENCE_INSTRUCTION, [image], BABY_REFERENCE_SCHEMA),
    );
  if (kind !== "scene" && kind !== "pose")
    return parseFootRead(
      kind,
      await askVision(env, footReadInstruction(kind), [image], footReadSchema(kind)),
    );
  const instruction = kind === "scene" ? SCENE_READ_INSTRUCTION : POSE_READ_INSTRUCTION;
  const schema = kind === "scene" ? SCENE_SCHEMA : POSE_SCHEMA;
  const parse = kind === "scene" ? parseSceneNotes : parsePoseNotes;
  return parse(await askVision(env, instruction, [image], schema));
}

/** The framing check on any image (uploads, and pose photos when they are added to the library). */
export async function runFramingCheck(env: Env, image: ImageBytes): Promise<FramingCheck> {
  const text = await askVision(env, FRAMING_CHECK_INSTRUCTION, [image], FRAMING_SCHEMA);
  return parseFramingCheck(text);
}

/**
 * The verified crop of an upload (FULL_BODY / UPPER_BODY / LOWER_BODY), from a small dedicated
 * vision call, cached on the source row. Runs before any prompt is written.
 */
async function uploadFraming(
  env: Env,
  source: SourceRow,
  image: ImageBytes,
  fine = false,
): Promise<FramingCheck> {
  if (source.framing) {
    // Current form: v2|framing|face|pockets|back|garments ("v2" = the check knew the fine crops).
    // Older rows start with the framing, and may lack the back flag, or the pockets flag too; a
    // flag is always "true"/"false", garments never are.
    const segments = source.framing.split("|");
    const v2 = segments[0] === "v2";
    const [framing, face, third, fourth, ...rest] = v2 ? segments.slice(1) : segments;
    const isFlag = (v: string | undefined) => v === "true" || v === "false";
    const hasPockets = isFlag(third);
    const hasBack = hasPockets && isFlag(fourth);
    // A skill that keeps the fine crops re-checks an older half-body reading once.
    const stale = fine && !v2 && (framing === "UPPER_BODY" || framing === "LOWER_BODY");
    if (isFraming(framing) && !stale)
      return {
        framing,
        faceVisible: face === "true",
        handsInPockets: hasPockets ? third === "true" : false,
        backView: hasBack ? fourth === "true" : false,
        garments: hasBack
          ? rest.join("|")
          : hasPockets
            ? [fourth, ...rest].filter(Boolean).join("|")
            : [third, fourth, ...rest].filter(Boolean).join("|"),
      };
  }
  const text = await askVision(env, FRAMING_CHECK_INSTRUCTION, [image], FRAMING_SCHEMA);
  const result = parseFramingCheck(text);
  await run(
    env.DB,
    "UPDATE sources SET framing = ? WHERE id = ?",
    `v2|${result.framing}|${result.faceVisible}|${result.handsInPockets}|${result.backView}|${result.garments}`,
    source.id,
  );
  return result;
}

/** Google failures another vendor can cover: region refusal or an exhausted prepaid balance. */
/** A vendor rejected the API key itself (401/403, "incorrect API key"), not the request. */
function isBadKey(e: unknown): boolean {
  return /\((401|403)\)|incorrect api key|invalid api key|api key not valid|unauthorized/i.test(
    errorMessage(e),
  );
}

function googleUnavailable(e: unknown): boolean {
  return /location is not supported|credits are used up|credits are depleted/i.test(
    errorMessage(e),
  );
}

/** A reference-library photo from R2. */
async function referenceExists(env: Env, id: string): Promise<boolean> {
  return !!(await first<{ id: string }>(env.DB, "SELECT id FROM refs WHERE id = ?", id));
}

async function referenceBytes(env: Env, id: string): Promise<ImageBytes> {
  const row = await first<{ key: string }>(env.DB, "SELECT key FROM refs WHERE id = ?", id);
  const obj = row ? await env.BUCKET.get(row.key) : null;
  if (!obj) throw new StudioError("Reference photo is missing from the library.", 500);
  return { bytes: await obj.arrayBuffer(), mime: obj.httpMetadata?.contentType || "image/jpeg" };
}

/** A model sheet as a Higgsfield upload URL, cached in settings (a rebuilt sheet has a new key). */
async function twinEngineUrl(env: Env, client: HiggsfieldClient, key: string): Promise<string> {
  const settingName = `twin_url_${key.replace(/[^a-z0-9]/gi, "_")}`;
  const cached = await getSetting(env, settingName);
  if (cached) return cached;
  const img = await objectBytes(env, key);
  const url = await client.upload(img.bytes, img.mime);
  await setSetting(env, settingName, url);
  return url;
}

/** Reference photo as a Higgsfield upload URL, cached in settings. */
async function referenceEngineUrl(env: Env, client: HiggsfieldClient, id: string): Promise<string> {
  const settingName = `ref_url_${id}`;
  const cached = await getSetting(env, settingName);
  if (cached) return cached;
  const img = await referenceBytes(env, id);
  const url = await client.upload(img.bytes, img.mime);
  await setSetting(env, settingName, url);
  return url;
}

const SKILL_MODES = new Set(["5", "7", "8"]);

/** Backdrop colour: the hex of this card's colour when it is known. */
function backdropHexFor(config: Config, card: number): string | null {
  const list = backdropColors(config);
  return colourHex(list[(card - 1) % list.length]);
}

/** A flat swatch of one colour, written to R2 once and reused by every packshot of that colour. */
async function swatchKey(env: Env, hex: string): Promise<string> {
  const key = `swatch/${hex.replace("#", "").toLowerCase()}.png`;
  if (!(await env.BUCKET.head(key)))
    await env.BUCKET.put(key, await solidPng(hex), { httpMetadata: { contentType: "image/png" } });
  return key;
}

async function swatchBytes(hex: string): Promise<ImageBytes> {
  return { bytes: (await solidPng(hex)).buffer as ArrayBuffer, mime: "image/png" };
}

/** Swatch as a Higgsfield upload URL, cached in settings. */
async function swatchEngineUrl(env: Env, client: HiggsfieldClient, hex: string): Promise<string> {
  const settingName = `swatch_url_${hex.replace("#", "").toLowerCase()}`;
  const cached = await getSetting(env, settingName);
  if (cached) return cached;
  const img = await swatchBytes(hex);
  const url = await client.upload(img.bytes, img.mime);
  await setSetting(env, settingName, url);
  return url;
}

export const DIRECTION_RULES_SETTING = "direction_rules";

/** The Creative direction fixed rules as the team keeps them (defaults until they edit). */
export async function directionRules(env: Env) {
  return parseDirectionRules(await getSetting(env, DIRECTION_RULES_SETTING));
}

/** The engine-side switches that follow the team's rule list. */
async function engineRuleFlags(env: Env) {
  const rules = await directionRules(env);
  const keys = [
    "identity",
    "tattoos",
    "framing",
    "hands",
    "light",
    "detail",
    "integration",
    "composition",
    "grain",
  ] as const;
  return Object.fromEntries(keys.map((k) => [k, ruleOn(rules, k)]));
}

/** Prompt for a card: the editorial brief in mode 5, the deterministic builder otherwise. */
async function promptFor(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  source: SourceRow,
  edit: string,
  roles: PromptImages,
): Promise<string> {
  let prompt: string;
  if (isNoPrompt(config.mode)) {
    // The plan (background, pose, verified framing) was stored on the task when the images were gathered.
    const plan = task.brief ? (JSON.parse(task.brief) as NoPromptPlan) : null;
    prompt = buildNoPromptPrompt(
      plan?.framing,
      plan?.handsInPockets ?? false,
      plan?.backView ?? false,
      roles,
      edit,
      { scene: plan?.scene, pose: plan?.poseNotes },
    );
  } else if (isBaby(config.mode)) {
    // Stored on the task when the images were gathered.
    const plan = JSON.parse(task.brief!) as BabyPlan;
    // After a content checker refused the prompt, the retry leaves the written descriptions out.
    const compact = /content check/i.test(task.error ?? "");
    prompt = buildBabyPrompt({
      photos: roles.outfit ?? 1,
      pose: plan.pose,
      gender: chosenGender(config, source.gender),
      outfit: plan.outfit && compact ? { ...plan.outfit, garments: [] } : plan.outfit,
      notes: compact ? undefined : plan.notes,
      extra: config.prompt,
      edit,
      room: roles.set ? "series" : plan.room ? "result" : undefined,
      revision: roles.revision,
    });
  } else if (isFootwear(config.mode)) {
    const { refs, shoe, details } = await footwearPlan(env, task, source);
    // After a content checker refused the prompt, the retry leaves the written descriptions out.
    const compact = /content check/i.test(task.error ?? "");
    const flat = task.card === FLATLAY_CARD;
    const notes = compact
      ? []
      : await Promise.all(
          refs.map((id, i) =>
            referenceNotes(env, id, flat ? "footbg" : i ? "footscene" : "footoutfit"),
          ),
        );
    prompt = buildFootwearPrompt({
      card: task.card,
      photos: roles.outfit ?? 1,
      shoe: compact ? undefined : shoe,
      details: compact ? undefined : details,
      ...(flat ? { background: notes[0] } : { outfit: notes[0], scene: notes[1] }),
      extra: config.prompt,
      edit,
      revision: roles.revision,
    });
  } else if (SKILL_MODES.has(config.mode)) {
    const brief = await ensureBrief(env, batch, config, task, source);
    const stored = source.framing?.split("|") ?? [];
    const pockets = stored[2] === "true";
    const backView = stored[3] === "true";
    const child = isChildSubject(brief.subject, config.skill);
    // After a content checker refused the full prompt, the retry sends a short plain one.
    const compact = /content check/i.test(task.error ?? "");
    prompt = compact
      ? buildCompactPrompt(
          brief,
          config.mode === "8",
          centeringApplies(config, task.card),
          brief.framing,
          pockets,
          roles.twin ?? 0,
          hairText(config.twinHair),
        )
      : buildEditorialPrompt(
          brief.prompt,
          brief.negative,
          edit,
          roles,
          config.mode === "8",
          centeringApplies(config, task.card),
          brief.framing,
          pockets,
          config.mode === "7",
          backView,
          config.mode === "7" ? await engineRuleFlags(env) : {},
          hairText(config.twinHair),
        );
    if (child) prompt = sanitizeChildPrompt(prompt);
  } else {
    prompt = buildPrompt(config, task.card, edit, roles);
  }
  if (task.recenter) prompt += `\n\n${RECENTER_SUFFIX}`;
  prompt = sanitizePrompt(prompt);
  await run(env.DB, "UPDATE tasks SET prompt = ? WHERE id = ?", prompt, task.id);
  return prompt;
}

async function submitTask(
  env: Env,
  client: HiggsfieldClient,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<string> {
  const source = await first<SourceRow>(env.DB, "SELECT * FROM sources WHERE id = ?", task.source);
  if (!source) throw new StudioError("Original unavailable.", 404);
  const imageUrls = [await sourceEngineUrl(env, client, source)];
  const swatchHex = config.mode === "6" ? backdropHexFor(config, task.card) : null;
  const roles = {
    identity: false,
    firstCard: false,
    studio: false,
    revision: false,
    swatch: false,
    mood: false,
    set: false,
    background: false,
    pose: false,
    twin: 0,
    outfit: 0,
    details: 0,
  };
  if (swatchHex) {
    imageUrls.push(await swatchEngineUrl(env, client, swatchHex));
    roles.swatch = true;
  }
  // A library model: its sheets follow the outfit photo, before any other reference.
  const twin = await twinFor(env, config);
  if (twin) {
    for (const key of twin.keys) imageUrls.push(await twinEngineUrl(env, client, key));
    roles.twin = twin.keys.length;
  }

  if (config.mode === "3" && config.identity) {
    imageUrls.push(await identityEngineUrl(env, client, batch.owner, config.identity));
    roles.identity = true;
  }
  if (config.mode === "1" && task.card > 1 && task.card < FABRIC_CARD) {
    const firstCard = await first<TaskRow>(
      env.DB,
      "SELECT id, output, output_engine_url FROM tasks WHERE batch = ? AND source = ? AND card = 1",
      batch.id,
      task.source,
    );
    if (!firstCard?.output)
      throw new StudioError(
        "Generate lifestyle card 1 first to establish the model identity.",
        409,
      );
    imageUrls.push(await outputEngineUrl(env, client, firstCard));
    roles.firstCard = true;
    if (task.card > 2) {
      const studioCard = await first<TaskRow>(
        env.DB,
        "SELECT id, output, output_engine_url FROM tasks WHERE batch = ? AND source = ? AND card = 2",
        batch.id,
        task.source,
      );
      if (studioCard?.output) {
        imageUrls.push(await outputEngineUrl(env, client, studioCard));
        roles.studio = true;
      }
    }
  }
  if (SKILL_MODES.has(config.mode)) {
    const brief = await ensureBrief(env, batch, config, task, source);
    for (const s of await detailParts(env, config, source)) {
      imageUrls.push(await sourceEngineUrl(env, client, s));
      roles.details++;
    }
    if (brief.mood) {
      imageUrls.push(await referenceEngineUrl(env, client, brief.mood));
      roles.mood = true;
    }
    const sibling = brief.setOf ? await setSibling(env, brief.setOf) : null;
    if (sibling) {
      imageUrls.push(await outputEngineUrl(env, client, sibling));
      roles.set = true;
    }
  }
  if (isBaby(config.mode)) {
    const parts = await outfitParts(env, config, source);
    const sibling = await packSibling(env, batch, config, task, source);
    const plan = await babyPlan(env, batch, config, task, source, parts, sibling);
    for (const s of parts) imageUrls.push(await sourceEngineUrl(env, client, s));
    roles.outfit = imageUrls.length;
    // The pose photo goes last: attached last, the finished image was copied with its pose.
    if (sibling) {
      imageUrls.push(await outputEngineUrl(env, client, sibling));
      roles.set = true;
    }
    imageUrls.push(await referenceEngineUrl(env, client, plan.ref));
  }
  if (isFootwear(config.mode)) {
    const plan = await footwearPlan(env, task, source);
    if (plan.keys[0] !== (source.reference_key || source.key)) {
      const main = await objectBytes(env, plan.keys[0]);
      imageUrls[0] = await client.upload(main.bytes, main.mime);
    }
    for (const s of plan.parts) imageUrls.push(await sourceEngineUrl(env, client, s));
    roles.outfit = imageUrls.length;
    for (const id of plan.refs) imageUrls.push(await referenceEngineUrl(env, client, id));
  }
  if (isNoPrompt(config.mode)) {
    const plan = await noPromptPlan(env, batch, task, source);
    // The location photo goes first: the engine then adds the model into that photograph instead
    // of swapping the background behind a cutout of the model photo.
    if (plan.bg) {
      imageUrls.unshift(await referenceEngineUrl(env, client, plan.bg));
      roles.background = true;
    }
    if (plan.pose) {
      imageUrls.push(await referenceEngineUrl(env, client, plan.pose));
      roles.pose = true;
    }
  }
  const edit = task.edit?.trim() ?? "";
  // A packshot recolour always restarts from the original: an attached wrong-colour result only
  // tempts the engine to keep it.
  if (edit && task.edit_ref) {
    const ref = await objectBytes(env, task.edit_ref, "image/jpeg");
    imageUrls.push(await client.upload(ref.bytes, ref.mime));
    roles.pose = true;
  }
  if ((edit || task.recenter) && task.output && config.mode !== "6") {
    imageUrls.push(await outputEngineUrl(env, client, task));
    roles.revision = true;
  }

  const prompt = await promptFor(env, batch, config, task, source, edit, roles);

  const job: GenerationJob = {
    prompt,
    imageUrls,
    aspectRatio: config.ratio,
    size: config.size,
    webhookUrl: webhookUrl(env, batch.id),
  };
  return client.submit(job);
}

/** Bytes of the inference reference for a source (downsized JPEG when available). */
async function sourceBytes(env: Env, source: SourceRow): Promise<ImageBytes> {
  const obj =
    (await env.BUCKET.get(source.reference_key || source.key)) ??
    (await env.BUCKET.get(source.key));
  if (!obj) throw new StudioError("Original unavailable.", 404);
  return { bytes: await obj.arrayBuffer(), mime: obj.httpMetadata?.contentType || source.mime };
}

async function outputBytes(env: Env, task: Pick<TaskRow, "output">): Promise<ImageBytes> {
  if (!task.output) throw new StudioError("Result unavailable.", 404);
  const obj = await env.BUCKET.get(task.output);
  if (!obj) throw new StudioError("Result unavailable.", 404);
  return { bytes: await obj.arrayBuffer(), mime: obj.httpMetadata?.contentType || "image/png" };
}

/**
 * Hands a claimed task to the queue: one consumer invocation per image, so the number of images in
 * flight is the engine's width rather than the six connections one invocation may hold.
 */
async function enqueueImage(
  env: Env,
  batch: BatchRow,
  task: TaskRow,
  lease: string,
): Promise<string> {
  const requestId = `queue:${lease}`;
  await run(
    env.DB,
    "UPDATE tasks SET request_id = ?, error = 'Queued for the engine…', updated = ? WHERE id = ? AND lease = ?",
    requestId,
    now(),
    task.id,
    lease,
  );
  const job: ImageJob = { batch: batch.id, task: task.id, lease };
  if (env.RUNNER) {
    // A fresh object per attempt, so a retry never meets the previous attempt's state.
    const stub = env.RUNNER.get(env.RUNNER.idFromName(`${task.id}:${lease}`), {
      locationHint: RUNNER_LOCATIONS[0],
    });
    const r = await stub.fetch("https://runner/run", { method: "POST", body: JSON.stringify(job) });
    if (!r.ok) throw new StudioError(`The image runner did not take the job (${r.status}).`, 502);
  } else await env.IMAGES!.send(job);
  return requestId;
}

/**
 * The queue consumer: runs one claimed generation to the end (prompt, engine call, saved result)
 * and then refills the batch, so the next image starts as soon as this one is done rather than
 * on the next cron tick. A stale message (the task was retried, reset or finished meanwhile) is dropped.
 */
export async function runImageJob(env: Env, job: ImageJob): Promise<void> {
  const task = await first<TaskRow>(env.DB, "SELECT * FROM tasks WHERE id = ?", job.task);
  if (
    !task ||
    task.status !== "processing" ||
    task.lease !== job.lease ||
    task.request_id !== `queue:${job.lease}`
  )
    return;
  const batch = await first<BatchRow>(
    env.DB,
    "SELECT id, owner, config, state FROM batches WHERE id = ?",
    job.batch,
  );
  if (!batch) return;
  const config = JSON.parse(batch.config) as Config;
  if (!config.model) config.model = await resolveEngineModel(env);
  // The submit functions take the row as it was before the claim counted this attempt.
  const claimed = { ...task, attempts: task.attempts - 1 };
  const cfg = await effectiveConfig(env, config, claimed);
  try {
    if (isHfmModel(cfg.model)) {
      const requestId = await submitHfmTask(env, batch, cfg, claimed);
      await run(
        env.DB,
        "UPDATE tasks SET request_id = ?, error = 'Generating on the Higgsfield account…', updated = ? WHERE id = ? AND lease = ? AND status = 'processing'",
        requestId,
        now(),
        task.id,
        job.lease,
      );
    } else await submitOpenAITask(env, batch, cfg, claimed, job.lease);
  } catch (e) {
    await settleFailedAttempt(env, batch, cfg, { ...task, request_id: `queue:${job.lease}` }, e);
  }
  await advanceBatch(env, batch.id).catch((e) => console.error("[queue refill]", batch.id, e));
}

/**
 * OpenAI edits are synchronous, so the generation runs as a background job that finalises
 * the task itself. The returned request id marks the task as in flight for the finaliser.
 */
async function submitOpenAITask(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
  lease: string,
  background?: Background,
): Promise<string> {
  const source = await first<SourceRow>(env.DB, "SELECT * FROM sources WHERE id = ?", task.source);
  if (!source) throw new StudioError("Original unavailable.", 404);
  const images: ImageBytes[] = [await sourceBytes(env, source)];
  const swatchHex = config.mode === "6" ? backdropHexFor(config, task.card) : null;
  const roles = {
    identity: false,
    firstCard: false,
    studio: false,
    revision: false,
    swatch: false,
    mood: false,
    set: false,
    background: false,
    pose: false,
    twin: 0,
    outfit: 0,
    details: 0,
  };
  if (swatchHex) {
    images.push(await swatchBytes(swatchHex));
    roles.swatch = true;
  }
  // A library model: its sheets follow the outfit photo, before any other reference.
  const twin = await twinFor(env, config);
  if (twin) {
    for (const key of twin.keys) images.push(await objectBytes(env, key));
    roles.twin = twin.keys.length;
  }

  if (config.mode === "1" && task.card > 1 && task.card < FABRIC_CARD) {
    const firstCard = await first<TaskRow>(
      env.DB,
      "SELECT id, output, output_engine_url FROM tasks WHERE batch = ? AND source = ? AND card = 1",
      batch.id,
      task.source,
    );
    if (!firstCard?.output)
      throw new StudioError(
        "Generate lifestyle card 1 first to establish the model identity.",
        409,
      );
    images.push(await outputBytes(env, firstCard));
    roles.firstCard = true;
    if (task.card > 2) {
      const studioCard = await first<TaskRow>(
        env.DB,
        "SELECT id, output FROM tasks WHERE batch = ? AND source = ? AND card = 2",
        batch.id,
        task.source,
      );
      if (studioCard?.output) {
        images.push(await outputBytes(env, studioCard));
        roles.studio = true;
      }
    }
  }
  if (SKILL_MODES.has(config.mode)) {
    const brief = await ensureBrief(env, batch, config, task, source);
    for (const s of await detailParts(env, config, source)) {
      images.push(await sourceBytes(env, s));
      roles.details++;
    }
    if (brief.mood) {
      images.push(await referenceBytes(env, brief.mood));
      roles.mood = true;
    }
    const sibling = brief.setOf ? await setSibling(env, brief.setOf) : null;
    if (sibling) {
      images.push(await outputBytes(env, sibling));
      roles.set = true;
    }
  }
  if (isBaby(config.mode)) {
    const parts = await outfitParts(env, config, source);
    const sibling = await packSibling(env, batch, config, task, source);
    const plan = await babyPlan(env, batch, config, task, source, parts, sibling);
    for (const s of parts) images.push(await sourceBytes(env, s));
    roles.outfit = images.length;
    // The pose photo goes last (see submitTask).
    if (sibling) {
      images.push(await outputBytes(env, sibling));
      roles.set = true;
    }
    images.push(await referenceBytes(env, plan.ref));
  }
  if (isFootwear(config.mode)) {
    const plan = await footwearPlan(env, task, source);
    images.splice(0, 1, ...(await Promise.all(plan.keys.map((k) => objectBytes(env, k)))));
    roles.outfit = images.length;
    for (const id of plan.refs) images.push(await referenceBytes(env, id));
  }
  if (isNoPrompt(config.mode)) {
    const plan = await noPromptPlan(env, batch, task, source);
    // Location photo first (see submitTask).
    if (plan.bg) {
      images.unshift(await referenceBytes(env, plan.bg));
      roles.background = true;
    }
    if (plan.pose) {
      images.push(await referenceBytes(env, plan.pose));
      roles.pose = true;
    }
  }
  const edit = task.edit?.trim() ?? "";
  // A packshot recolour always restarts from the original: an attached wrong-colour result only
  // tempts the engine to keep it.
  if (edit && task.edit_ref) {
    images.push(await objectBytes(env, task.edit_ref, "image/jpeg"));
    roles.pose = true;
  }
  if ((edit || task.recenter) && task.output && config.mode !== "6") {
    images.push(await outputBytes(env, task));
    roles.revision = true;
  }

  const t0 = now();
  const prompt = await promptFor(env, batch, config, task, source, edit, roles);
  const promptMs = now() - t0;

  const requestId = `sync:${uuid()}`;
  // Record the id before the slow call so a concurrent driver sees the task as in flight.
  await run(
    env.DB,
    "UPDATE tasks SET request_id = ?, updated = ? WHERE id = ? AND lease = ?",
    requestId,
    now(),
    task.id,
    lease,
  );

  const client = isGoogleModel(config.model)
    ? await makeGoogleClient(env)
    : await makeOpenAIClient(env);
  const job = (async () => {
    try {
      const t1 = now();
      const result = await client.edit({
        model: config.model!,
        prompt,
        images,
        aspectRatio: config.ratio,
        size: config.size,
      });
      const editMs = now() - t1;
      const claimed = await run(
        env.DB,
        "UPDATE tasks SET status = 'finalizing', updated = ? WHERE id = ? AND status = 'processing' AND request_id = ?",
        now(),
        task.id,
        requestId,
      );
      if (!claimed) return;
      const t2 = now();
      await storeResultBytes(
        env,
        batch,
        config,
        { ...task, status: "finalizing", request_id: requestId },
        result,
        null,
      );
      // Where the seconds go, per image: prompt (brief, references), the engine, review and saving.
      console.log(
        `[timing] ${task.id} prompt=${promptMs}ms engine=${editMs}ms store=${now() - t2}ms`,
      );
    } catch (e) {
      await settleFailedAttempt(
        env,
        batch,
        config,
        { ...task, status: "processing", request_id: requestId, attempts: task.attempts + 1 },
        e,
      );
    }
  })();
  if (background) background(job);
  else await job;
  return requestId;
}

/** Economy mode: Google's Flex tier runs in the background and the finaliser polls for the image. */
async function submitGoogleBackgroundTask(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<string> {
  const { images, roles, source } = await collectReferenceBytes(env, batch, config, task);
  const edit = task.edit?.trim() ?? "";
  const prompt = await promptFor(env, batch, config, task, source, edit, roles);
  const client = await makeGoogleApiClient(env);
  const id = await client.submitFlex({
    model: config.model!,
    prompt,
    images,
    aspectRatio: config.ratio,
    size: config.size,
  });
  return `google:${id}`;
}

const FLEX_TIMEOUT_MS = 26 * 60 * 60 * 1000; // Google's Flex tier may take up to a day

async function finalizeGoogleFlex(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<void> {
  const age = now() - (task.leased_at ?? now());
  let client: GoogleImageClient;
  try {
    client = await makeGoogleApiClient(env);
  } catch {
    return;
  }
  let status: Awaited<ReturnType<GoogleImageClient["status"]>>;
  try {
    status = await client.status(task.request_id!.slice("google:".length));
  } catch (e) {
    if (isFatalEngineError(e)) await pauseBatch(env, batch.id, errorMessage(e));
    return;
  }
  if (status.state === "pending") {
    if (age > (config.economy ? FLEX_TIMEOUT_MS : GOOGLE_TIMEOUT_MS))
      await failTask(
        env,
        task,
        config.economy
          ? "Google Flex did not finish within a day. Retry this image."
          : "Google did not finish in time. Retry this image.",
        task.output,
      );
    return;
  }
  if (status.state === "failed") {
    if (
      isContentPolicyError(status.message) &&
      (await retryAfterRefusal(env, taskConfig(config, task), task, status.message))
    )
      return;
    if (status.retryable && task.attempts < MAX_AUTO_ATTEMPTS)
      await requeue(env, task, status.message);
    else await failTask(env, task, status.message, task.output);
    return;
  }
  const claimed = await run(
    env.DB,
    "UPDATE tasks SET status = 'finalizing', updated = ? WHERE id = ? AND status = 'processing' AND request_id = ?",
    now(),
    task.id,
    task.request_id,
  );
  if (!claimed) return;
  try {
    await storeResultBytes(env, batch, config, task, status.image, null);
    void client.forget(task.request_id!.slice("google:".length));
  } catch (e) {
    await run(
      env.DB,
      "UPDATE tasks SET status = 'processing', error = ?, updated = ? WHERE id = ? AND status = 'finalizing'",
      errorMessage(e, "Could not store the result."),
      now(),
      task.id,
    );
  }
}

/** The Higgsfield account queues the job; the finaliser polls for the image. */
async function submitHfmTask(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<string> {
  const { keys, roles, source } = await collectReferenceKeys(env, batch, config, task);
  const edit = task.edit?.trim() ?? "";
  const prompt = await promptFor(env, batch, config, task, source, edit, roles);
  const imageUrls: string[] = [];
  for (const k of keys) imageUrls.push(await signObjectUrl(env, k));
  return submitHfmImage(env, {
    model: config.model!,
    prompt,
    imageUrls,
    aspectRatio: config.ratio,
    size: config.size,
    useCase:
      config.mode === "6"
        ? "edit"
        : isFootwear(config.mode) && task.card === FLATLAY_CARD
          ? "product"
          : "portrait_fashion",
  });
}

/** One status call covers every image of the batch that is on the Higgsfield account. */
async function finalizeHfm(
  env: Env,
  batch: BatchRow,
  config: Config,
  tasks: TaskRow[],
): Promise<void> {
  let states = new Map<string, ImageJobState>();
  try {
    states = await hfmJobStates(
      env,
      tasks.map((t) => decodeHfmHandle(t.request_id!).jobId),
    );
  } catch (e) {
    // Higgsfield did not answer: the next tick asks again; only the time limit below gives up.
    console.error("[hfm] status", errorMessage(e).slice(0, 200));
  }
  for (const task of tasks) {
    const { model, jobId } = decodeHfmHandle(task.request_id!);
    // The model that made the image, which is not the batch's own while it stands in for Google.
    const cfg = { ...config, model };
    const status = states.get(jobId) ?? { state: "pending" as const };
    if (status.state === "pending") {
      if (now() - (task.leased_at ?? now()) > HFM_TIMEOUT_MS)
        await failTask(
          env,
          task,
          "Higgsfield did not finish in time. Retry this image.",
          task.output,
        );
      continue;
    }
    if (status.state === "failed") {
      if (
        isContentPolicyError(status.message) &&
        (await retryAfterRefusal(env, cfg, task, status.message))
      )
        continue;
      if (status.retryable && task.attempts < MAX_AUTO_ATTEMPTS)
        await requeue(env, task, status.message);
      else await failTask(env, task, status.message, task.output);
      continue;
    }
    const claimed = await run(
      env.DB,
      "UPDATE tasks SET status = 'finalizing', updated = ? WHERE id = ? AND status = 'processing' AND request_id = ?",
      now(),
      task.id,
      task.request_id,
    );
    if (!claimed) continue;
    try {
      await storeResult(env, batch, cfg, task, status.url);
    } catch (e) {
      await run(
        env.DB,
        "UPDATE tasks SET status = 'processing', error = ?, updated = ? WHERE id = ? AND status = 'finalizing'",
        errorMessage(e, "Could not store the result."),
        now(),
        task.id,
      );
    }
  }
}

const FAL_TIMEOUT_MS = 20 * 60 * 1000;

/** fal.ai queues the job; the finaliser polls for the image. */
async function submitFalTask(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<string> {
  // fal fetches its inputs by URL: signed links to the stored images keep multi-megabyte results
  // out of the Worker's memory, which is what cut off revisions and set siblings before.
  const { keys, roles, source } = await collectReferenceKeys(env, batch, config, task);
  const edit = task.edit?.trim() ?? "";
  const prompt = await promptFor(env, batch, config, task, source, edit, roles);
  const imageUrls: string[] = [];
  for (const k of keys) imageUrls.push(await signObjectUrl(env, k));
  const client = await makeFalClient(env);
  const handle = await client.submit({
    model: config.model!,
    prompt,
    imageUrls,
    aspectRatio: config.ratio,
    size: config.size,
  });
  return encodeFalHandle(handle);
}

async function finalizeFal(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<void> {
  const age = now() - (task.leased_at ?? now());
  let client: FalClient;
  try {
    client = await makeFalClient(env);
  } catch {
    return;
  }
  let status: Awaited<ReturnType<FalClient["status"]>>;
  try {
    status = await client.status(decodeFalHandle(task.request_id!));
  } catch (e) {
    if (isFatalEngineError(e)) await pauseBatch(env, batch.id, errorMessage(e));
    return;
  }
  if (status.state === "pending") {
    if (age > FAL_TIMEOUT_MS)
      await failTask(env, task, "fal.ai did not finish in time. Retry this image.", task.output);
    return;
  }
  if (status.state === "failed") {
    if (
      isContentPolicyError(status.message) &&
      (await retryAfterRefusal(env, taskConfig(config, task), task, status.message))
    )
      return;
    if (status.retryable && task.attempts < MAX_AUTO_ATTEMPTS)
      await requeue(env, task, status.message);
    else await failTask(env, task, status.message, task.output);
    return;
  }
  const claimed = await run(
    env.DB,
    "UPDATE tasks SET status = 'finalizing', updated = ? WHERE id = ? AND status = 'processing' AND request_id = ?",
    now(),
    task.id,
    task.request_id,
  );
  if (!claimed) return;
  try {
    await storeResultBytes(env, batch, config, task, status.image, null);
  } catch (e) {
    await run(
      env.DB,
      "UPDATE tasks SET status = 'processing', error = ?, updated = ? WHERE id = ? AND status = 'finalizing'",
      errorMessage(e, "Could not store the result."),
      now(),
      task.id,
    );
  }
}

/**
 * Product sets: images named <id>_01, <id>_02 ... are one product. The first file of a set (by name)
 * generates alone; the others wait for it and then copy its scene, light and reference so the set
 * looks like one shoot. Different sets run in parallel as usual.
 */
async function setAwareQueue(
  env: Env,
  batch: BatchRow,
  queued: (TaskRow & { source_name: string })[],
  limit: number,
  highestShotLeads = false,
): Promise<TaskRow[]> {
  const rows = await all<{
    id: string;
    status: string;
    output: string | null;
    card: number;
    name: string;
  }>(
    env.DB,
    "SELECT t.id, t.status, t.output, t.card, s.name FROM tasks t JOIN sources s ON s.id = t.source WHERE t.batch = ? ORDER BY s.name, t.card",
    batch.id,
  );
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${productKey(r.name)}#${r.card}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  // The first row of a group is its leader: by name (_01 first), or the highest shot number first.
  if (highestShotLeads)
    for (const g of groups.values()) g.sort((a, b) => shotNumber(b.name) - shotNumber(a.name));
  const out: TaskRow[] = [];
  const claimedGroups = new Set<string>();
  for (const t of queued) {
    const k = `${productKey(t.source_name)}#${t.card}`;
    const g = groups.get(k) ?? [];
    if (g.length > 1) {
      const leaderDone = g.some(
        (r) => !!r.output && !["processing", "finalizing", "queued"].includes(r.status),
      );
      const inFlight = g.some((r) => ["processing", "finalizing"].includes(r.status));
      const isFirst = g[0]?.id === t.id;
      // One at a time per set until the leader exists; then the rest may run in parallel.
      if (!leaderDone && (inFlight || claimedGroups.has(k) || !isFirst)) continue;
      if (!leaderDone) claimedGroups.add(k);
    }
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

/** The sibling task of a set, if its output still exists. */
async function setSibling(env: Env, id: string): Promise<TaskRow | null> {
  const t = await first<TaskRow>(env.DB, "SELECT * FROM tasks WHERE id = ?", id);
  return t?.output ? t : null;
}

/**
 * The image of the same product (same card) whose scene this task must match: the one already
 * generated if there is one, else the one whose prompt exists, so a follower's prompt can be
 * written while the leader's image is still rendering.
 */
async function setLeader(
  env: Env,
  batch: BatchRow,
  task: TaskRow,
  source: SourceRow,
): Promise<(TaskRow & { brief: string }) | null> {
  const key = productKey(source.name);
  const rows = await all<TaskRow & { name: string }>(
    env.DB,
    "SELECT t.*, s.name FROM tasks t JOIN sources s ON s.id = t.source WHERE t.batch = ? AND t.card = ? AND t.id != ? AND t.brief IS NOT NULL ORDER BY (t.output IS NOT NULL) DESC, s.name DESC",
    batch.id,
    task.card,
    task.id,
  );
  const leader = rows.find((r) => productKey(r.name) === key);
  return leader ? (leader as TaskRow & { brief: string }) : null;
}

/** Reference images as bytes (garment, card 1, card 2, latest result) for the synchronous engines. */
/**
 * The stored images one generation needs, as R2 keys in engine order: the garment photo first,
 * then the consistency, mood, set-sibling and revision images that apply.
 */
async function collectReferenceKeys(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<{ keys: string[]; roles: PromptImages; source: SourceRow }> {
  const source = await first<SourceRow>(env.DB, "SELECT * FROM sources WHERE id = ?", task.source);
  if (!source) throw new StudioError("Original unavailable.", 404);
  const keys: string[] = [source.reference_key || source.key];
  const swatchHex = config.mode === "6" ? backdropHexFor(config, task.card) : null;
  const roles = {
    identity: false,
    firstCard: false,
    studio: false,
    revision: false,
    swatch: false,
    mood: false,
    set: false,
    background: false,
    pose: false,
    twin: 0,
    outfit: 0,
    details: 0,
  };
  if (swatchHex) {
    keys.push(await swatchKey(env, swatchHex));
    roles.swatch = true;
  }
  // A library model: its sheets follow the outfit photo, before any other reference.
  const twin = await twinFor(env, config);
  if (twin) {
    keys.push(...twin.keys);
    roles.twin = twin.keys.length;
  }
  if (config.mode === "1" && task.card > 1 && task.card < FABRIC_CARD) {
    const firstCard = await first<{ output: string | null }>(
      env.DB,
      "SELECT output FROM tasks WHERE batch = ? AND source = ? AND card = 1",
      batch.id,
      task.source,
    );
    if (!firstCard?.output)
      throw new StudioError(
        "Generate lifestyle card 1 first to establish the model identity.",
        409,
      );
    keys.push(firstCard.output);
    roles.firstCard = true;
    if (task.card > 2) {
      const studioCard = await first<{ output: string | null }>(
        env.DB,
        "SELECT output FROM tasks WHERE batch = ? AND source = ? AND card = 2",
        batch.id,
        task.source,
      );
      if (studioCard?.output) {
        keys.push(studioCard.output);
        roles.studio = true;
      }
    }
  }
  if (SKILL_MODES.has(config.mode)) {
    const brief = await ensureBrief(env, batch, config, task, source);
    for (const s of await detailParts(env, config, source)) {
      keys.push(s.reference_key || s.key);
      roles.details++;
    }
    if (brief.mood) {
      const ref = await first<{ key: string }>(
        env.DB,
        "SELECT key FROM refs WHERE id = ?",
        brief.mood,
      );
      if (!ref) throw new StudioError("Reference photo is missing from the library.", 500);
      keys.push(ref.key);
      roles.mood = true;
    }
    const sibling = brief.setOf ? await setSibling(env, brief.setOf) : null;
    if (sibling?.output) {
      keys.push(sibling.output);
      roles.set = true;
    }
  }
  if (isBaby(config.mode)) {
    const parts = await outfitParts(env, config, source);
    const sibling = await packSibling(env, batch, config, task, source);
    const plan = await babyPlan(env, batch, config, task, source, parts, sibling);
    keys.push(...parts.map((s) => s.reference_key || s.key));
    roles.outfit = keys.length;
    const ref = await first<{ key: string }>(env.DB, "SELECT key FROM refs WHERE id = ?", plan.ref);
    if (!ref) throw new StudioError("Reference photo is missing from the library.", 500);
    // The pose photo goes last (see submitTask).
    if (sibling?.output) {
      keys.push(sibling.output);
      roles.set = true;
    }
    keys.push(ref.key);
  }
  if (isFootwear(config.mode)) {
    const plan = await footwearPlan(env, task, source);
    keys.splice(0, 1, ...plan.keys);
    roles.outfit = keys.length;
    for (const id of plan.refs)
      keys.push(
        (await first<{ key: string }>(env.DB, "SELECT key FROM refs WHERE id = ?", id))!.key,
      );
  }
  if (isNoPrompt(config.mode)) {
    const plan = await noPromptPlan(env, batch, task, source);
    for (const id of [plan.bg, plan.pose]) {
      if (!id) continue;
      const ref = await first<{ key: string }>(env.DB, "SELECT key FROM refs WHERE id = ?", id);
      if (!ref) throw new StudioError("A No prompt library photo is missing.", 500);
      // Location photo first (see submitTask).
      if (id === plan.bg) {
        keys.unshift(ref.key);
        roles.background = true;
      } else {
        keys.push(ref.key);
        roles.pose = true;
      }
    }
  }
  const edit = task.edit?.trim() ?? "";
  // A packshot recolour always restarts from the original: an attached wrong-colour result only
  // tempts the engine to keep it.
  if (edit && task.edit_ref) {
    keys.push(task.edit_ref);
    roles.pose = true;
  }
  if ((edit || task.recenter) && task.output && config.mode !== "6") {
    keys.push(task.output);
    roles.revision = true;
  }
  return { keys, roles, source };
}

async function objectBytes(
  env: Env,
  key: string,
  fallbackMime = "image/jpeg",
): Promise<ImageBytes> {
  const obj = await env.BUCKET.get(key);
  if (!obj) throw new StudioError("Image unavailable.", 404);
  return { bytes: await obj.arrayBuffer(), mime: obj.httpMetadata?.contentType || fallbackMime };
}

/** Same as collectReferenceKeys, with the bytes loaded, for engines that need inline images. */
async function collectReferenceBytes(
  env: Env,
  batch: BatchRow,
  config: Config,
  task: TaskRow,
): Promise<{ images: ImageBytes[]; roles: PromptImages; source: SourceRow }> {
  const { keys, roles, source } = await collectReferenceKeys(env, batch, config, task);
  const images: ImageBytes[] = [];
  for (const k of keys) images.push(await objectBytes(env, k, source.mime));
  return { images, roles, source };
}

/** A running batch goes back to idle when nothing is in flight and nothing else can start (e.g. cards 2-5 whose card 1 failed). */
async function settleIdle(env: Env, batch: BatchRow, config: Config): Promise<void> {
  const inflight = await first<{ n: number }>(
    env.DB,
    "SELECT COUNT(*) AS n FROM tasks WHERE batch = ? AND status IN ('processing','finalizing')",
    batch.id,
  );
  if ((inflight?.n ?? 0) > 0) return;
  const startable = await eligibleQueued(env, batch, config, 1);
  if (startable.length) return;
  const changed = await run(
    env.DB,
    "UPDATE batches SET state = 'idle', updated = ? WHERE id = ? AND state = 'running'",
    now(),
    batch.id,
  );
  if (changed) {
    const row = await first<{
      name: string;
      total: number;
      review: number;
      failed: number;
      spent: number;
    }>(
      env.DB,
      "SELECT b.name, COUNT(t.id) AS total, SUM(CASE WHEN t.status='review' THEN 1 ELSE 0 END) AS review, SUM(CASE WHEN t.status='failed' THEN 1 ELSE 0 END) AS failed, SUM(t.cost) AS spent FROM batches b LEFT JOIN tasks t ON t.batch = b.id WHERE b.id = ? GROUP BY b.id",
      batch.id,
    );
    if (row)
      await notify(
        env,
        `Batch finished: ${row.name}`,
        `${row.total} images generated. ${row.review} need review, ${row.failed} failed.${costsShown() ? ` Estimated spend $${(row.spent ?? 0).toFixed(2)}.` : ""}`,
      );
  }
}

/** Batches the cron trigger should look at. */
export async function activeBatchIds(env: Env): Promise<string[]> {
  const rows = await all<{ id: string }>(
    env.DB,
    "SELECT DISTINCT b.id FROM batches b LEFT JOIN tasks t ON t.batch = b.id AND t.status IN ('processing','finalizing') WHERE b.state = 'running' OR t.id IS NOT NULL LIMIT 50",
  );
  return rows.map((r) => r.id);
}
