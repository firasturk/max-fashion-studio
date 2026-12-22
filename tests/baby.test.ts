import { describe, expect, it } from "vitest";
import {
  babyLibrary,
  isBabyLibrary,
  newCollectionId,
  babyPoseFor,
  babyPoses,
  babySourceName,
  buildBabyPrompt,
  expectedImages,
  cardsForSource,
  chosenGender,
  isNotFlatLay,
  packResultName,
  parsePhotoSort,
  placeOutfits,
  parseBabyReference,
  parseOutfitRead,
  type BabyPromptInput,
} from "../shared/baby";
import { configSchema } from "../shared/config-schema";
import { DEFAULT_CONFIG, createsTasks, validateConfig, type Config } from "../shared/config";
import { outputName } from "../shared/naming";
import { sanitizeChildPrompt, sanitizePrompt } from "../shared/safety";

const outfitRoles = (...a: Parameters<typeof placeOutfits>) =>
  placeOutfits(...a).map((p) => p.role);
const config: Config = { ...DEFAULT_CONFIG, mode: "10", input: "flatlay", count: 3 };
const on = (...names: string[]) => names.map((name) => ({ name, selected: true }));

describe("AI Baby outfits", () => {
  it("puts any number of photos of one product number in one outfit", () => {
    const names = Array.from({ length: 7 }, (_, i) => `170374972_0${i + 1}.jpg`);
    expect(outfitRoles(on(...names), "product")).toEqual(["lead", ...Array(6).fill("part")]);
    expect(outfitRoles(on("1/170374972_front.jpg", "1/170374972_back.jpg"), "product")).toEqual([
      "part",
      "lead",
    ]);
  });
  it("leaves unselected photos out and never lets one lead", () => {
    const photos = [
      { name: "170374972_01.jpg", selected: false },
      { name: "170374972_02.jpg", selected: true },
    ];
    expect(outfitRoles(photos, "product")).toEqual(["supporting", "lead"]);
  });
  it("combines different product numbers by folder or as one outfit", () => {
    const set = on("A/170000001_01.jpg", "A/170000002_01.jpg", "B/170000003_01.jpg");
    expect(outfitRoles(set, "product")).toEqual(["lead", "lead", "lead"]);
    expect(outfitRoles(set, "folder")).toEqual(["lead", "part", "lead"]);
    expect(outfitRoles(set, "all")).toEqual(["lead", "part", "part"]);
  });
  it("counts images per outfit, not per photo", () => {
    const photos = ["170374972_01.jpg", "170374972_02.jpg", "170374973_01.jpg"].map((name) => ({
      name,
      role: "lead" as const,
    }));
    expect(expectedImages(config, photos)).toBe(6);
    expect(expectedImages({ ...config, mode: "4" }, photos)).toBe(9);
    expect(createsTasks(config, "part")).toBe(false);
  });
  it("names results product number_0_1", () => {
    for (const n of ["170374972_01.jpg", "170374972_front.jpg", "170374972.png"])
      expect(outputName(babySourceName(n), 1, "jpg")).toBe("170374972_0_1.jpg");
    expect(outputName(babySourceName("Set/170374972_back.jpg"), 2, "jpg")).toBe(
      "Set/170374972_0_2.jpg",
    );
  });
});

