/** Named collections of reference photos: AI Baby special collections and footwear categories. */
import type { Env } from "./env";
import { all, run } from "./db";
import { StudioError } from "./errors";
import { deleteSetting, getSetting, setSetting } from "./settings";
import { BABY_POSES } from "@shared/config";
import { babyLibrary, newCollectionId, type BabyCollection } from "@shared/baby";
import { footBackgrounds, footOutfits, footScenes } from "@shared/footwear";

/** One kind of collection: where its list is kept and which libraries each entry owns. */
export interface CollectionKind {
  setting: string;
  word: string;
  libraries: (id: string) => string[];
}

/** AI Baby: a set of reference photos kept apart from the normal libraries. */
export const BABY_COLLECTIONS: CollectionKind = {
  setting: "baby_collections",
  word: "collection",
  libraries: (id) => BABY_POSES.map((pose) => babyLibrary(pose, id)),
};

/** Footwear: a category with its own outfits, model scenes and flat lay backgrounds. */
export const FOOT_CATEGORIES: CollectionKind = {
  setting: "footwear_categories",
  word: "category",
  libraries: (id) => [footOutfits(id), footScenes(id), footBackgrounds(id)],
};

export async function listCollections(env: Env, kind: CollectionKind): Promise<BabyCollection[]> {
  return JSON.parse((await getSetting(env, kind.setting)) || "[]") as BabyCollection[];
}

async function save(
  env: Env,
  kind: CollectionKind,
  list: BabyCollection[],
): Promise<BabyCollection[]> {
  await setSetting(env, kind.setting, JSON.stringify(list));
  return list;
}

function checkName(kind: CollectionKind, list: BabyCollection[], name: string, except?: string) {
  if (list.some((c) => c.id !== except && c.name.toLowerCase() === name.toLowerCase()))
    throw new StudioError(`A ${kind.word} named "${name}" already exists.`, 409);
}

const notFound = (kind: CollectionKind) =>
  new StudioError(`${kind.word[0].toUpperCase()}${kind.word.slice(1)} not found.`, 404);

export async function createCollection(
  env: Env,
  kind: CollectionKind,
  name: string,
): Promise<{ id: string; collections: BabyCollection[] }> {
  const list = await listCollections(env, kind);
  checkName(kind, list, name);
  const id = newCollectionId();
  return { id, collections: await save(env, kind, [...list, { id, name }]) };
}

export async function renameCollection(env: Env, kind: CollectionKind, id: string, name: string) {
  const list = await listCollections(env, kind);
  if (!list.some((c) => c.id === id)) throw notFound(kind);
  checkName(kind, list, name, id);
  return save(
    env,
    kind,
    list.map((c) => (c.id === id ? { id, name } : c)),
  );
}

/** Deletes a collection with its reference photos. Generated images are not touched. */
export async function deleteCollection(env: Env, kind: CollectionKind, id: string) {
  const list = await listCollections(env, kind);
  // Only a listed collection: the normal libraries can never be deleted this way.
  if (!list.some((c) => c.id === id)) throw notFound(kind);
  for (const library of kind.libraries(id)) {
    const refs = await all<{ id: string; key: string }>(
      env.DB,
      "SELECT id, key FROM refs WHERE skill = ?",
      library,
    );
    if (refs.length) await env.BUCKET.delete(refs.map((r) => r.key));
    for (const r of refs) await deleteSetting(env, `ref_url_${r.id}`);
    await run(env.DB, "DELETE FROM refs WHERE skill = ?", library);
  }
  return save(
    env,
    kind,
    list.filter((c) => c.id !== id),
  );
}
