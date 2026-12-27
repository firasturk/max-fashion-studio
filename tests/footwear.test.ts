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
  needsMatch,
  parseFootRead,
  parseMatch,
  parseShoeSort,
  pickSpread,
  shoeRoles,
  type FootPicks,
} from "../shared/footwear";
import { sanitizeChildPrompt, sanitizePrompt } from "../shared/safety";
import { estimateCost } from "../shared/pricing";
import { FOOT_CATEGORIES } from "../server/collections";
import { finish } from "../server/review";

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
