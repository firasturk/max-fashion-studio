/**
 * The model library: a profile per real model. The team adds a few photos of one adult model and
 * confirms the model's written consent; the studio builds a face sheet and a body sheet from
 * them, and a batch can then have its outfits worn by that model.
 */
import {
  MODEL_CATEGORIES,
  MODEL_CHECK_INSTRUCTION,
  MODEL_CHECK_SCHEMA,
  MODEL_MAX_PHOTOS,
  MODEL_MIN_PHOTOS,
  bodySheetPrompt,
  faceSheetPrompt,
  modelCheckProblem,
  parseModelCheck,
  type ModelCategory,
  type ModelInfo,
  type SheetKind,
} from "@shared/models";
import { all, first, now, run, uuid } from "./db";
import { askVision, makeGoogleClient } from "./engine";
import type { Env } from "./env";
import { StudioError, errorMessage } from "./errors";
import { logEvent } from "./events";
import { isGoogleModel } from "./google";
import type { ImageBytes } from "./openai";
import { resolveEngineModel } from "./settings";
import { makeThumb, thumbResponse } from "./thumbs";
import { modelInfo, photoKeys, type ModelRow } from "./twin";

/** Sheets are built with Google's image model whatever engine the batches use. */
const SHEET_MODEL = "gemini-3-pro-image";
const SHEET_RATIO = "16:9";
const SHEET_SIZE = "2K";

export async function listModels(env: Env): Promise<ModelInfo[]> {
  const rows = await all<ModelRow>(env.DB, "SELECT * FROM models ORDER BY category, name");
  return rows.map(modelInfo);
}

async function modelRow(env: Env, id: string): Promise<ModelRow> {
  const row = await first<ModelRow>(env.DB, "SELECT * FROM models WHERE id = ?", id);
  if (!row) throw new StudioError("Model not found.", 404);
  return row;
}

export function parseCategory(raw: string): ModelCategory {
  return (MODEL_CATEGORIES as readonly string[]).includes(raw) ? (raw as ModelCategory) : "women";
}

/**
 * Stores a new profile. The photos are checked first: one person, an adult, the face visible.
 * Nothing is stored when the check refuses them.
 */
export async function createModel(
  env: Env,
  user: { id: string; email: string },
  input: { name: string; category: ModelCategory; consent: boolean },
  photos: ImageBytes[],
): Promise<ModelInfo> {
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new StudioError("Give the model a name.");
  if (!input.consent)
    throw new StudioError(
      "Confirm that this model agreed in writing to AI images of them before adding the profile.",
    );
  if (photos.length < MODEL_MIN_PHOTOS)
    throw new StudioError("Add at least one clear photo of the model.");
  if (photos.length > MODEL_MAX_PHOTOS)
    throw new StudioError(`Use at most ${MODEL_MAX_PHOTOS} photos for one profile.`);
  const taken = await first(env.DB, "SELECT id FROM models WHERE lower(name) = lower(?)", name);
  if (taken) throw new StudioError(`A model named ${name} is already in the library.`);

  const check = parseModelCheck(
    await askVision(env, MODEL_CHECK_INSTRUCTION, photos, MODEL_CHECK_SCHEMA),
  );
  const problem = modelCheckProblem(check);
  if (problem) throw new StudioError(problem);

  const id = uuid();
  const keys: string[] = [];
  for (const [i, p] of photos.entries()) {
    const key = `models/${id}/photo-${i}`;
    await env.BUCKET.put(key, p.bytes, { httpMetadata: { contentType: p.mime } });
    keys.push(key);
  }
  await run(
    env.DB,
    "INSERT INTO models (id, name, category, hair, photos, consent_by, consent_at, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    name,
    input.category,
    check.hair,
    JSON.stringify(keys),
    user.email || user.id,
    now(),
    now(),
    now(),
  );
  await logEvent(env, {
    kind: "model.added",
    actor: "user",
    user: user.id,
    data: { model: id, name, photos: keys.length },
  });
  return modelInfo(await modelRow(env, id));
}

