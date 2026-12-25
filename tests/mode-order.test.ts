import { describe, expect, it } from "vitest";
import { MODES, MODE_ORDER, modeNumber } from "../shared/config";

describe("approach order", () => {
  it("numbers Creative direction, AI Baby and Footwear first", () => {
    expect([modeNumber("7"), modeNumber("10"), modeNumber("11"), modeNumber("1")]).toEqual([
      "01",
      "02",
      "03",
      "04",
    ]);
  });
  it("lists every approach once", () => {
    expect([...MODE_ORDER].sort()).toEqual([...MODES].sort());
  });
});