describe("AI Baby packs and sets", () => {
  const photo = (name: string, baby: number, selected = true) => ({ name, baby, selected });
  it("scenario 1: a set gives one baby per top and bottom pair", () => {
    const set = [
      photo("170507157_01.jpg", 1),
      photo("170507157_02.jpg", 2),
      photo("170507157_03.jpg", 1),
      photo("170507157_04.jpg", 2),
      photo("170507157_05.jpg", 1, false),
    ];
    expect(placeOutfits(set, "product")).toEqual([
      { role: "lead", baby: 1 },
      { role: "lead", baby: 2 },
      { role: "part", baby: 1 },
      { role: "part", baby: 2 },
      { role: "supporting", baby: null },
    ]);
  });
  it("numbers babies without gaps, and a product with one baby stays normal", () => {
    const at = (...n: number[]) =>
      placeOutfits(
        n.map((b, i) => photo(`170546829_0${i + 1}.jpg`, b)),
        "product",
      ).map((p) => p.baby);
    expect(at(1, 2, 3, 4, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(at(1, 3)).toEqual([1, 2]);
    expect(at(2, 2)).toEqual([null, null]);
  });
  it("gives one image per baby in a pack, whatever the batch count is", () => {
    const pack = [1, 2, 3].map((baby) => ({
      name: `170592240_0${baby}.jpg`,
      role: "lead" as const,
      baby,
    }));
    expect(expectedImages(config, pack)).toBe(3);
    expect(expectedImages(config, [...pack, { name: "170374972_01.jpg", role: "lead" }])).toBe(6);
    expect(cardsForSource(config, 2)).toBe(1);
    expect(cardsForSource(config, null)).toBe(3);
  });
  it("names them product number_1_baby", () => {
    expect(packResultName("Sets/170507157/170507157_01.jpg", 2, "jpg")).toBe(
      "Sets/170507157/170507157_1_2.jpg",
    );
  });
  it("knows tags and earlier results by name", () => {
    for (const n of ["a/170507157_08_tag.jpg", "170507157_1_2.jpg", "170507157_0_1.jpg"])
      expect(isNotFlatLay(n)).toBe(true);
    for (const n of ["170507157_01.jpg", "170507157_02.jpg", "170507157_front.jpg"])
      expect(isNotFlatLay(n)).toBe(false);
  });
  it("uses only the fronts of a pack, renumbered in photo order", () => {
    const answer = (list: [string, number][]) =>
      JSON.stringify({
        photos: list.map(([kind, baby], i) => ({ photo: i + 1, kind, baby, shows: "" })),
      });
    expect(
      parsePhotoSort(
        answer([
          ["front", 4],
          ["front", 2],
          ["back", 0],
          ["closeup", 2],
          ["group", 0],
        ]),
        6,
      ),
    ).toEqual([
      { use: true, baby: 1 },
      { use: true, baby: 2 },
      { use: false, baby: 1 },
      { use: false, baby: 2 },
      { use: false, baby: 1 },
      { use: false, baby: 1 },
    ]);
    expect(
      parsePhotoSort(
        answer([
          ["front", 1],
          ["closeup", 1],
        ]),
        2,
      )?.map((p) => p.use),
    ).toEqual([true, true]);
    expect(parsePhotoSort(answer([["group", 0]]), 1)).toBeNull();
    expect(parsePhotoSort("sorry", 2)).toBeNull();
  });
});

describe("AI Baby settings", () => {
  it("rotates the chosen poses", () => {
    expect([1, 2, 3, 4].map((n) => babyPoseFor(babyPoses(config), n))).toEqual([
      "standing",
      "seated",
      "lying",
      "standing",
    ]);
    expect(babyPoseFor(babyPoses({ babyPoses: ["lying"] }), 2)).toBe("lying");
  });
  it("needs flat lays and a pose; older batches still load", () => {
    expect(configSchema.safeParse(config).success).toBe(true);
    expect(validateConfig(config)).toBeNull();
    expect(validateConfig({ ...config, input: "model" })).toContain("flat lay");
    expect(validateConfig({ ...config, babyPoses: [] })).toContain("pose");
    const old = {
      ...DEFAULT_CONFIG,
      babyPoses: undefined,
      babyOutfit: undefined,
      babyCollection: undefined,
    };
    expect(configSchema.safeParse(old).success).toBe(true);
  });
});

describe("AI Baby collections", () => {
  it("keeps the photos of a special collection apart from the normal ones", () => {
    const id = newCollectionId();
    expect(babyLibrary("seated")).toBe("baby-seated");
    expect(babyLibrary("seated", "")).toBe("baby-seated");
    const special = babyLibrary("standing", id);
    expect(special).toBe(`baby-standing-${id}`);
    expect(isBabyLibrary(special)).toBe(true);
    expect(special).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(isBabyLibrary("baby-summer")).toBe(false);
    expect(configSchema.safeParse({ ...config, babyCollection: id }).success).toBe(true);
    expect(configSchema.safeParse({ ...config, babyCollection: "../x" }).success).toBe(false);
  });
});

describe("AI Baby prompt", () => {
  const base: BabyPromptInput = { photos: 3, pose: "seated" };
  const outfit = { covers: "complete", baby: "either", footwear: false, garments: [] } as const;
  const build = (o: object, p: Partial<BabyPromptInput> = {}) =>
    buildBabyPrompt({ ...base, outfit: { ...outfit, garments: [], ...o }, ...p });

  it("numbers the photos and the reference after them", () => {
    expect(build({})).toContain("Images 1 to 3 are flat lay photos");
    expect(build({})).toContain("image 4 sets the photograph");
    expect(build({}, { photos: 1 })).toContain("image 2 sets the photograph");
    expect(build({})).toContain("SEATED");
    expect(build({})).toContain("never the same person");
  });
  it("completes only the half that is missing, in a very basic way", () => {
    expect(build({ covers: "top" })).toContain("very basic matching bottom");
    expect(build({ covers: "bottom" })).toContain("very basic matching top");
    expect(build({})).toContain("Add no other garment");
    expect(buildBabyPrompt(base)).toContain("COMPLETING THE OUTFIT");
  });
  it("keeps the baby, the room and the basic piece of the first image of a pack", () => {
    const text = build({ covers: "top" }, { photos: 1, sibling: true });
    expect(text).toContain("image 3 is a finished photograph");
    expect(text).toContain("same basic piece as in image 3");
    expect(build({})).not.toContain("SAME SERIES");
  });
  it("lets the outfit decide boy or girl, and barefoot unless footwear is supplied", () => {
    expect(build({ baby: "girl" })).toContain("one baby girl");
    expect(build({})).toContain("one baby, 12 to 18 months");
    expect(build({})).toContain("barefoot");
    expect(build({ footwear: true })).not.toContain("barefoot");
  });
  it("loses no rule to the wording filters", () => {
    const flat = (s: string) => s.replace(/\s+/g, " ").trim();
    for (const pose of ["standing", "seated", "lying"] as const)
      for (const covers of ["complete", "top", "bottom", null] as const)
        for (const footwear of [true, false]) {
          const text = buildBabyPrompt({
            photos: 2,
            pose,
            outfit: covers && { ...outfit, covers, footwear, garments: [] },
            gender: footwear ? "boy" : "girl",
            sibling: true,
            revision: true,
          });
          expect(flat(sanitizeChildPrompt(text))).toBe(flat(text));
          expect(sanitizePrompt(text)).toBe(text);
        }
  });
  it("follows the boy or girl choice over the clothes and the reference photo", () => {
    const notes = "Pose: standing. Hair: long curls with a bow. Expression: smiling.";
    const text = build({ baby: "girl" }, { gender: "boy", notes });
    expect(text).toContain("one baby boy,");
    expect(text).toContain("clearly a baby BOY");
    expect(text).toContain("never decides whether");
    expect(text).toContain("Pose: standing. Expression: smiling.");
    expect(text).not.toContain("long curls");
    expect(build({ baby: "girl" }, { notes })).toContain("long curls");
    expect(build({ baby: "girl" })).toContain("one baby girl,");
    expect(build({ baby: "either" })).toContain("one baby, 12");
  });
  it("lets a product differ from the batch", () => {
    expect(chosenGender({ babyGender: "boy" }, null)).toBe("boy");
    expect(chosenGender({ babyGender: "boy" }, "girl")).toBe("girl");
    expect(chosenGender({ babyGender: "boy" }, "auto")).toBeNull();
    expect(chosenGender({}, null)).toBeNull();
  });
  it("keeps garment details and drops body wording from what was read", () => {
    const text = build(
      { garments: ["Blue shirt with a chest pocket.", "Grey trousers"] },
      { notes: "Pose: sitting on a rug. Hair: light brown. Expression: smiling, rosy cheeks." },
    );
    expect(text).toContain("Blue shirt with a front pocket. Grey trousers.");
    expect(text).toContain("Pose: sitting on a rug. Hair: light brown.");
    expect(text).not.toContain("cheeks");
  });
});

describe("AI Baby reads", () => {
  it("parses the outfit and rejects an unusable answer", () => {
    const read = parseOutfitRead(
      '```json\n{"garments":["Striped T-shirt"],"covers":"top","baby":"unknown","footwear":false}\n```',
    );
    expect(read).toEqual({
      garments: ["Striped T-shirt"],
      covers: "top",
      baby: "either",
      footwear: false,
    });
    expect(parseOutfitRead(JSON.stringify(read))).toEqual(read);
    expect(parseOutfitRead("v2|FULL_BODY|true")).toBeNull();
    expect(parseOutfitRead('{"covers":"shoes"}')).toBeNull();
  });
  it("turns the reference read into separate sentences", () => {
    expect(parseBabyReference('{"pose":"standing by a stool.","place":"white room"}')).toBe(
      "Pose: standing by a stool. Place: white room.",
    );
    expect(parseBabyReference("no")).toBe("");
  });
});
