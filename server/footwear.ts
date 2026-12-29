/** Footwear: matches every shoe of a batch with an outfit, a model scene and a flat lay background. */
import type { Env } from "./env";
import { all, now, run } from "./db";
import { StudioError } from "./errors";
import { FOOT_CATEGORIES, listCollections } from "./collections";
import { askVision } from "./engine";
import { photosKey, readShoe, shoeBytes } from "./shoes";
import type { Config } from "@shared/config";
import { outfitKey } from "@shared/baby";
import {
  FOOT_OLD_BACKGROUNDS,
  MATCH_SCHEMA,
  MAX_EXTRA_ANGLES,
  changedCards,
  footBackgrounds,
  footOutfits,
  footScenes,
  matchInstruction,
  needsMatch,
  parseMatch,
  parsePicks,
  pickSpread,
  type FootPicks,
} from "@shared/footwear";

/** Shoes looked at in one request; the page asks again until all are done. */
const AT_ONCE = 4;
/** Photos of one shoe that are enough to choose an outfit. */
const PHOTOS = 3;

interface ShoeRow {
  id: string;
  name: string;
  role: string;
  key: string;
  reference_key: string | null;
  mime: string;
  picks: string | null;
}

interface Library {
  ids: string[];
  notes: string[];
}

async function library(env: Env, skill: string): Promise<Library> {
  const rows = await all<{ id: string; notes: string | null }>(
    env.DB,
    "SELECT id, notes FROM refs WHERE skill = ? ORDER BY created, id",
    skill,
  );
  // "-" marks a photo that could not be read.
  return {
    ids: rows.map((r) => r.id),
    notes: rows.map((r) => (r.notes === "-" ? "" : (r.notes ?? ""))),
  };
}

/** Picked photos that were deleted from their library since are emptied, so the shoe asks for a new one. */
export async function livePicks<T extends { picks?: string | null }>(
  env: Env,
  sources: T[],
): Promise<T[]> {
  if (!sources.some((s) => s.picks)) return sources;
  const rows = await all<{ id: string }>(env.DB, "SELECT id FROM refs WHERE skill LIKE 'foot-%'");
  const have = new Set(rows.map((r) => r.id));
  const live = (id: string | null) => (id && have.has(id) ? id : null);
  return sources.map((s) => {
    const p = parsePicks(s.picks);
    if (!p) return s;
    return {
      ...s,
      picks: JSON.stringify({
        ...p,
        outfit: live(p.outfit),
        scene: live(p.scene),
        bg: live(p.bg),
      }),
    };
  });
}

async function shoesOf(env: Env, batch: string): Promise<ShoeRow[]> {
  return livePicks(
    env,
    await all<ShoeRow>(
      env.DB,
      "SELECT id, name, role, key, reference_key, mime, picks FROM sources WHERE batch = ? AND role != 'supporting' ORDER BY name",
      batch,
    ),
  );
}

/** Nothing is generated before every shoe has its photos. */
export async function checkMatched(env: Env, batch: string, config: Config): Promise<void> {
  const open = (await shoesOf(env, batch)).filter(
    (s) => s.role === "lead" && needsMatch(parsePicks(s.picks), config),
  ).length;
  if (open)
    throw new StudioError(
      `${open} ${open === 1 ? "pair of shoes has" : "pairs of shoes have"} no matched outfit yet. Open the Match tab first.`,
      409,
    );
}

/**
 * Stores the choice for one shoe. An image that was already made with something else goes back to
 * waiting: it is made again on the next Generate, and stays visible until then.
 */
async function savePicks(env: Env, batch: string, shoe: ShoeRow, next: FootPicks): Promise<void> {
  const before = parsePicks(shoe.picks);
  shoe.picks = JSON.stringify(next);
  await run(
    env.DB,
    "UPDATE sources SET picks = ? WHERE id = ? AND batch = ?",
    shoe.picks,
    shoe.id,
    batch,
  );
  for (const card of changedCards(before, next))
    await run(
      env.DB,
      "UPDATE tasks SET status = 'queued', edit = NULL, edit_ref = NULL, recenter = 0, error = NULL, attempts = 0, updated = ? WHERE batch = ? AND source = ? AND card = ? AND output IS NOT NULL AND status IN ('ready','review','approved','failed')",
      now(),
      batch,
      shoe.id,
      card,
    );
}