/** Builds (or rebuilds) one sheet of a profile from its photos. One paid image. */
export async function buildSheet(
  env: Env,
  userId: string,
  id: string,
  kind: SheetKind,
): Promise<ModelInfo> {
  const row = await modelRow(env, id);
  const images: ImageBytes[] = [];
  for (const key of photoKeys(row)) {
    const obj = await env.BUCKET.get(key);
    if (obj)
      images.push({
        bytes: await obj.arrayBuffer(),
        mime: obj.httpMetadata?.contentType || "image/jpeg",
      });
  }
  if (!images.length) throw new StudioError("This profile has no photos left. Add it again.");
  const chosen = await resolveEngineModel(env);
  const model = isGoogleModel(chosen) ? chosen : SHEET_MODEL;
  const column = kind === "face" ? "face_key" : "body_key";
  try {
    const client = await makeGoogleClient(env);
    const result = await client.edit({
      model,
      prompt: kind === "face" ? faceSheetPrompt() : bodySheetPrompt(),
      images,
      aspectRatio: SHEET_RATIO,
      size: SHEET_SIZE,
    });
    const ext = /png/i.test(result.mime) ? "png" : "jpg";
    const key = `models/${id}/${kind}-${uuid()}.${ext}`;
    await env.BUCKET.put(key, result.bytes, {
      httpMetadata: { contentType: result.mime || "image/jpeg" },
    });
    await makeThumb(env, key, 640);
    const previous = row[column];
    await run(
      env.DB,
      `UPDATE models SET ${column} = ?, error = NULL, updated = ? WHERE id = ?`,
      key,
      now(),
      id,
    );
    if (previous) await env.BUCKET.delete(previous).catch(() => undefined);
    await logEvent(env, {
      kind: "model.sheet",
      actor: "user",
      user: userId,
      data: { model: id, sheet: kind, engine: model, size: SHEET_SIZE },
    });
  } catch (e) {
    await run(
      env.DB,
      "UPDATE models SET error = ?, updated = ? WHERE id = ?",
      errorMessage(e).slice(0, 300),
      now(),
      id,
    );
    throw e;
  }
  return modelInfo(await modelRow(env, id));
}

/** Removes a profile and everything stored for it. Batches that named it say so when they run. */
export async function deleteModel(env: Env, userId: string, id: string): Promise<void> {
  const row = await modelRow(env, id);
  const prefix = `models/${row.id}/`;
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor, limit: 500 });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  await run(env.DB, "DELETE FROM models WHERE id = ?", row.id);
  await logEvent(env, {
    kind: "model.removed",
    actor: "user",
    user: userId,
    data: { model: id, name: row.name },
  });
}

/** One stored picture of a profile: a sheet or one of its photos, at full size or as a small copy. */
export async function modelImage(
  env: Env,
  id: string,
  part: string,
  width: number | null,
): Promise<Response> {
  const row = await modelRow(env, id);
  const photo = /^photo-(\d)$/.exec(part);
  const key =
    part === "face"
      ? row.face_key
      : part === "body"
        ? row.body_key
        : photo
          ? photoKeys(row)[Number(photo[1])]
          : null;
  if (!key) throw new StudioError("Picture not found.", 404);
  if (width) {
    const small = await thumbResponse(env, key, width);
    if (small) return small;
  }
  const obj = await env.BUCKET.get(key);
  if (!obj) throw new StudioError("Picture not found.", 404);
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "image/jpeg",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * A batch may only name a finished profile, and only an approach that writes its prompts can
 * take one; anything else has the choice dropped so an old setting never lingers.
 */
export async function checkBatchModel(
  env: Env,
  config: { mode: string; twin?: string; twinHair?: string },
): Promise<void> {
  const builder = config.mode === "5" || config.mode === "7" || config.mode === "8";
  if (!builder || !config.twin) {
    delete config.twin;
    delete config.twinHair;
    return;
  }
  const row = await first<ModelRow>(env.DB, "SELECT * FROM models WHERE id = ?", config.twin);
  if (!row) throw new StudioError("The chosen model is not in the model library.");
  if (!row.face_key || !row.body_key)
    throw new StudioError(`The profile of ${row.name} is not finished yet.`);
}
