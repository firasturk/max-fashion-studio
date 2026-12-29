import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, cardsPerSource, validateConfig, type Config } from "../shared/config";
import { configSchema } from "../shared/config-schema";
import { expectedImages, placePicked } from "../shared/baby";
import {
  FOOT_LIBRARY_PATTERNS,
  FOOT_OLD_BACKGROUNDS,
  MAX_EXTRA_ANGLES,
  SHOE_SORT_INSTRUCTION,
  arrangeShoes,
  buildFootwearPrompt,
  changeShoeRole,
  changedCards,
  footBackgrounds,
  footOutfits,
  footReadSchema,
  footReferenceKind,
  footResultName,
  footScenes,
  matchInstruction,
  matchShoesEdit,
  needsMatch,
  parseFootRead,
  parseMatch,
  parseShoeRead,
  parseShoeSort,
  pickSpread,
  shoeCrop,
  shoeRoles,
  type FootPicks,
} from "../shared/footwear";
import { sanitizeChildPrompt, sanitizePrompt } from "../shared/safety";
import { estimateCost } from "../shared/pricing";
import { FOOT_CATEGORIES } from "../server/collections";
import { finish, reviewWithGoogle, reviewWithOpenAI } from "../server/review";
import { closerPhoto, isTurned } from "../server/shoes";
import type { Env } from "../server/env";

const CAT = "c1234abcd";
const config: Config = { ...DEFAULT_CONFIG, mode: "11", input: "flatlay", footCategory: CAT };
const picks: FootPicks = {
  category: CAT,
  outfit: "o1",
  scene: "s1",
  bg: "b1",
  shoe: "White trainer",
  reason: "Sporty",
};

describe("footwear settings", () => {
  it("needs flat lays and a category", () => {
    expect(validateConfig(config)).toBeNull();
    expect(validateConfig({ ...config, footCategory: "" })).toMatch(/category/);
    expect(validateConfig({ ...config, input: "model" })).toMatch(/flat lay/);
    expect(configSchema.parse(config).footCategory).toBe(CAT);
    expect(configSchema.safeParse({ ...config, footCategory: "x' OR 1" }).success).toBe(false);
  });

  it("gives one flat lay and one model per pair, however many photos it has", () => {
    const photos = ["170374972_01.jpg", "170374972_02.jpg", "170374973_front.jpg"].map((name) => ({
      name,
      role: "lead" as const,
    }));
    expect(cardsPerSource({ ...config, count: 5 })).toBe(2);
    expect(expectedImages(config, photos)).toBe(4);
    expect(placePicked(photos, "product").map((p) => p.role)).toEqual(["lead", "part", "lead"]);
    // The grouping of an earlier AI Baby batch does not carry over.
    expect(expectedImages({ ...config, babyOutfit: "all" }, photos)).toBe(4);
  });

  it("names the flat lay _0_1 and the model _0_2", () => {
    expect(footResultName("Shoes/170374972_03.jpg", 1, "jpg")).toBe("Shoes/170374972_0_1.jpg");
    expect(footResultName("170374972_front.jpg", 2, "png")).toBe("170374972_0_2.png");
  });

  it("estimates two images", () => {
    const c = { ...config, model: "gemini-3-pro-image" };
    expect(estimateCost(c, 2).total).toBeCloseTo(0.268);
  });
});

describe("footwear libraries", () => {
  it("knows its own libraries", () => {
    expect(footReferenceKind(footBackgrounds(CAT))).toBe("footbg");
    expect(footReferenceKind(FOOT_OLD_BACKGROUNDS)).toBe("footbg");
    expect(FOOT_LIBRARY_PATTERNS).toContain(footBackgrounds("c________"));
    expect(footReferenceKind(footOutfits(CAT))).toBe("footoutfit");
    expect(footReferenceKind(footScenes(CAT))).toBe("footscene");
    expect(footReferenceKind("foot-outfit-kids")).toBeNull();
    expect(footReferenceKind("baby-standing")).toBeNull();
  });

  it("writes one sentence per fact", () => {
    const keys = footReadSchema("footoutfit").required;
    const text = parseFootRead(
      "footoutfit",
      JSON.stringify(Object.fromEntries(keys.map((k) => [k, `a ${k}. more.`]))),
    );
    expect(text).toContain("Garments: a garments; more.");
    expect(text.split(". ")).toHaveLength(keys.length);
    expect(parseFootRead("footbg", "no json")).toBe("");
  });
});