/** Matches the given shoes, or the next few that have nothing yet. */
export async function matchShoes(
  env: Env,
  batch: string,
  config: Config,
  opts: { ids?: string[]; category?: string | null } = {},
): Promise<void> {
  const rows = await shoesOf(env, batch);
  const leads = rows.filter((s) => s.role === "lead");
  const todo = leads
    .filter((s) => (opts.ids ? opts.ids.includes(s.id) : needsMatch(parsePicks(s.picks), config)))
    .slice(0, AT_ONCE);
  if (!todo.length) return;

  const libraries = new Map<string, Promise<Library>>();
  const read = (skill: string) => {
    if (!libraries.has(skill)) libraries.set(skill, library(env, skill));
    return libraries.get(skill)!;
  };
  const jobs = await Promise.all(
    todo.map(async (shoe) => {
      const before = parsePicks(shoe.picks);
      // undefined keeps what the shoe has, null goes back to the category of the batch.
      const own =
        opts.category === undefined ? (before?.own ? before.category : null) : opts.category;
      const category = own ?? config.footCategory ?? "";
      const [outfits, scenes, backgrounds] = await Promise.all([
        read(footOutfits(category)),
        read(footScenes(category)),
        read(footBackgrounds(category)),
      ]);
      const empty = [
        !outfits.ids.length && "outfits for this category",
        !scenes.ids.length && "model scenes for this category",
        !backgrounds.ids.length && "flat lay backgrounds for this category",
      ].filter(Boolean);
      if (empty.length)
        throw new StudioError(
          `Add photos first: ${empty.join(", ")}. The libraries are in the settings on the left.`,
          428,
        );
      return { shoe, own, category, outfits, scenes, backgrounds };
    }),
  );
  const answers = await Promise.all(
    jobs.map(async (j) => {
      const key = outfitKey(j.shoe.name, "product");
      const photos = [
        j.shoe,
        ...rows
          .filter((r) => r.role === "part" && outfitKey(r.name, "product") === key)
          .slice(0, MAX_EXTRA_ANGLES),
      ];
      const images = await Promise.all(photos.map((s) => shoeBytes(env, s)));
      const lists = {
        outfits: j.outfits.notes,
        scenes: j.scenes.notes,
        backgrounds: j.backgrounds.notes,
      };
      const of = photosKey(photos);
      const known = parsePicks(j.shoe.picks)?.read;
      const [text, read] = await Promise.all([
        askVision(env, matchInstruction(lists), images.slice(0, PHOTOS), MATCH_SCHEMA),
        known?.of === of ? known : readShoe(env, of, images),
      ]);
      const answer = parseMatch(text, lists);
      if (!answer) throw new StudioError("The match could not be read. Try again.", 502);
      return { ...answer, read };
    }),
  );
  // Chosen one after the other, so shoes matched together do not all get the same outfit.
  const used = new Map<string, number>();
  const count = (id: string | null) => id && used.set(id, (used.get(id) ?? 0) + 1);
  for (const s of leads) {
    if (todo.includes(s)) continue;
    const p = parsePicks(s.picks);
    for (const id of p ? [p.outfit, p.scene, p.bg] : []) count(id);
  }
  for (const [i, j] of jobs.entries()) {
    const a = answers[i];
    const next: FootPicks = {
      category: j.category,
      ...(j.own ? { own: true } : {}),
      outfit: pickSpread(a.outfits, j.outfits.ids, used),
      scene: pickSpread(a.scenes, j.scenes.ids, used),
      bg: pickSpread(a.backgrounds, j.backgrounds.ids, used),
      shoe: a.shoe,
      // The reason was written for the first choice.
      reason: "",
      ...(a.read ? { read: a.read } : {}),
    };
    if (next.outfit === j.outfits.ids[a.outfits[0]]) next.reason = a.reason;
    for (const id of [next.outfit, next.scene, next.bg]) count(id);
    await savePicks(env, batch, j.shoe, next);
  }
}

/** The person chose another photo for one shoe. */
export async function changePick(
  env: Env,
  batch: string,
  id: string,
  what: "outfit" | "scene" | "bg",
  ref: string,
): Promise<void> {
  const shoe = (await shoesOf(env, batch)).find((s) => s.id === id && s.role === "lead");
  const picks = parsePicks(shoe?.picks);
  if (!shoe || !picks) throw new StudioError("Match these shoes first.", 409);
  const skill =
    what === "bg"
      ? footBackgrounds(picks.category)
      : what === "outfit"
        ? footOutfits(picks.category)
        : footScenes(picks.category);
  if (!(await library(env, skill)).ids.includes(ref))
    throw new StudioError("This photo is no longer in the library.", 404);
  await savePicks(env, batch, shoe, {
    ...picks,
    [what]: ref,
    ...(what === "outfit" && ref !== picks.outfit ? { reason: "" } : {}),
  });
}

/** Moves backgrounds that were added for all categories into one category. */
export async function moveOldBackgrounds(env: Env, category: string, ids: string[]): Promise<void> {
  if (!(await listCollections(env, FOOT_CATEGORIES)).some((c) => c.id === category))
    throw new StudioError("Category not found.", 404);
  for (const id of ids)
    await run(
      env.DB,
      "UPDATE refs SET skill = ? WHERE id = ? AND skill = ?",
      footBackgrounds(category),
      id,
      FOOT_OLD_BACKGROUNDS,
    );
}
