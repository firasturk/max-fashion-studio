/**
 * Automated review of a generated image against its source: person bounding box (centering),
 * product differences, and, when an identity image is supplied, whether it is the same face.
 * Uses Google (Gemini Flash) when a key exists, otherwise OpenAI (GPT-4.1 vision).
 */
import type { QA } from "@shared/types";
import { StudioError } from "./errors";
import type { ImageBytes } from "./openai";
import { GOOGLE_TEXT_MODELS } from "./editorial";
import { isVertexAuth, vertexText, type GoogleAuth } from "./vertex";

const SCHEMA = {
  type: "object",
  properties: {
    found: { type: "boolean" },
    count: { type: "integer" },
    box: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4 },
    productConcern: { type: "boolean" },
    sameFace: { type: "boolean" },
    notes: { type: "string" },
  },
  required: ["found", "count", "box", "productConcern", "sameFace", "notes"],
};

function toBase64(bytes: ArrayBuffer): string {
  let s = "";
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 0x8000)
    s += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(s);
}

const SHOE_SCHEMA = {
  type: "object",
  properties: {
    ...SCHEMA.properties,
    logoWrong: { type: "boolean" },
    differences: { type: "array", items: { type: "string" } },
  },
  required: [...SCHEMA.required, "logoWrong", "differences"],
};

export interface ReviewJob {
  /** The product photo; for shoes every photo of the pair, main photo first. */
  originals: ImageBytes[];
  result: ImageBytes;
  subject: ReviewSubject;
  identity?: ImageBytes;
  /** Shoes: what was read from the product photos. */
  details?: string;
}

export function manualQA(
  notes = "Automatic review not configured. Compare with the original manually.",
): QA {
  return { found: false, count: 0, box: [], productConcern: false, notes, automated: false };
}

/** What the result shows, and so what the review looks for. */
export type ReviewSubject = "garment" | "fabric" | "shoes" | "shoes-worn";

const isShoes = (s: ReviewSubject) => s === "shoes" || s === "shoes-worn";
/** Images without a person to centre, or whose crop shows only part of one. */
const uncentred = (s: ReviewSubject) => s === "fabric" || isShoes(s);

export function shoeInstruction(worn: boolean, photos: number, details?: string): string {
  const originals = photos > 1 ? `Images 1 to ${photos}: product photos` : "Image 1: product photo";
  return `${originals} of the original pair of shoes. Image ${photos + 1}: the result to assess, ${worn ? "a model from the waist down wearing exactly these shoes" : "a lifestyle photo of exactly these shoes without a person"}. The background, position, viewing angle and light may differ; the shoes themselves may not.${details ? ` Read from the product photos: ${details}` : ""} Compare the shoes in the result with the product photos part by part: shape, upper material and texture, toe, closure, heel and collar, lining and insole, sole, colours, and every logo or lettering. Judge only what can be seen in the result: a part that is hidden or turned away is not a difference. Return JSON: found (boolean, a person or part of a person is visible in the result), count (people), box [ymin,xmin,ymax,xmax] of the person normalised 0..1000 (use [0,0,0,0] when none), logoWrong (true if the result shows a logo, symbol or lettering that the product photos do not show, a changed one, or one of another brand), differences (list of at most 6, most important first, each a few plain words that name the part and what is wrong, such as "sole: flatter, without the waves"; also anything added that the product photos do not show; an empty list when the shoes are the same), productConcern (true if there is any difference, if logoWrong is true, if a shoe is cropped, hidden, missing or duplicated, ${worn ? "if a face is visible, or if feet or legs look wrong" : "or if a person, foot or hand appears"}), sameFace (always true), notes (one short sentence naming what is wrong).`;
}

function instruction(job: ReviewJob): string {
  const { subject, identity } = job;
  if (isShoes(subject))
    return shoeInstruction(subject === "shoes-worn", job.originals.length, job.details);
  const fabric = subject === "fabric";
  const images = identity
    ? "Image 1: original garment. Image 2: identity reference (the face the model in the result must have; it may be a sheet with several views of that one person). Image 3: the result to assess."
    : "Image 1: original garment. Image 2: the result to assess.";
  return (
    `${images} Return JSON: found (boolean, a person is visible in the result), count (people), box [ymin,xmin,ymax,xmax] of the ENTIRE person including clothes normalised 0..1000 (use [0,0,0,0] when none), productConcern (true if colour, pattern, print, seams, length or garment construction differ from image 1), sameFace (${identity ? "true only if the result shows the same person's face as the identity reference" : "always true"}), notes (one short sentence). ` +
    (fabric
      ? "This card should be a fabric macro with NO person; set found=false and productConcern=true if a person or mannequin appears."
      : "Do not invent a box if no person is detectable.")
  );
}