describe("footwear categories", () => {
  it("own their backgrounds, and never the ones not moved yet", () => {
    const own = FOOT_CATEGORIES.libraries(CAT);
    expect(own).toEqual([footOutfits(CAT), footScenes(CAT), footBackgrounds(CAT)]);
    expect(own).not.toContain(FOOT_OLD_BACKGROUNDS);
  });
});

describe("matching", () => {
  const lists = { outfits: ["jogger", ""], scenes: ["park"], backgrounds: ["stone", "wood"] };

  it("lists every photo by number", () => {
    const text = matchInstruction(lists);
    expect(text).toContain("1. jogger\n2. (not described)");
    expect(text).toContain("2. wood");
  });

  it("drops numbers that do not exist", () => {
    const a = parseMatch(
      JSON.stringify({
        shoe: "Trainer.",
        reason: "Both sporty.",
        outfits: [2, 2, 9, 0, 1],
        scenes: ["1"],
        backgrounds: "x",
      }),
      lists,
    )!;
    expect(a).toEqual({
      shoe: "Trainer",
      reason: "Both sporty",
      outfits: [1, 0],
      scenes: [0],
      backgrounds: [],
    });
    expect(parseMatch("nothing", lists)).toBeNull();
  });

  it("takes the best photo that is used least", () => {
    const lib = ["a", "b", "c"];
    expect(pickSpread([1, 0], lib, new Map())).toBe("b");
    expect(pickSpread([1, 0], lib, new Map([["b", 1]]))).toBe("a");
    expect(
      pickSpread(
        [1, 0],
        lib,
        new Map([
          ["b", 1],
          ["a", 1],
        ]),
      ),
    ).toBe("b");
    expect(pickSpread([], lib, new Map([["a", 1]]))).toBe("b");
  });

  it("asks for a match when a photo is gone or the category changed", () => {
    expect(needsMatch(null, config)).toBe(true);
    expect(needsMatch(picks, config)).toBe(false);
    expect(needsMatch({ ...picks, scene: null }, config)).toBe(true);
    const other = { ...config, footCategory: "cffffffff" };
    expect(needsMatch(picks, other)).toBe(true);
    expect(needsMatch({ ...picks, own: true }, other)).toBe(false);
  });

  it("only remakes the image a change concerns", () => {
    expect(changedCards(picks, picks)).toEqual([]);
    expect(changedCards(picks, { ...picks, bg: "b2" })).toEqual([1]);
    expect(changedCards(picks, { ...picks, outfit: "o2" })).toEqual([2]);
    expect(changedCards(null, picks)).toEqual([1, 2]);
  });
});

