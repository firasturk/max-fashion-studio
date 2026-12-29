import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../server/settings", async (original) => ({
  ...(await original<typeof import("../server/settings")>()),
  getSetting: vi.fn(async (_env: unknown, key: string) =>
    key === "hf_tokens"
      ? JSON.stringify({ access: "token-1", refresh: null, expires: Date.now() + 3_600_000 })
      : null,
  ),
  setSetting: vi.fn(async () => {}),
  deleteSetting: vi.fn(async () => {}),
}));

import {
  HFM_MODELS,
  HFM_NANO_BANANA_PRO,
  HFM_SEEDREAM,
  decodeHfmHandle,
  encodeHfmHandle,
  hfmError,
  hfmJobStates,
  hfmModelId,
  hfmRatio,
  hfmResolution,
  imageJobIdOf,
  imageJobStateOf,
  isHfmModel,
  standInModel,
  submitHfmImage,
} from "../server/hfmcp";
import type { Env } from "../server/env";
import { StudioError, creditsMessage, isCreditsDepleted, isRateLimit } from "../server/errors";
import { isContentPolicyError } from "../shared/safety";

const JOB = "39ec9f15-2c6a-4dd8-91d0-fe52450a63cd";
const MEDIA = ["41d0879e-10c8-4997-8711-6c341f3a466c", "a2c8cf2e-4f1d-488b-84b7-ca9f4c763d87"];

describe("images on the Higgsfield account", () => {
  it("offers Seedream 5.5 and Nano Banana Pro under their own prefix", () => {
    expect(HFM_MODELS.map((m) => m.slug)).toEqual([HFM_SEEDREAM, HFM_NANO_BANANA_PRO]);
    expect(HFM_MODELS[0].name).toContain("Seedream 5.5");
    expect(isHfmModel(HFM_SEEDREAM)).toBe(true);
    expect(isHfmModel("gemini-3-pro-image")).toBe(false);
    expect(isHfmModel("nano-banana-pro")).toBe(false);
    expect(hfmModelId(HFM_SEEDREAM)).toBe("seedream_5_5");
    expect(hfmModelId(HFM_NANO_BANANA_PRO)).toBe("nano_banana_pro");
    // The slug has to pass the studio's model-slug check.
    for (const m of HFM_MODELS) expect(m.slug).toMatch(/^[\w./-]+$/);
  });

  it("keeps the frame, or takes the nearest one Seedream has", () => {
    for (const r of ["2:3", "3:4", "1:1"]) expect(hfmRatio(HFM_SEEDREAM, r)).toBe(r);
    expect(hfmRatio(HFM_SEEDREAM, "4:5")).toBe("3:4");
    expect(hfmRatio(HFM_SEEDREAM, "5:4")).toBe("4:3");
    expect(hfmRatio(HFM_NANO_BANANA_PRO, "4:5")).toBe("4:5");
    expect(hfmResolution("1K")).toBe("1k");
    expect(hfmResolution("2K")).toBe("2k");
    expect(hfmResolution("4K")).toBe("4k");
  });

  it("stands in with Nano Banana Pro first and Seedream 5.5 for the second try", () => {
    expect(standInModel(0)).toBe(HFM_NANO_BANANA_PRO);
    expect(standInModel(1)).toBe(HFM_SEEDREAM);
    expect(standInModel(2)).toBe(HFM_SEEDREAM);
  });

  it("remembers the model and the job in the request id", () => {
    const handle = encodeHfmHandle(HFM_SEEDREAM, JOB);
    expect(handle.startsWith("hfm:")).toBe(true);
    expect(decodeHfmHandle(handle)).toEqual({ model: HFM_SEEDREAM, jobId: JOB });
  });

  it("finds the job id wherever the answer carries it", () => {
    expect(imageJobIdOf({ jobs: [{ index: 0, job_id: JOB, status: "pending" }] })).toBe(JOB);
    expect(imageJobIdOf({ results: [{ id: JOB, type: "image" }] })).toBe(JOB);
    expect(imageJobIdOf({ wait_args: { jobs: [{ index: 0, job_id: JOB }] } })).toBe(JOB);
    expect(imageJobIdOf({ job_ids: [JOB] })).toBe(JOB);
    expect(imageJobIdOf({ job_id: JOB })).toBe(JOB);
    // A question back instead of a job (nothing was submitted) is not a job.
    expect(imageJobIdOf({ unlim_choice: { question: "Use the allowance?" } })).toBeNull();
    expect(imageJobIdOf({ text: "no id here" })).toBeNull();
    expect(imageJobIdOf(null)).toBeNull();
  });

  it("reads a job as pending, finished or failed", () => {
    const pending = { jobs: [{ index: 0, job_id: JOB, status: "in_progress", type: "image" }] };
    expect(imageJobStateOf(pending, JOB)).toEqual({ state: "pending" });
    const result_url = `https://d8j0ntlcm91z4.cloudfront.net/user_x/hf_20261218_085254_${JOB}.png`;
    const done = { jobs: [{ index: 0, job_id: JOB, status: "completed", result_url }] };
    expect(imageJobStateOf(done, JOB)).toEqual({ state: "done", url: result_url });
    // Another job's answer never finishes this one.
    expect(imageJobStateOf(done, MEDIA[0])).toEqual({ state: "pending" });
    const failed = imageJobStateOf({ jobs: [{ job_id: JOB, status: "failed", error: "boom" }] }, JOB);
    expect(failed).toMatchObject({ state: "failed", retryable: true });
    const refused = imageJobStateOf({ jobs: [{ job_id: JOB, status: "nsfw" }] }, JOB);
    expect(refused).toMatchObject({ state: "failed", retryable: false });
    // The engine moves a refused photo by this wording.
    expect(refused.state === "failed" && isContentPolicyError(refused.message)).toBe(true);
  });

  it("turns Higgsfield's words into errors the engine understands", () => {
    const empty = hfmError(new StudioError("Higgsfield: Not enough credits to run this model", 502));
    expect(isCreditsDepleted(empty)).toBe(true);
    expect(empty.fatal).toBe(true);
    expect(creditsMessage(empty)).toContain("Higgsfield's prepaid balance is empty");
    expect(isRateLimit(hfmError(new StudioError("Higgsfield: too many concurrent jobs", 502)))).toBe(
      true,
    );
    const other = hfmError(new StudioError("Higgsfield: the request was refused", 502));
    expect(isCreditsDepleted(other)).toBe(false);
    expect(isRateLimit(other)).toBe(false);
  });
});

