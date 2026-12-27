/** Choosing reference photos per image, and the detail photos of a saved Creative direction batch. */
import type { Env } from "./env";
import { all, first, now, run } from "./db";
import { StudioError } from "./errors";
import { askVision } from "./engine";
import type { ImageBytes } from "./openai";
import type { Config } from "@shared/config";
import {
  DETAIL_SCHEMA,
  detailInstruction,
  maxDetails,
  parseDetailSort,
  parseRefPicks,
  pickKey,
  type DetailSort,
} from "@shared/references";

/** One vision call: which photos of a product show more of the outfit than its main photos. */
export async function sortDetails(
  env: Env,
  photos: ImageBytes[],
  main: number,
): Promise<DetailSort | null> {
  const text = await askVision(env, detailInstruction(main, photos.length), photos, DETAIL_SCHEMA);
  return parseDetailSort(text, main, photos.length);
}

interface Row {
  id: string;
  name: string;
  role: string;
  ref_picks: string | null;
}

/** The photos of the product `id` belongs to. */
async function productOf(env: Env, batch: string, config: Config, id: string): Promise<Row[]> {
  const rows = await all<Row>(
    env.DB,
    "SELECT id, name, role, ref_picks FROM sources WHERE batch = ? ORDER BY name",
    batch,
  );
  const me = rows.find((r) => r.id === id);
  if (!me) throw new StudioError("Photo not found.", 404);
  const key = pickKey(config, me.name);
  return rows.filter((r) => pickKey(config, r.name) === key);
}

/** Chooses the reference photo of one image of a product; null goes back to automatic. */
export async function pickReference(
  env: Env,
  batch: string,
  config: Config,
  id: string,
  card: number,
  ref: string | null,
): Promise<void> {
  if (ref && !(await first(env.DB, "SELECT id FROM refs WHERE id = ?", ref)))
    throw new StudioError("This photo is no longer in the library.", 404);
  const leads = (await productOf(env, batch, config, id)).filter((r) => r.role === "lead");
  const marks = leads.map(() => "?").join(", ");
  const ids = leads.map((l) => l.id);
  if (!ids.length) throw new StudioError("This product has no images to generate.");
  // The images of one look share their scene, so one that exists already decides it.
  const made = await first(
    env.DB,
    `SELECT id FROM tasks WHERE batch = ? AND card = ? AND source IN (${marks}) AND (output IS NOT NULL OR status IN ('processing','finalizing')) LIMIT 1`,
    batch,
    card,
    ...ids,
  );
  if (made) throw new StudioError("This image is already made.", 409);
  await env.DB.batch([
    ...leads.map((l) => {
      const picks = parseRefPicks(l.ref_picks);
      if (ref) picks[card] = ref;
      else delete picks[card];
      return env.DB.prepare("UPDATE sources SET ref_picks = ? WHERE id = ?").bind(
        Object.keys(picks).length ? JSON.stringify(picks) : null,
        l.id,
      );
    }),
    // The prompt is written again around the new choice.
    env.DB.prepare(
      `UPDATE tasks SET brief = NULL, updated = ? WHERE batch = ? AND card = ? AND source IN (${marks}) AND output IS NULL`,
    ).bind(now(), batch, card, ...ids),
  ]);
}

/** Creative direction and Footwear: uses a photo that is not generated as a detail photo, or leaves it out. */
export async function setDetail(
  env: Env,
  batch: string,
  config: Config,
  id: string,
  used: boolean,
): Promise<void> {
  const rows = await productOf(env, batch, config, id);
  if (rows.find((r) => r.id === id)!.role === "lead")
    throw new StudioError("This is the main photo, so it cannot be a detail photo.");
  if (
    used &&
    rows.filter((r) => r.role === "part" && r.id !== id).length >= maxDetails(config.mode)
  )
    throw new StudioError(`At most ${maxDetails(config.mode)} detail photos per product.`);
  await run(
    env.DB,
    "UPDATE sources SET role = ? WHERE id = ? AND batch = ?",
    used ? "part" : "supporting",
    id,
    batch,
  );
}