describe("main photo and details of a pair", () => {
  const pair = (...roles: ("lead" | "part" | "supporting")[]) =>
    roles.map((role, i) => ({ name: `P/170422202_0${i + 1}.jpg`, role }));

  it("keeps one main photo and four details per pair", () => {
    const all = pair("lead", "lead", "lead", "lead", "lead", "lead", "supporting");
    expect(arrangeShoes(all)).toEqual([
      "lead",
      "part",
      "part",
      "part",
      "part",
      "supporting",
      "supporting",
    ]);
    // Two pairs, in any order of the files.
    const two = [...pair("lead", "lead").reverse(), { name: "170422303_01.jpg", role: "lead" }];
    expect(arrangeShoes(two as typeof all)).toEqual(["part", "lead", "lead"]);
    expect(expectedImages(config, pair(...arrangeShoes(all)))).toBe(2);
  });
  it("gives a pair without a main photo its first detail", () => {
    expect(arrangeShoes(pair("supporting", "part", "part"))).toEqual([
      "supporting",
      "lead",
      "part",
    ]);
    expect(arrangeShoes(pair("supporting", "supporting"))).toEqual(["supporting", "supporting"]);
  });
  it("changes roles by hand", () => {
    const p = pair("lead", "part", "supporting");
    expect(changeShoeRole(p, 2, "lead")).toEqual(["part", "part", "lead"]);
    expect(changeShoeRole(p, 0, "supporting")).toEqual(["supporting", "lead", "supporting"]);
    const full = pair("lead", "part", "part", "part", "part", "supporting");
    expect(changeShoeRole(full, 5, "part")).toBeNull();
    expect(changeShoeRole(full, 5, "lead")).toEqual([
      "supporting",
      "part",
      "part",
      "part",
      "part",
      "lead",
    ]);
    expect(changeShoeRole(full, 1, "lead")!.filter((r) => r === "part")).toHaveLength(4);
  });
  const read = (first: string, best: number, details: unknown[], total = 7) =>
    parseShoeSort(JSON.stringify({ first, best, details }), total);
  it("keeps photo 1 as the main photo when it shows the pair", () => {
    const s = read("pair", 3, [6, 2, 1, 5, 4, 3])!;
    expect(s).toEqual({ main: 0, details: [5, 1, 4, 3] });
    expect(s.details).toHaveLength(MAX_EXTRA_ANGLES);
    expect(shoeRoles(s, 7)[5]).toBe("part");
    expect(shoeRoles(s, 7)[6]).toBe("supporting");
  });
  it("takes another main photo only when photo 1 does not show the pair", () => {
    expect(read("shoe", 3, [1, 3])).toEqual({ main: 2, details: [0] });
    expect(read("shoe", 0, [2])).toEqual({ main: 0, details: [1] });
    expect(read("other", 2, [1, 3])).toEqual({ main: 1, details: [2] });
    expect(read("other", 0, [1, 4, 3])).toEqual({ main: 3, details: [2] });
    expect(read("pair", 9, ["x", 0, 99])).toEqual({ main: 0, details: [] });
    expect(parseShoeSort("sorry", 3)).toBeNull();
    expect(SHOE_SORT_INSTRUCTION).toContain("at most 4");
  });
});

describe("footwear prompt", () => {
  const flat = buildFootwearPrompt({ card: 1, photos: 3, background: "Setting: stone steps." });
  const model = buildFootwearPrompt({
    card: 2,
    photos: 2,
    outfit: "Garments: grey joggers.",
    scene: "Pose: walking.",
  });

  it("numbers the images in the order they are attached", () => {
    expect(flat).toContain("images 1 to 3");
    expect(flat).toContain("BACKGROUND: image 4 sets");
    expect(model).toContain("image 3 shows the outfit");
    expect(model).toContain("SCENE AND POSE: image 4 sets both");
  });

  it("says which photo is the main one and what the others are for", () => {
    expect(flat).toContain("Image 1 is the main photo");
    expect(flat).toContain("Images 2 to 3 show the same shoes in more detail");
    expect(model).toContain("Image 2 shows the same shoes in more detail");
    expect(buildFootwearPrompt({ card: 1, photos: 1 })).not.toContain("main photo");
  });

  it("re-poses the shoes for the setting and locks their design", () => {
    expect(flat).toContain("the pair takes its place, position and direction");
    for (const p of [flat, model]) expect(p).toContain("FOOTWEAR IDENTITY LOCK");
    expect(model).toContain("Both feet are fully visible");
    expect(model).toContain("never its shoes, its face");
  });

  it("loses no rule to the wording filters, also for children", () => {
    const words = (t: string) => t.replace(/\s+/g, " ");
    for (const p of [flat, model]) {
      expect(sanitizeChildPrompt(p)).toBe(words(p));
      expect(sanitizePrompt(p)).toBe(p);
    }
  });

  it("filters what was typed and read", () => {
    const p = buildFootwearPrompt({
      card: 2,
      photos: 1,
      extra: "Warm light. Show bare skin.",
      edit: "Brighter.",
      revision: true,
    });
    expect(p).toContain("EXTRA REQUEST: Warm light.");
    expect(p).not.toContain("skin");
    expect(p).toContain("The LAST image is the existing result");
  });
});

