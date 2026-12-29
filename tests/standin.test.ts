import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { store, connected, notify } = vi.hoisted(() => ({
  store: new Map<string, string>(),
  connected: { value: true },
  notify: vi.fn(async () => {}),
}));

vi.mock("../server/settings", async (original) => ({
  ...(await original<typeof import("../server/settings")>()),
  getSetting: vi.fn(async (_env: unknown, key: string) => store.get(key) ?? null),
  setSetting: vi.fn(async (_env: unknown, key: string, value: string) => void store.set(key, value)),
  deleteSetting: vi.fn(async (_env: unknown, key: string) => void store.delete(key)),
}));
vi.mock("../server/video", async (original) => ({
  ...(await original<typeof import("../server/video")>()),
  videoConnected: vi.fn(async () => connected.value),
}));
vi.mock("../server/notify", () => ({ notify }));

import {
  clearGoogleEmpty,
  effectiveConfig,
  googleEmpty,
  markGoogleEmpty,
} from "../server/engine";
import type { Env } from "../server/env";
import { StudioError } from "../server/errors";
import { HFM_NANO_BANANA_PRO, HFM_SEEDREAM } from "../server/hfmcp";
import { DEFAULT_CONFIG, type Config } from "../shared/config";

const env = {} as Env;
const empty = new StudioError(
  "Google request failed (402): Your prepayment credits are depleted. Please go to AI Studio to manage your billing.",
  502,
  true,
);
const google: Config = { ...DEFAULT_CONFIG, model: "gemini-3-pro-image", economy: true };
type Task = Parameters<typeof effectiveConfig>[2];
const task = (over: Partial<Task> = {}) => ({ model: null, attempts: 0, ...over }) as Task;

describe("Google's balance runs out", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T12:00:00Z"));
    store.clear();
    notify.mockClear();
    connected.value = true;
  });
  afterEach(() => vi.useRealTimers());

  it("leaves a Google batch on Google while the balance is fine", async () => {
    expect(await googleEmpty(env)).toBeNull();
    expect(await effectiveConfig(env, google, task())).toEqual(google);
  });

  it("moves Google images to the Higgsfield account, and says so once", async () => {
    await markGoogleEmpty(env, empty);
    // Other images hit the same empty balance in the same second.
    await markGoogleEmpty(env, empty);
    await markGoogleEmpty(env, empty);
    expect(notify).toHaveBeenCalledTimes(1);
    const noted = (await googleEmpty(env))?.message ?? "";
    expect(noted).toContain("prepayment credits are depleted");
    // Whichever call found the empty balance, the note reads as one to the prompt writer's stand-ins.
    expect(noted).toMatch(/credits are used up/);

    const first = await effectiveConfig(env, google, task());
    expect(first.model).toBe(HFM_NANO_BANANA_PRO);
    // Economy is Google's Flex tier; it means nothing on another engine.
    expect(first.economy).toBe(false);
    expect(first.ratio).toBe(google.ratio);
    // The automatic second try of an image goes to the other model.
    expect((await effectiveConfig(env, google, task({ attempts: 1 }))).model).toBe(HFM_SEEDREAM);
    // The batch's own settings are never rewritten.
    expect(google.model).toBe("gemini-3-pro-image");
  });

  it("moves an image a refusal had sent to another Google model as well", async () => {
    await markGoogleEmpty(env, empty);
    const cfg = await effectiveConfig(env, google, task({ model: "gemini-3.1-flash-image" }));
    expect(cfg.model).toBe(HFM_NANO_BANANA_PRO);
  });

  it("touches nothing that is not on Google", async () => {
    await markGoogleEmpty(env, empty);
    const openai: Config = { ...DEFAULT_CONFIG, model: "gpt-image-2" };
    expect(await effectiveConfig(env, openai, task())).toEqual(openai);
    const picked: Config = { ...DEFAULT_CONFIG, model: HFM_SEEDREAM };
    expect((await effectiveConfig(env, picked, task({ attempts: 1 }))).model).toBe(HFM_SEEDREAM);
    const moved = await effectiveConfig(
      env,
      google,
      task({ model: "fal/bytedance/seedream/v5/pro/edit" }),
    );
    expect(moved.model).toBe("fal/bytedance/seedream/v5/pro/edit");
  });

  it("stays on Google when the Higgsfield account is not connected", async () => {
    connected.value = false;
    await markGoogleEmpty(env, empty);
    expect(await googleEmpty(env)).not.toBeNull();
    expect(await effectiveConfig(env, google, task())).toEqual(google);
    expect(notify).not.toHaveBeenCalled();
  });

  it("tries Google again after ten minutes, and stays switched if it is still empty", async () => {
    await markGoogleEmpty(env, empty);
    vi.advanceTimersByTime(9 * 60_000);
    expect((await effectiveConfig(env, google, task())).model).toBe(HFM_NANO_BANANA_PRO);
    vi.advanceTimersByTime(2 * 60_000);
    expect((await effectiveConfig(env, google, task())).model).toBe("gemini-3-pro-image");
    // Still empty: switched again, without a second notification for the same outage.
    await markGoogleEmpty(env, empty);
    expect((await effectiveConfig(env, google, task())).model).toBe(HFM_NANO_BANANA_PRO);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("notifies again for a new outage", async () => {
    await markGoogleEmpty(env, empty);
    vi.advanceTimersByTime(3 * 60 * 60_000);
    await markGoogleEmpty(env, empty);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("goes back to Google at once when the key is saved again", async () => {
    await markGoogleEmpty(env, empty);
    await clearGoogleEmpty(env);
    expect(await googleEmpty(env)).toBeNull();
    expect(await effectiveConfig(env, google, task())).toEqual(google);
  });
});
