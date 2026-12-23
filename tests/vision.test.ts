import { describe, expect, it } from "vitest";
import type { Env } from "../server/env";
import { answerVision, visionGoogle } from "../server/vision";

const refused = () =>
  Response.json(
    { error: { message: "User location is not supported for the API use." } },
    { status: 400 },
  );
const answered = () => Response.json({ output_text: '{"pack":true}' });
const photo = { bytes: new Uint8Array([1, 2, 3]).buffer as ArrayBuffer, mime: "image/jpeg" };

/** A studio whose runner objects reach Google from the location they were asked for. */
function studio(google: Record<string, () => Response>) {
  const used: string[] = [];
  const sent: string[] = [];
  const env = { GOOGLE_PREFER: "key", GEMINI_API_KEY: "test" } as unknown as Env;
  env.RUNNER = {
    newUniqueId: () => ({}),
    get: (_id: unknown, o: { locationHint: string }) => ({
      fetch: (url: string, init: RequestInit) => {
        used.push(o.locationHint);
        return answerVision(env, new Request(url, init), (async (_u: string, i: RequestInit) => {
          sent.push(String(i.body));
          return google[o.locationHint]();
        }) as unknown as typeof fetch);
      },
    }),
  } as unknown as Env["RUNNER"];
  const ask = (here: () => Response) =>
    visionGoogle(env, { key: "test" }, "Sort these", [photo], {}, (async () =>
      here()) as unknown as typeof fetch);
  return { ask, used, sent };
}

describe("photo reading when Google refuses the location", () => {
  it("asks from where the request is when Google accepts it", async () => {
    const s = studio({});
    expect(await s.ask(answered)).toBe('{"pack":true}');
    expect(s.used).toEqual([]);
  });
  it("asks again from the US, with the same question and photos", async () => {
    const s = studio({ enam: answered });
    expect(await s.ask(refused)).toBe('{"pack":true}');
    expect(s.used).toEqual(["enam"]);
    expect(s.sent[0]).toContain("Sort these");
    expect(s.sent[0]).toContain('"data":"AQID"');
    expect(s.sent[0]).toContain("image/jpeg");
  });
  it("tries the second US location, then reports Google's refusal", async () => {
    const s = studio({ enam: refused, wnam: answered });
    expect(await s.ask(refused)).toBe('{"pack":true}');
    const none = studio({ enam: refused, wnam: refused });
    await expect(none.ask(refused)).rejects.toThrow(/location is not supported/);
    expect(none.used).toEqual(["enam", "wnam"]);
  });
  it("does not repeat any other failure", async () => {
    const s = studio({ enam: answered });
    await expect(s.ask(() => new Response("bad", { status: 400 }))).rejects.toThrow(/400/);
    expect(s.used).toEqual([]);
  });
});