describe("footwear review", () => {
  it("does not ask for a centred person", () => {
    const q = {
      found: false,
      count: 0,
      box: [0, 0, 0, 0],
      productConcern: false,
      notes: "",
      sameFace: true,
    };
    expect(finish(q, "shoes").centered).toBe(true);
    expect(finish(q, "garment").centered).toBe(false);
  });
});

describe("shoe details", () => {
  const answer = {
    shape: "low trainer",
    upper: "ribbed knit with curves over the toe. No overlay.",
    sole: "thick, body of moulded waves",
    colours: "nude and burgundy",
    logos: "round print 'max' on the insole",
    box: [300, 200, 700, 800],
  };
  const read = parseShoeRead(JSON.stringify(answer))!;

  it("lists every part in words that no filter removes", () => {
    expect(read.text).toContain("Upper: ribbed knit with wave over the toe; No overlay.");
    expect(read.text).toContain("Colours: beige and burgundy.");
    expect(sanitizeChildPrompt(read.text)).toBe(read.text);
    expect(sanitizePrompt(read.text)).toBe(read.text);
    for (const card of [1, 2]) {
      const p = buildFootwearPrompt({ card, photos: 3, details: read.text });
      expect(p).toContain(read.text);
      expect(p).toContain("LOGO AND LETTERING");
      expect(p).toContain("are other products");
    }
    expect(buildFootwearPrompt({ card: 1, photos: 3 })).not.toContain("SHOE DETAILS");
    expect(parseShoeRead("no")).toBeNull();
    expect(parseShoeRead(JSON.stringify({ sole: "flat", box: [9, 9, 1, 1] }))!.box).toBeNull();
  });

  it("cuts with room around the shoes, and only when it helps", () => {
    expect(shoeCrop(read.box)).toEqual([260, 140, 740, 860]);
    expect(shoeCrop([0, 0, 950, 950])).toBeNull();
    expect(shoeCrop([10, 10, 50, 50])).toBeNull();
    expect(shoeCrop(null)).toBeNull();
  });

  it("corrects the shoes with what the review found", () => {
    const edit = matchShoesEdit(["sole: flatter.", "logo: another brand"]);
    expect(edit).toContain("Correct this mistake: sole: flatter.");
    const p = buildFootwearPrompt({ card: 1, photos: 2, edit, revision: true });
    expect(p).toContain(edit);
    expect(matchShoesEdit()).not.toContain("Correct this");
  });
});

/** A stored photo is its size as text, so the test can follow what was cut from it. */
function fakeEnv(files: Record<string, string>, trims = true) {
  const enc = new TextEncoder();
  const store = new Map(
    Object.entries(files).map(([k, v]) => [k, enc.encode(v).buffer as ArrayBuffer]),
  );
  const text = async (b: BodyInit) => new Response(b).text();
  const size = (t: string) => {
    const [width, height] = t.split("x").map(Number);
    if (!width || !height) throw new Error("not an image");
    return { width, height };
  };
  const env = {
    BUCKET: {
      head: async (k: string) => store.get(k) ?? null,
      get: async (k: string) =>
        store.has(k) ? { arrayBuffer: async () => store.get(k)!.slice(0) } : null,
      put: async (k: string, v: ArrayBuffer) => void store.set(k, v),
    },
    PHOTOS: {
      info: async (b: ReadableStream) => ({ format: "x", fileSize: 1, ...size(await text(b)) }),
      input: (b: ReadableStream) => {
        const steps: { trim?: { width: number; height: number }; width?: number }[] = [];
        const t = {
          transform: (s: (typeof steps)[0]) => (steps.push(s), t),
          output: async () => {
            let now = size(await text(b));
            for (const s of steps) {
              if (s.trim && trims) now = { width: s.trim.width, height: s.trim.height };
              const by = s.width ? Math.min(1, s.width / Math.max(now.width, now.height)) : 1;
              now = { width: Math.round(now.width * by), height: Math.round(now.height * by) };
            }
            return { response: () => new Response(`${now.width}x${now.height}`) };
          },
        };
        return t;
      },
    },
  } as unknown as Env;
  return { env, read: async (k: string) => text(store.get(k)!) };
}

