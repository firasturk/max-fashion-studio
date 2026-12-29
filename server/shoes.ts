/** Footwear: the photos of one pair as the engine and the review get them, and what they show. */
import type { Env } from "./env";
import { first, run } from "./db";
import { askVision } from "./engine";
import { StudioError, errorMessage } from "./errors";
import type { ImageBytes } from "./openai";
import {
  SHOE_READ_INSTRUCTION,
  SHOE_READ_SCHEMA,
  parsePicks,
  parseShoeRead,
  shoeCrop,
  type ShoeRead,
} from "@shared/footwear";

/** Longest side of the photo sent to the engine, the same as every stored reference. */
const MAX_EDGE = 1600;

export interface ShoeSource {
  id: string;
  key: string;
  reference_key: string | null;
  mime: string;
}

export async function shoeBytes(env: Env, s: ShoeSource): Promise<ImageBytes> {
  const obj = (await env.BUCKET.get(s.reference_key || s.key)) ?? (await env.BUCKET.get(s.key));
  if (!obj) throw new StudioError("Original unavailable.", 404);
  return { bytes: await obj.arrayBuffer(), mime: obj.httpMetadata?.contentType || s.mime };
}

/** The photos a list was read from: another main photo or detail asks for a new list. */
export const photosKey = (photos: Pick<ShoeSource, "id">[]) => photos.map((p) => p.id).join(",");

/** Null when the photos could not be read: the image is then made without the list. */
export async function readShoe(
  env: Env,
  of: string,
  images: ImageBytes[],
): Promise<ShoeRead | null> {
  try {
    const text = await askVision(env, SHOE_READ_INSTRUCTION, images, SHOE_READ_SCHEMA);
    const read = parseShoeRead(text);
    return read && { ...read, of };
  } catch (e) {
    console.error("[shoe read]", errorMessage(e).slice(0, 200));
    return null;
  }
}

/** The stored list of the pair, read now when there is none for these photos. */
async function storedRead(env: Env, photos: ShoeSource[]): Promise<ShoeRead | null> {
  const id = photos[0].id;
  const of = photosKey(photos);
  const stored = async () => {
    const row = await first<{ picks: string | null }>(
      env.DB,
      "SELECT picks FROM sources WHERE id = ?",
      id,
    );
    const read = parsePicks(row?.picks)?.read;
    return read?.of === of ? read : null;
  };
  const have = await stored();
  if (have) return have;
  const read = await readShoe(env, of, await Promise.all(photos.map((p) => shoeBytes(env, p))));
  if (!read) return null;
  // The flat lay and the model may read at the same time: both follow the list stored first.
  await run(
    env.DB,
    "UPDATE sources SET picks = json_set(picks, '$.read', json(?)) WHERE id = ? AND picks IS NOT NULL AND COALESCE(json_extract(picks, '$.read.of'), '') != ?",
    JSON.stringify(read),
    id,
    of,
  );
  return (await stored()) ?? read;
}

/** A JPEG that a camera stored turned: its pixels do not lie the way the picture is seen. */
export function isTurned(bytes: ArrayBuffer): boolean {
  const v = new DataView(bytes);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return false;
  for (let at = 2; at + 4 <= v.byteLength && v.getUint8(at) === 0xff;) {
    const marker = v.getUint8(at + 1);
    if (marker === 0xda) return false;
    const next = at + 2 + v.getUint16(at + 2);
    // "Exif", then a TIFF header and its first directory.
    if (marker === 0xe1 && at + 18 <= v.byteLength && v.getUint32(at + 4) === 0x45786966) {
      const tiff = at + 10;
      const little = v.getUint16(tiff) === 0x4949;
      const dir = tiff + v.getUint32(tiff + 4, little);
      const count = dir + 2 <= v.byteLength ? v.getUint16(dir, little) : 0;
      for (let i = 0; i < count && dir + 14 + i * 12 <= v.byteLength; i++)
        if (v.getUint16(dir + 2 + i * 12, little) === 0x0112)
          return v.getUint16(dir + 10 + i * 12, little) !== 1;
      return false;
    }
    at = next;
  }
  return false;
}

async function sizeOf(images: ImagesBinding, bytes: ArrayBuffer) {
  const info = await images.info(new Blob([bytes]).stream());
  if (!("width" in info)) throw new Error("No size.");
  return info;
}

/** Cuts the box out. Null when the result is not exactly the cut that was asked for. */
async function cut(
  images: ImagesBinding,
  bytes: ArrayBuffer,
  box: number[],
  size: { width: number; height: number },
): Promise<ArrayBuffer | null> {
  const [top, left, bottom, right] = box;
  const x = Math.round((left / 1000) * size.width);
  const y = Math.round((top / 1000) * size.height);
  const width = Math.round((right / 1000) * size.width) - x;
  const height = Math.round((bottom / 1000) * size.height) - y;
  const out = await images
    .input(new Blob([bytes]).stream())
    .transform({ trim: { left: x, top: y, width, height } })
    .transform({ width: MAX_EDGE, height: MAX_EDGE, fit: "scale-down" })
    .output({ format: "image/jpeg", quality: 94 });
  const result = await out.response().arrayBuffer();
  const got = await sizeOf(images, result);
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const near = (a: number, b: number) => Math.abs(a - b * scale) <= 3;
  return near(got.width, width) && near(got.height, height) ? result : null;
}

/**
 * The main photo closer to the shoes, so that the logo and the texture are large enough to copy.
 * Cut from the original when that lies the same way as the stored reference, which has more detail,
 * otherwise from the reference. The team's photo is never changed: the copy is kept beside it.
 */
export async function closerPhoto(env: Env, s: ShoeSource, box: number[] | null): Promise<string> {
  const whole = s.reference_key || s.key;
  const crop = shoeCrop(box);
  if (!env.PHOTOS || !crop) return whole;
  const key = `${s.key}.shoes-${crop.join("-")}.jpg`;
  try {
    if (await env.BUCKET.head(key)) return key;
    const reference = await env.BUCKET.get(whole);
    if (!reference) return whole;
    const small = await reference.arrayBuffer();
    const seen = await sizeOf(env.PHOTOS, small);
    let result: ArrayBuffer | null = null;
    if (s.reference_key && s.reference_key !== s.key)
      try {
        const original = await (await env.BUCKET.get(s.key))?.arrayBuffer();
        if (original && !isTurned(original)) {
          const size = await sizeOf(env.PHOTOS, original);
          const ratio = size.width / size.height / (seen.width / seen.height);
          if (Math.abs(ratio - 1) < 0.01) result = await cut(env.PHOTOS, original, crop, size);
        }
      } catch (e) {
        // A format or size the image service does not take: the reference is used.
        console.error("[shoe crop] original", errorMessage(e).slice(0, 200));
      }
    result ??= await cut(env.PHOTOS, small, crop, seen);
    if (!result) {
      console.error("[shoe crop] unexpected size, whole photo used");
      return whole;
    }
    await env.BUCKET.put(key, result, { httpMetadata: { contentType: "image/jpeg" } });
    return key;
  } catch (e) {
    console.error("[shoe crop]", errorMessage(e).slice(0, 200));
    return whole;
  }
}

/** Storage keys of the photos of one pair, main photo first, and the list of what they show. */
export async function shoeFiles(
  env: Env,
  photos: ShoeSource[],
): Promise<{ keys: string[]; details: string }> {
  const read = await storedRead(env, photos);
  return {
    keys: [
      await closerPhoto(env, photos[0], read?.box ?? null),
      ...photos.slice(1).map((p) => p.reference_key || p.key),
    ],
    details: read?.text ?? "",
  };
}