describe("the Higgsfield conversation", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Answers MCP calls like the server does, and records the tool calls. */
  function fakeServer(answer: (tool: string, args: Record<string, unknown>) => unknown) {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer token-1");
      const body = JSON.parse(String(init?.body)) as {
        id?: number;
        method: string;
        params?: { name: string; arguments: Record<string, unknown> };
      };
      if (body.method !== "tools/call")
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), {
          headers: { "content-type": "application/json", "mcp-session-id": "s1" },
        });
      calls.push({ tool: body.params!.name, args: body.params!.arguments });
      let result: unknown;
      try {
        result = { structuredContent: answer(body.params!.name, body.params!.arguments) };
      } catch (e) {
        result = { isError: true, content: [{ type: "text", text: (e as Error).message }] };
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  const job = {
    model: HFM_SEEDREAM,
    prompt: "Use the attached image as the single source of truth for the outfit.",
    imageUrls: ["https://studio.test/api/public/object?k=a", "https://studio.test/api/public/object?k=b"],
    aspectRatio: "4:5",
    size: "2K",
    useCase: "portrait_fashion",
  };

  it("hands the photos over by link, then starts one image paid from credits", async () => {
    let n = 0;
    const calls = fakeServer((tool) =>
      tool === "media_import_url"
        ? { media_id: MEDIA[n++] }
        : { jobs: [{ index: 0, job_id: JOB, status: "pending" }] },
    );
    const handle = await submitHfmImage({} as Env, job);
    expect(decodeHfmHandle(handle)).toEqual({ model: HFM_SEEDREAM, jobId: JOB });
    expect(calls.map((c) => c.tool)).toEqual(["media_import_url", "media_import_url", "generate_image"]);
    expect(calls[0].args).toEqual({ url: job.imageUrls[0], type: "image" });
    expect(calls[2].args.params).toEqual({
      model: "seedream_5_5",
      prompt: job.prompt,
      aspect_ratio: "3:4",
      resolution: "2k",
      medias: MEDIA.map((value) => ({ role: "image_references", value })),
      use_case: "portrait_fashion",
      count: 1,
      use_unlim: false,
    });
  });

  it("says so when the account has no credits left", async () => {
    fakeServer((tool) => {
      if (tool === "media_import_url") return { media_id: MEDIA[0] };
      throw new Error("Insufficient credits for this generation");
    });
    const failure = await submitHfmImage({} as Env, job).catch((e: unknown) => e);
    expect(isCreditsDepleted(failure)).toBe(true);
  });

  it("does not take an answer without a job for a started image", async () => {
    fakeServer((tool) =>
      tool === "media_import_url" ? { media_id: MEDIA[0] } : { unlim_choice: { question: "?" } },
    );
    await expect(submitHfmImage({} as Env, job)).rejects.toThrow(/did not start the image/);
  });

  it("asks about every job in flight in one call", async () => {
    const url = "https://d8j0ntlcm91z4.cloudfront.net/user_x/a.png";
    const calls = fakeServer(() => ({
      jobs: [
        { index: 0, job_id: JOB, status: "completed", result_url: url },
        { index: 1, job_id: MEDIA[0], status: "in_progress" },
      ],
    }));
    const states = await hfmJobStates({} as Env, [JOB, MEDIA[0]]);
    expect(calls).toHaveLength(1);
    expect(calls[0].args.timeout_seconds).toBe(0);
    expect(states.get(JOB)).toEqual({ state: "done", url });
    expect(states.get(MEDIA[0])).toEqual({ state: "pending" });
  });
});