describe("closer main photo", () => {
  const photo = { id: "s", key: "o/b/1", reference_key: "o/b/1-ref", mime: "image/jpeg" };
  const box = [300, 200, 700, 800];
  it("cuts from the original when it lies the same way", async () => {
    const { env, read } = fakeEnv({ "o/b/1": "4000x3000", "o/b/1-ref": "1600x1200" });
    const key = await closerPhoto(env, photo, box);
    expect(key).toBe("o/b/1.shoes-260-140-740-860.jpg");
    // 2880 x 1440 of the original, instead of 1152 x 576 of the reference.
    expect(await read(key)).toBe("1600x800");
  });
  it("uses the reference when the original is turned or cannot be read", async () => {
    for (const original of ["3000x4000", "heic"]) {
      const { env, read } = fakeEnv({ "o/b/1": original, "o/b/1-ref": "1600x1200" });
      expect(await read(await closerPhoto(env, photo, box))).toBe("1152x576");
    }
  });
  it("keeps the whole photo when nothing was cut", async () => {
    const { env } = fakeEnv({ "o/b/1": "4000x3000", "o/b/1-ref": "1600x1200" }, false);
    expect(await closerPhoto(env, photo, box)).toBe("o/b/1-ref");
    expect(await closerPhoto(env, photo, null)).toBe("o/b/1-ref");
    expect(await closerPhoto({ ...env, PHOTOS: undefined }, photo, box)).toBe("o/b/1-ref");
  });
  it("reads how a camera turned a photo", () => {
    const jpeg = (turn: number) =>
      new Uint8Array([
        0xff,
        0xd8,
        0xff,
        0xe1,
        0,
        34,
        0x45,
        0x78,
        0x69,
        0x66,
        0,
        0,
        0x49,
        0x49,
        0x2a,
        0,
        8,
        0,
        0,
        0,
        1,
        0,
        0x12,
        0x01,
        3,
        0,
        1,
        0,
        0,
        0,
        turn,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0xff,
        0xda,
        0,
        2,
      ]).buffer;
    expect(isTurned(jpeg(6))).toBe(true);
    expect(isTurned(jpeg(1))).toBe(false);
    expect(isTurned(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)).toBe(false);
  });
});

describe("shoe review", () => {
  const q = {
    found: false,
    count: 0,
    box: [0, 0, 0, 0],
    productConcern: false,
    sameFace: true,
    notes: "ok",
  };
  it("flags every difference and always names a wrong logo", () => {
    const a = finish({ ...q, logoWrong: true, differences: ["sole: flatter"] }, "shoes");
    expect(a.productConcern).toBe(true);
    expect(a.notes).toBe("logo: not the one in the product photos; sole: flatter.");
    expect(a).not.toHaveProperty("logoWrong");
    const b = finish({ ...q, logoWrong: false, differences: [] }, "shoes-worn");
    expect([b.productConcern, b.notes]).toEqual([false, "ok"]);
  });
  it("compares the result with every photo of the pair", async () => {
    const image = (n: number) => ({ bytes: new Uint8Array([n]).buffer, mime: "image/png" });
    const job = {
      originals: [image(1), image(2), image(3)],
      result: image(4),
      subject: "shoes" as const,
      details: "Sole: thick.",
    };
    const sent: string[] = [];
    const reply = JSON.stringify({ ...q, logoWrong: false, differences: ["heel: lower"] });
    const f = (async (_u: string, init: RequestInit) => {
      sent.push(String(init.body));
      return Response.json({ output_text: reply, choices: [{ message: { content: reply } }] });
    }) as unknown as typeof fetch;
    for (const qa of [await reviewWithGoogle("k", job, f), await reviewWithOpenAI("k", job, f)])
      expect(qa.differences).toEqual(["heel: lower"]);
    for (const body of sent) {
      expect(body).toContain("Images 1 to 3: product photos");
      expect(body).toContain("Image 4: the result");
      expect(body).toContain("Sole: thick.");
      expect(body.match(/AQ==|Ag==|Aw==|BA==/g)).toEqual(["AQ==", "Ag==", "Aw==", "BA=="]);
    }
    expect(sent[1]).toContain('"detail":"high"');
  });
});
