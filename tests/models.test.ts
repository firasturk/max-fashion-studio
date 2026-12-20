import { describe, expect, it } from "vitest";
import { usesTwin, DEFAULT_CONFIG } from "@shared/config";
import {
  HAIR_STYLES,
  TWIN_AVOID,
  TWIN_MAKEUP,
  bodySheetPrompt,
  faceSheetPrompt,
  hairLabel,
  hairText,
  modelCheckProblem,
  parseModelCheck,
  twinBuilderRule,
  twinRule,
} from "@shared/models";
import {
  IDENTITY_RULE,
  NEW_MODEL_RULE,
  buildCompactPrompt,
  buildEditorialPrompt,
} from "@shared/prompts";
import { builderInstruction } from "../server/editorial";

describe("model sheets", () => {
  it("asks for angles and expressions of the same person, with nothing improved", () => {
    const p = faceSheetPrompt();
    expect(p).toContain("side profile");
    expect(p).toContain("open natural smile");
    expect(p).toContain("Nothing about the person is improved");
    expect(p).toContain("No text");
  });
  it("asks for four full-length views", () => {
    const p = bodySheetPrompt();
    expect(p).toContain("front view, three-quarter view, side profile and back view");
    expect(p).toContain("head to shoes");
  });
});

describe("hair choice", () => {
  it("turns a listed style into its words and keeps the team's own words", () => {
    expect(hairText("bun")).toContain("low bun");
    expect(hairText("a low braid over one shoulder")).toBe("a low braid over one shoulder");
    expect(hairText("")).toBe("");
    expect(hairText(undefined)).toBe("");
    expect(hairLabel("ponytail")).toBe("High ponytail");
  });
  it("lists the profile's own hair first", () => {
    expect(HAIR_STYLES[0]).toMatchObject({ id: "", text: "" });
  });
});

describe("library model in the engine prompt", () => {
  it("takes the person from the sheets and only the outfit from image 1", () => {
    const r = twinRule(2);
    expect(r).toContain("images 2 to 3");
    expect(r).toContain("NOT the person in image 1");
    expect(r).toContain("the model's own hairstyle exactly as in the sheets");
    expect(r).toContain(TWIN_MAKEUP);
    expect(twinRule(1)).toContain("(image 2)");
  });
  it("styles the hair as asked and still keeps the makeup natural", () => {
    const r = twinRule(2, hairText("ponytail"));
    expect(r).toContain("styled as follows: tied up in a high, smooth ponytail");
    expect(r).toContain("No bold or red lipstick");
  });
  it("replaces the identity rule and moves the other references after the sheets", () => {
    const p = buildEditorialPrompt(
      "Prompt body.",
      "blur",
      "",
      { twin: 2, mood: true },
      false,
      true,
      "FULL_BODY",
      false,
      false,
      false,
      {},
      hairText("bun"),
    );
    expect(p).toContain("LIBRARY MODEL (highest priority)");
    expect(p).not.toContain(IDENTITY_RULE);
    expect(p).not.toContain(NEW_MODEL_RULE);
    expect(p).toContain("Images 2 to 3 are the model sheets");
    expect(p).toContain("Image 4 is a visual reference");
    expect(p).toContain("Image 1 gives the outfit, not the pose");
    expect(p).toContain(TWIN_AVOID);
    expect(p).toContain("low bun");
  });
  it("leaves a batch without a library model exactly as before", () => {
    const p = buildEditorialPrompt("Prompt body.", "blur", "", { mood: true });
    expect(p).toContain(IDENTITY_RULE);
    expect(p).not.toContain("LIBRARY MODEL");
    expect(p).toContain("Image 2 is a visual reference");
  });
  it("wins over the new-model approach", () => {
    const p = buildEditorialPrompt("Prompt body.", "", "", { twin: 2 }, true);
    expect(p).toContain("LIBRARY MODEL (highest priority)");
    expect(p).not.toContain(NEW_MODEL_RULE);
  });
  it("is kept in the short retry prompt", () => {
    const brief = { scene: "s", pose: "p", light: "l", garments: "g", negative: "n" };
    const p = buildCompactPrompt(brief, false, true, "FULL_BODY", false, 2, "");
    expect(p).toContain("the library model from the model sheets");
    expect(p).toContain("LIBRARY MODEL (highest priority)");
    expect(buildCompactPrompt(brief, false, true)).toContain(IDENTITY_RULE);
  });
});

describe("library model in the prompt builder", () => {
  const base = {
    image: { bytes: new ArrayBuffer(1), mime: "image/jpeg" },
    run: 1,
    market: "auto",
    preference: "",
    aspectRatio: "3:4",
    used: [],
    scene: null,
  };
  it("tells the builder not to describe a person", () => {
    const text = builderInstruction({ ...base, twin: { hair: "" } });
    expect(text).toContain("LIBRARY MODEL RULE");
    expect(text).toContain("never describe, invent or borrow a face");
    expect(text).not.toContain("NEW MODEL RULE");
  });
  it("passes the hair style on", () => {
    expect(twinBuilderRule("tied up in a high, smooth ponytail")).toContain(
      "the hair styled as follows: tied up in a high, smooth ponytail",
    );
  });
});

describe("which batches can use a library model", () => {
  it("only the approaches that write their prompts", () => {
    expect(usesTwin({ ...DEFAULT_CONFIG, mode: "5", twin: "m1" })).toBe(true);
    expect(usesTwin({ ...DEFAULT_CONFIG, mode: "7", twin: "m1" })).toBe(true);
    expect(usesTwin({ ...DEFAULT_CONFIG, mode: "4", twin: "m1" })).toBe(false);
    expect(usesTwin({ ...DEFAULT_CONFIG, mode: "5" })).toBe(false);
  });
});

describe("photo check before a profile is stored", () => {
  it("accepts one adult with a visible face", () => {
    const c = parseModelCheck(
      '{"people":1,"adult":true,"faceVisible":true,"fullBody":true,"hair":"dark brown, wavy"}',
    );
    expect(modelCheckProblem(c)).toBeNull();
    expect(c.hair).toBe("dark brown, wavy");
  });
  it("refuses a child, several people, a hidden face and an unreadable answer", () => {
    const ok = { people: 1, adult: true, faceVisible: true, fullBody: true, hair: "" };
    expect(modelCheckProblem({ ...ok, adult: false })).toContain("adult models only");
    expect(modelCheckProblem({ ...ok, people: 2 })).toContain("more than one person");
    expect(modelCheckProblem({ ...ok, faceVisible: false })).toContain("face");
    expect(modelCheckProblem(parseModelCheck("not json"))).toContain("No person");
  });
});
