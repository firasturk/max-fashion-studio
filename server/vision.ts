/**
 * Google's look at photos (sorting, reading references), wherever the request came in. Google
 * refuses requests from some Cloudflare locations; a refused one is asked again from the US.
 */
import type { Env } from "./env";
import { StudioError, errorMessage } from "./errors";
import { askVisionGoogle } from "./editorial";
import { resolveGoogleAuth } from "./settings";
import type { GoogleAuth } from "./vertex";
import type { ImageBytes } from "./openai";

/** Where runner objects are created: Google serves these locations. */
export const RUNNER_LOCATIONS = ["enam", "wnam"] as const;

export const VISION_URL = "https://runner/vision";

export const isRegionRefusal = (e: unknown) => /location is not supported/i.test(errorMessage(e));

export async function visionGoogle(
  env: Env,
  google: GoogleAuth,
  instruction: string,
  images: ImageBytes[],
  schema: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  let refusal: unknown;
  try {
    return await askVisionGoogle(google, instruction, images, schema, fetchImpl);
  } catch (e) {
    if (!env.RUNNER || !isRegionRefusal(e)) throw e;
    refusal = e;
  }
  for (const locationHint of RUNNER_LOCATIONS) {
    // A new object each time: an existing one stays where it was first created.
    const stub = env.RUNNER.get(env.RUNNER.newUniqueId(), { locationHint });
    const form = new FormData();
    form.set("ask", JSON.stringify({ instruction, schema }));
    for (const img of images) form.append("image", new Blob([img.bytes], { type: img.mime }));
    const r = await stub.fetch(VISION_URL, { method: "POST", body: form });
    const d = (await r.json()) as { text?: string; error?: string };
    if (r.ok) return d.text ?? "";
    const e = new StudioError(d.error ?? "Google did not answer.", r.status);
    if (!isRegionRefusal(e)) throw e;
    console.error(`[vision] Google refused ${locationHint} as well`);
    refusal = e;
  }
  throw refusal;
}

/** The runner's side: asks Google from where the object lives. The key is read here, never sent. */
export async function answerVision(
  env: Env,
  request: Request,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  try {
    const form = await request.formData();
    const { instruction, schema } = JSON.parse(String(form.get("ask"))) as {
      instruction: string;
      schema: unknown;
    };
    const images = await Promise.all(
      (form.getAll("image") as unknown as File[]).map(async (f) => ({
        bytes: await f.arrayBuffer(),
        mime: f.type,
      })),
    );
    const google = (await resolveGoogleAuth(env)).auth;
    if (!google) throw new StudioError("Google is not connected.", 428);
    return Response.json({
      text: await askVisionGoogle(google, instruction, images, schema, fetchImpl),
    });
  } catch (e) {
    return Response.json(
      { error: errorMessage(e) },
      { status: e instanceof StudioError ? e.status : 502 },
    );
  }
}