/** A database that only knows the renewal lock: one claim at a time, as the real statement does. */
function lockDb() {
  let held = 0;
  return {
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => ({
        run: async () => {
          if (sql.startsWith("INSERT INTO settings")) {
            const [, t, stale] = params as [string, number, number];
            if (held >= stale) return { meta: { changes: 0 } };
            held = t;
            return { meta: { changes: 1 } };
          }
          held = 0;
          return { meta: { changes: 1 } };
        },
      }),
    }),
  };
}

describe("the Higgsfield sign-in", () => {
  afterEach(() => vi.unstubAllGlobals());

  const job = {
    model: HFM_SEEDREAM,
    prompt: "p",
    imageUrls: ["https://studio.test/api/public/object?k=a"],
    aspectRatio: "3:4",
    size: "2K",
    useCase: "portrait_fashion",
  };

  it("is renewed once when several images need it in the same moment", async () => {
    const settings = await import("../server/settings");
    let stored = JSON.stringify({ access: "old", refresh: "r1", expires: Date.now() - 1000 });
    vi.mocked(settings.getSetting).mockImplementation(async (_env, key) =>
      key === "hf_tokens" ? stored : null,
    );
    vi.mocked(settings.setSetting).mockImplementation(async (_env, key, value) => {
      if (key === "hf_tokens") stored = value;
    });
    const renewals: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).includes("/oauth2/token")) {
          const used = new URLSearchParams(String(init?.body)).get("refresh_token") ?? "";
          renewals.push(used);
          await new Promise((r) => setTimeout(r, 50));
          // A refresh token works once; a second use cancels the sign-in on Higgsfield's side.
          if (used !== "r1" || renewals.length > 1)
            return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
          return new Response(
            JSON.stringify({ access_token: "new", refresh_token: "r2", expires_in: 3600 }),
          );
        }
        expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer new");
        const body = JSON.parse(String(init?.body)) as {
          id?: number;
          method: string;
          params?: { name: string };
        };
        const result =
          body.method !== "tools/call"
            ? {}
            : {
                structuredContent:
                  body.params!.name === "media_import_url"
                    ? { media_id: MEDIA[0] }
                    : { jobs: [{ index: 0, job_id: JOB, status: "pending" }] },
              };
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const env = { DB: lockDb() } as unknown as Env;
    const handles = await Promise.all([
      submitHfmImage(env, job),
      submitHfmImage(env, job),
      submitHfmImage(env, job),
    ]);
    expect(handles).toHaveLength(3);
    expect(renewals).toEqual(["r1"]);
    expect(JSON.parse(stored).refresh).toBe("r2");
  });

  it("is forgotten when Higgsfield rejects it for good, and nothing is submitted", async () => {
    const settings = await import("../server/settings");
    vi.mocked(settings.getSetting).mockImplementation(async (_env, key) =>
      key === "hf_tokens"
        ? JSON.stringify({ access: "old", refresh: "dead", expires: Date.now() - 1000 })
        : null,
    );
    vi.mocked(settings.deleteSetting).mockClear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        // Only the token endpoint may be reached: nothing is submitted without a sign-in.
        expect(String(url)).toContain("/oauth2/token");
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }),
    );
    const env = { DB: lockDb() } as unknown as Env;
    const failure = (await submitHfmImage(env, job).catch((e: unknown) => e)) as StudioError;
    expect(failure.status).toBe(428);
    expect(failure.message).toMatch(/Sign in again on the Video page/);
    // The studio then shows "not connected" and offers the sign-in again.
    expect(settings.deleteSetting).toHaveBeenCalledWith(expect.anything(), "hf_tokens");
  });
});