type Answer = Omit<QA, "automated"> & { logoWrong?: boolean };

/** Any difference found is a concern, and the note names all of them. */
function shoeAnswer({ logoWrong, ...q }: Answer): Answer {
  const differences = (Array.isArray(q.differences) ? q.differences : [])
    .map((d) => String(d).trim().slice(0, 160))
    .filter(Boolean)
    .slice(0, 6);
  if (logoWrong && !differences.some((d) => /logo|letter|brand|symbol|print/i.test(d)))
    differences.unshift("logo: not the one in the product photos");
  return {
    ...q,
    differences,
    productConcern: q.productConcern || differences.length > 0,
    notes: differences.length ? `${differences.join("; ")}.` : q.notes,
  };
}

export function finish(answer: Answer, subject: ReviewSubject): QA {
  const q = isShoes(subject) ? shoeAnswer(answer) : answer;
  const badBox =
    !Array.isArray(q.box) ||
    q.box.length !== 4 ||
    q.box.some((x) => !Number.isFinite(x) || x < 0 || x > 1000) ||
    (q.found && (q.box[0] >= q.box[2] || q.box[1] >= q.box[3]));
  if (q.found && badBox) throw new StudioError("Review returned invalid bounds.", 502);
  const offset = q.found ? Math.abs((q.box[1] + q.box[3]) / 2 - 500) / 10 : 100;
  return {
    ...q,
    offset,
    centered: uncentred(subject) || (q.found && q.count === 1 && offset <= 1),
    automated: true,
  };
}

const imagesOf = (job: ReviewJob): ImageBytes[] => [
  ...job.originals,
  ...(job.identity ? [job.identity] : []),
  job.result,
];

export async function reviewWithGoogle(
  auth: GoogleAuth | string,
  job: ReviewJob,
  fetchImpl: typeof fetch = fetch,
): Promise<QA> {
  const images = imagesOf(job);
  const schema = isShoes(job.subject) ? SHOE_SCHEMA : SCHEMA;
  if (isVertexAuth(auth)) {
    const text = await vertexText(auth.vertex, instruction(job), images, schema, fetchImpl);
    return finish(JSON.parse(text) as Answer, job.subject);
  }
  const key = typeof auth === "string" ? auth : auth.key;
  const input: unknown[] = [
    { type: "text", text: instruction(job) },
    ...images.map((img) => ({ type: "image", mime_type: img.mime, data: toBase64(img.bytes) })),
  ];
  let last: StudioError | null = null;
  for (const model of GOOGLE_TEXT_MODELS) {
    const r = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        model,
        store: false,
        input,
        response_format: { type: "text", mime_type: "application/json", schema },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (r.status === 404) {
      last = new StudioError(`Review model ${model} unavailable.`, 502);
      continue;
    }
    if (!r.ok) throw new StudioError(`Review request failed (${r.status}).`, 502);
    const d = (await r.json()) as {
      status?: string;
      output_text?: string;
      steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
    };
    if (d.status === "failed") throw new StudioError("Review model could not complete.", 502);
    const text =
      d.output_text ??
      (d.steps ?? [])
        .filter((s) => s.type === "model_output")
        .flatMap((s) => s.content ?? [])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
    return finish(JSON.parse(text) as Answer, job.subject);
  }
  throw last ?? new StudioError("No review model available.", 502);
}

export async function reviewWithOpenAI(
  key: string,
  job: ReviewJob,
  fetchImpl: typeof fetch = fetch,
): Promise<QA> {
  const content: unknown[] = [
    { type: "text", text: instruction(job) },
    ...imagesOf(job).map((img) => ({
      type: "image_url",
      image_url: {
        url: `data:${img.mime};base64,${toBase64(img.bytes)}`,
        // The logo and the stitching of shoes are too small to judge in a small copy.
        detail: isShoes(job.subject) ? "high" : "low",
      },
    })),
  ];
  const r = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: "gpt-4.1-mini",
      response_format: { type: "json_object" },
      messages: [{ role: "user", content }],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!r.ok) throw new StudioError(`Review request failed (${r.status}).`, 502);
  const d = (await r.json()) as { choices?: { message?: { content?: string } }[] };
  const text = (d.choices?.[0]?.message?.content ?? "")
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "");
  return finish(JSON.parse(text) as Answer, job.subject);
}
