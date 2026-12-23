/** AI Baby collections: named sets of reference photos kept apart from the normal libraries. */
import type { Env } from "./env";
import { all, run } from "./db";
import { StudioError } from "./errors";
import { deleteSetting, getSetting, setSetting } from "./settings";
import { BABY_POSES } from "@shared/config";
import { babyLibrary, newCollectionId, type BabyCollection } from "@shared/baby";

const COLLECTIONS_SETTING = "baby_collections";

export async function listCollections(env: Env): Promise<BabyCollection[]> {
  return JSON.parse((await getSetting(env, COLLECTIONS_SETTING)) || "[]") as BabyCollection[];
}

async function save(env: Env, list: BabyCollection[]): Promise<BabyCollection[]> {
  await setSetting(env, COLLECTIONS_SETTING, JSON.stringify(list));
  return list;
}

function checkName(list: BabyCollection[], name: string, except?: string) {
  if (list.some((c) => c.id !== except && c.name.toLowerCase() === name.toLowerCase()))
    throw new StudioError(`A collection named "${name}" already exists.`, 409);
}

export async function createCollection(
  env: Env,
  name: string,
): Promise<{ id: string; collections: BabyCollection[] }> {
  const list = await listCollections(env);
  checkName(list, name);
  const id = newCollectionId();
  return { id, collections: await save(env, [...list, { id, name }]) };
}

export async function renameCollection(env: Env, id: string, name: string) {
  const list = await listCollections(env);
  if (!list.some((c) => c.id === id)) throw new StudioError("Collection not found.", 404);
  checkName(list, name, id);
  return save(
    env,
    list.map((c) => (c.id === id ? { id, name } : c)),
  );
}

/** Deletes a collection with its reference photos. Generated images are not touched. */
export async function deleteCollection(env: Env, id: string) {
  const list = await listCollections(env);
  // Only a listed collection: the normal libraries can never be deleted this way.
  if (!list.some((c) => c.id === id)) throw new StudioError("Collection not found.", 404);
  for (const pose of BABY_POSES) {
    const library = babyLibrary(pose, id);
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
    list.filter((c) => c.id !== id),
  );
}
