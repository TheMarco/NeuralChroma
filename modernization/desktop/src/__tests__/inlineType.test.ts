import { describe, expect, it } from "vitest";
import { changeInline, reflowType } from "../utils/inlineType";

describe("inline formatting", () => {
  const text = "hi 🌤 sea";
  const red = { colorHex: "#cc3300" };
  const runs = [{ start: 5, end: 8, ...red }];

  it("shifts a styled word by Unicode scalar offsets and drops deleted styles", () => {
    expect(reflowType(text, "hello 🌤 sea", runs)).toEqual([{ ...red, start: 8, end: 11 }]);
    expect(reflowType(text, "hi 🌤 ", runs)).toEqual([]);
    expect(reflowType(text, "hi 🌤 ocean", runs)).toEqual([{ ...red, start: 5, end: 10 }]);
  });

  it("splits a selection, combines adjacent matching runs and clears only the selection", () => {
    const bold = changeInline(text, runs, 6, 7, { bold: true });
    expect(bold).toHaveLength(3);
    expect(bold[1]).toEqual({ ...red, bold: true, start: 6, end: 7 });
    expect(changeInline(text, bold, 5, 8, { bold: true })).toEqual([{ ...runs[0], bold: true }]);
    expect(changeInline(text, bold, 6, 7, null)).toEqual([bold[0], bold[2]]);
  });
});
