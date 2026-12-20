/**
 * The model library as the engine needs it: which stored sheets belong to the profile a batch
 * names. Kept apart from the profile pages so the engine does not depend on them.
 */
import { usesTwin, type Config } from "@shared/config";
import { hairText, type ModelCategory, type ModelInfo } from "@shared/models";
import { first } from "./db";
import type { Env } from "./env";
import { StudioError } from "./errors";

export interface ModelRow {
  id: string;
  name: string;
  category: string;
  hair: string;
  photos: string;
  face_key: string | null;
  body_key: string | null;
  error: string | null;
  consent_by: string;
  consent_at: number;
  created: number;
  updated: number;
}

export function photoKeys(row: Pick<ModelRow, "photos">): string[] {
  try {
    const list = JSON.parse(row.photos) as unknown;
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

export function modelInfo(row: ModelRow): ModelInfo {
  return {
    id: row.id,
    name: row.name,
    category: (row.category === "men" ? "men" : "women") as ModelCategory,
    hair: row.hair,
    photos: photoKeys(row).length,
    face: !!row.face_key,
    body: !!row.body_key,
    ready: !!row.face_key && !!row.body_key,
    error: row.error,
    consentBy: row.consent_by,
    consentAt: row.consent_at,
    created: row.created,
    updated: row.updated,
  };
}

export interface Twin {
  id: string;
  name: string;
  /** Storage keys in engine order: the face sheet, then the body sheet. */
  keys: string[];
  /** The hair words for the engine; "" keeps the model's own hair. */
  hair: string;
}

/**
 * The library model of a batch, or null when the batch keeps the person in the upload. A batch
 * that names a profile which is gone or unfinished fails with a message the team can act on,
 * rather than quietly generating the wrong person.
 */
export async function twinFor(env: Env, config: Config): Promise<Twin | null> {
  if (!usesTwin(config)) return null;
  const row = await first<ModelRow>(env.DB, "SELECT * FROM models WHERE id = ?", config.twin);
  if (!row)
    throw new StudioError(
      "The model chosen for this batch is no longer in the model library. Choose another model in the batch settings.",
      409,
      true,
    );
  if (!row.face_key || !row.body_key)
    throw new StudioError(
      `The profile of ${row.name} is not finished. Build its sheets on the Models page first.`,
      409,
      true,
    );
  return {
    id: row.id,
    name: row.name,
    keys: [row.face_key, row.body_key],
    hair: hairText(config.twinHair),
  };
}
