import { describe, expect, it } from "vitest";
import {
  detailRoles,
  folderShots,
  parseDetailSort,
  parseRefPicks,
  pickKey,
  posesWithTicks,
  referenceSlots,
  tickedOnly,
} from "../shared/references";
import { detailCandidates } from "../shared/drive";
import { buildEditorialPrompt } from "../shared/prompts";
import { sanitizeChildPrompt } from "../shared/safety";
import { estimateCost } from "../shared/pricing";
import { DEFAULT_CONFIG, type Config } from "../shared/config";

const creative: Config = { ...DEFAULT_CONFIG, mode: "7", count: 2 };
const baby: Config = { ...DEFAULT_CONFIG, mode: "10", input: "flatlay", count: 3 };

describe("choosing references", () => {
  it("reads only valid choices", () => {
    expect(parseRefPicks('{"1":"a","2":"b"}')).toEqual({ "1": "a", "2": "b" });
    expect(parseRefPicks('{"0":"a","x":"b","3":4}')).toEqual({});
    expect(parseRefPicks("[1]")).toEqual({});
    expect(parseRefPicks("{oops")).toEqual({});
    expect(parseRefPicks(null)).toEqual({});
  });
  it("shares a choice between the _01 and _02 photos of a product", () => {
    expect(pickKey(creative, "A/170374972_01.jpg")).toBe(pickKey(creative, "A/170374972_02.jpg"));
    expect(pickKey(creative, "A/170374972_01.jpg")).not.toBe(
      pickKey(creative, "A/170507157_01.jpg"),
    );
  });
  it("uses the ticked photos, or the whole library without any", () => {
    const lib = [{ id: "a" }, { id: "b" }];
    expect(tickedOnly(lib, ["b", "gone"])).toEqual([{ id: "b" }]);
    expect(tickedOnly(lib, ["gone"])).toEqual(lib);
    expect(tickedOnly(lib)).toEqual(lib);
    expect(posesWithTicks(["standing"], ["lying"])).toEqual(["lying"]);
    expect(posesWithTicks(["standing"], [])).toEqual(["standing"]);
  });
  it("gives one choice per image, and one per pack", () => {
    expect(referenceSlots(creative, [null, null]).map((s) => s.label)).toEqual([
      "Look 1",
      "Look 2",
    ]);
    expect(referenceSlots(baby, [null]).map((s) => s.card)).toEqual([1, 2, 3]);
    expect(referenceSlots(baby, [1, 2]).map((s) => s.follows)).toEqual([false, true]);
    expect(referenceSlots(baby, [])).toEqual([]);
  });
});

describe("detail photos", () => {
  const shots = (names: string[]) => folderShots(names, (n) => n);
  it("keeps _01 and _02 as main photos and leaves tags out", () => {
    const g = shots(["P/170374972_03.jpg", "P/170374972_01.jpg", "P/170374972_02.jpg"]);
    expect([...g.values()]).toEqual([
      {
        main: ["P/170374972_01.jpg", "P/170374972_02.jpg"],
        extra: ["P/170374972_03.jpg"],
      },
    ]);
    expect(shots(["P/170374972_tag.jpg", "P/look.jpg", "P/170374972_03.jpg"]).size).toBe(0);
    expect([...shots(["P/170374972_03.jpg", "P/170374972_04.jpg"]).values()][0].main).toEqual([]);
  });
  it("adds at most three details and never a main photo", () => {
    const s = parseDetailSort('{"unusable":[],"details":[1,3,4,5,6,3],"best":1}', 2, 6);
    expect(s).toEqual({ unusable: [], details: [2, 3, 4], best: null });
    expect(detailRoles(s, 2, 6)).toEqual(["lead", "lead", "part", "part", "part", "supporting"]);
  });
  it("takes the best other photo only when no main photo can be used", () => {
    const none = parseDetailSort('{"unusable":[],"details":[1,2],"best":2}', 0, 3);
    expect(detailRoles(none, 0, 3)).toEqual(["part", "lead", "supporting"]);
    const tag = parseDetailSort('{"unusable":[1],"details":[3],"best":3}', 2, 3);
    expect(detailRoles(tag, 2, 3)).toEqual(["supporting", "lead", "part"]);
    const lost = parseDetailSort('{"unusable":[1],"details":[],"best":1}', 1, 2);
    expect(detailRoles(lost, 1, 2)).toEqual(["lead", "supporting"]);
  });
  it("keeps the main photos when the answer cannot be read", () => {
    expect(parseDetailSort("sorry", 2, 4)).toBeNull();
    expect(detailRoles(null, 2, 4)).toEqual(["lead", "lead", "supporting", "supporting"]);
  });
  it("finds the other photos of imported Drive products", () => {
    const p = (relative: string) => ({ id: relative, relative });
    const every = ["1700001/1700001_01.jpg", "1700001/1700001_03.jpg", "1700001/1700001_tag.jpg"]
      .concat("1700001/1700001_04.jpg", "1700002/1700002_03.jpg")
      .map(p);
    const out = detailCandidates(every, [every[0]], { "1700001/1700001_04.jpg": "" });
    expect(out).toEqual([{ main: [every[0]], extra: [every[1]] }]);
  });
  it("numbers the attached images and survives the children's wording filter", () => {
    const text = buildEditorialPrompt("Scene.", "", "", { details: 2, mood: true, set: true });
    expect(text).toContain("Images 2 to 3 show the SAME outfit");
    expect(text).toContain("Image 4 is a visual reference");
    expect(text).toContain("Image 5 is an already generated image");
    const line = "Images 2 to 3 show the SAME outfit as image 1 in more detail";
    const kids = sanitizeChildPrompt(text);
    expect(kids).toContain(line);
    expect(kids).toContain("Image 1 alone decides which side of the outfit is seen");
    expect(kids).toContain("Never copy the pose, crop, viewpoint or background");
    const old = buildEditorialPrompt("Scene.", "", "", { mood: true });
    expect(old).toContain("Image 2 is a visual reference");
  });
  it("prices detail photos only on engines that charge per photo", () => {
    const total = (model: string, extra: number) =>
      estimateCost({ ...creative, model }, 2, undefined, extra).total;
    expect(total("gpt-image-2", 6) - total("gpt-image-2", 0)).toBeCloseTo(0.048, 5);
    expect(total("gemini-3-pro-image", 6)).toBe(total("gemini-3-pro-image", 0));
  });
});
