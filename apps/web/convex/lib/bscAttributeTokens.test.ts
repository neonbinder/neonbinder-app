import { describe, expect, test } from "vitest";
import {
  MAX_BSC_PRINT_RUN,
  bscAttributeLabelTokens,
  isBareSerialToken,
  isBscAttributeLabel,
  normalizeBscAttributeTokens,
  normalizeBscAttributeTokensDetailed,
  printRunFromToken,
} from "./bscAttributeTokens";

describe("printRunFromToken", () => {
  test("reads SN<n> in any case and with a gap, and 1/1 as 1", () => {
    expect(printRunFromToken("SN99")).toBe(99);
    expect(printRunFromToken("sn 25")).toBe(25);
    expect(printRunFromToken(" 1/1 ")).toBe(1);
    expect(printRunFromToken("1 / 1")).toBe(1);
  });

  test("accepts the largest print run and refuses one past it", () => {
    expect(printRunFromToken(`SN${MAX_BSC_PRINT_RUN}`)).toBe(MAX_BSC_PRINT_RUN);
    expect(printRunFromToken(`SN${MAX_BSC_PRINT_RUN + 1}`)).toBeUndefined();
  });

  test("refuses zero, a missing number, more than seven digits and non-print-run tokens", () => {
    expect(printRunFromToken("SN0")).toBeUndefined();
    expect(printRunFromToken("SN")).toBeUndefined();
    expect(printRunFromToken("SN12345678")).toBeUndefined();
    expect(printRunFromToken("2/2")).toBeUndefined();
    expect(printRunFromToken("AU")).toBeUndefined();
  });
});

describe("normalizeBscAttributeTokensDetailed", () => {
  test("hands back the raw tokens that carried the one print run", () => {
    const out = normalizeBscAttributeTokensDetailed(["AU", "SN99"]);
    expect(out).toEqual({ attributes: ["AU", "NUM"], printRun: 99, printRunTokens: ["SN99"] });
  });

  test("two different print runs set no print run and keep BSC's tokens beside NUM", () => {
    const out = normalizeBscAttributeTokensDetailed(["SN10", "1/1"]);
    expect(out.printRun).toBeUndefined();
    expect(out.attributes).toEqual(["NUM", "SN10", "1/1"]);
    expect(out.printRunTokens).toEqual(["SN10", "1/1"]);
  });

  test("the same print run named twice is still one print run", () => {
    expect(normalizeBscAttributeTokensDetailed(["SN10", "sn 10"]).printRun).toBe(10);
  });

  test("no print-run token means no printRunTokens and no NUM", () => {
    expect(normalizeBscAttributeTokensDetailed(["RC"])).toEqual({
      attributes: ["RC"],
      printRunTokens: [],
    });
  });
});

describe("a bare SN (NEO-743)", () => {
  test("reads as NUM with no print run, in any case and padding", () => {
    for (const raw of ["SN", "sn", " SN ", "Sn"]) {
      expect(normalizeBscAttributeTokensDetailed([raw])).toEqual({
        attributes: ["NUM"],
        printRunTokens: [],
      });
    }
    expect(normalizeBscAttributeTokens(["AU", " SN "])).toStrictEqual({
      attributes: ["AU", "NUM"],
    });
  });

  test("SN<n> keeps its print-run handling, and a bare SN beside it is one NUM", () => {
    expect(normalizeBscAttributeTokensDetailed(["AU", "SN25"])).toEqual({
      attributes: ["AU", "NUM"],
      printRun: 25,
      printRunTokens: ["SN25"],
    });
    expect(normalizeBscAttributeTokensDetailed(["SN", "SN25"])).toEqual({
      attributes: ["NUM"],
      printRun: 25,
      printRunTokens: ["SN25"],
    });
  });

  test("is idempotent", () => {
    const once = normalizeBscAttributeTokens(["SN", "RC"]);
    expect(normalizeBscAttributeTokens(once.attributes)).toEqual(once);
  });

  test("a teamName of AU SN is an attribute label, not a team", () => {
    expect(isBscAttributeLabel("AU  SN", [])).toBe(true);
    expect(isBscAttributeLabel("SN", [])).toBe(true);
    expect(isBscAttributeLabel("Seattle Mariners", [])).toBe(false);
  });

  test("isBareSerialToken matches only SN with no number", () => {
    expect(isBareSerialToken(" sn ")).toBe(true);
    expect(isBareSerialToken("SN25")).toBe(false);
    expect(isBareSerialToken("SN 25")).toBe(false);
    expect(isBareSerialToken("S N")).toBe(false);
  });
});

describe("normalizeBscAttributeTokens", () => {
  test("omits printRun when there is none, rather than writing undefined", () => {
    expect(normalizeBscAttributeTokens(["rc"])).toStrictEqual({ attributes: ["RC"] });
  });

  test("FY and other unknown tokens are still kept as BSC wrote them", () => {
    expect(normalizeBscAttributeTokens(["fy", "Ia"]).attributes).toEqual(["fy", "Ia"]);
  });

  test("is idempotent on its own output", () => {
    const once = normalizeBscAttributeTokens(["AU", "SN99", "JSY"]);
    expect(normalizeBscAttributeTokens(once.attributes).attributes).toEqual(once.attributes);
  });
});

describe("NEO-743 chip tokens", () => {
  test("ASR reads as AS and FBC as 1ST, in any case", () => {
    expect(normalizeBscAttributeTokens(["ASR"]).attributes).toEqual(["AS"]);
    expect(normalizeBscAttributeTokens(["fbc"]).attributes).toEqual(["1ST"]);
    expect(normalizeBscAttributeTokens(["Asr", "Fbc"]).attributes).toEqual(["AS", "1ST"]);
  });

  test("each chip token is upper-cased from lower and mixed case", () => {
    for (const chip of ["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST"]) {
      expect(normalizeBscAttributeTokens([chip.toLowerCase()]).attributes).toEqual([chip]);
      expect(normalizeBscAttributeTokens([chip[0] + chip.slice(1).toLowerCase()]).attributes).toEqual([chip]);
      expect(normalizeBscAttributeTokens([chip]).attributes).toEqual([chip]);
    }
  });

  test("AS beside ASR is one AS", () => {
    expect(normalizeBscAttributeTokens(["as", "ASR"]).attributes).toEqual(["AS"]);
  });

  test("existing tokens behave as before", () => {
    expect(
      normalizeBscAttributeTokens(["rc", "jsy", "sp", "ia", "BP", "mgr", "Hc", "pc", "exch", "SN5"]),
    ).toEqual({
      attributes: ["RC", "RELIC", "SP", "ia", "BP", "mgr", "Hc", "pc", "exch", "NUM"],
      printRun: 5,
    });
  });

  test("is idempotent over the new mappings", () => {
    const once = normalizeBscAttributeTokens(["ASR", "fbc", "ll", "AU", "SN9"]);
    expect(once.attributes).toEqual(["AS", "1ST", "LL", "AU", "NUM"]);
    expect(normalizeBscAttributeTokens(once.attributes).attributes).toEqual(once.attributes);
  });

  test("team-label detection is unchanged: raw ASR/FBC still read as a label, chip-only words do not", () => {
    expect(isBscAttributeLabel("ASR FBC", [])).toBe(true);
    expect(isBscAttributeLabel("AU  SN1", [])).toBe(true);
    expect(isBscAttributeLabel("LL", [])).toBe(false);
    expect(isBscAttributeLabel("Seattle Mariners", ["AS"])).toBe(false);
  });
});

describe("bscAttributeLabelTokens", () => {
  test("splits on spaces and commas and drops blanks", () => {
    expect(bscAttributeLabelTokens("AU  SN1")).toEqual(["AU", "SN1"]);
    expect(bscAttributeLabelTokens(" RC,AU , SP ")).toEqual(["RC", "AU", "SP"]);
  });

  test("an empty or blank label has no tokens", () => {
    expect(bscAttributeLabelTokens("")).toEqual([]);
    expect(bscAttributeLabelTokens("  ,  ")).toEqual([]);
  });
});

describe("an unnumbered print-run token (NEO-790)", () => {
  test.each(["PR5493", "PR 5493", "PR: 5,493", "pr5493", "Pr:5493"])(
    "%j leaves attributes and comes back as the unnumbered run, never NUM or printRun",
    (token) => {
      const out = normalizeBscAttributeTokens([token]);
      expect(out).toStrictEqual({ attributes: [], unnumberedPrintRun: 5493 });
      expect(normalizeBscAttributeTokensDetailed([token]).printRunTokens).toEqual([]);
    },
  );

  test("a mixed list keeps the other tokens in order and takes only the run", () => {
    expect(normalizeBscAttributeTokens(["AU", "PR500", "RC"])).toStrictEqual({
      attributes: ["AU", "RC"],
      unnumberedPrintRun: 500,
    });
  });

  test("a serial run and an unnumbered run each stay in their own field", () => {
    expect(normalizeBscAttributeTokens(["SN25", "PR500"])).toStrictEqual({
      attributes: ["NUM"],
      printRun: 25,
      unnumberedPrintRun: 500,
    });
  });

  test("SN tokens read as before when there is no PR token", () => {
    expect(normalizeBscAttributeTokens(["AU", "SN25"])).toStrictEqual({
      attributes: ["AU", "NUM"],
      printRun: 25,
    });
  });

  test("a bare PR, an out-of-bounds PR and SPR12 stay raw tokens", () => {
    expect(normalizeBscAttributeTokens(["PR", "PR0", "PR1000001", "SPR12"])).toStrictEqual({
      attributes: ["PR", "PR0", "PR1000001", "SPR12"],
    });
  });

  test("two different PR runs: the last is the run, the earlier one stays a raw attribute token", () => {
    expect(normalizeBscAttributeTokens(["PR100", "PR200"])).toStrictEqual({
      attributes: ["PR100"],
      unnumberedPrintRun: 200,
    });
    expect(normalizeBscAttributeTokens(["PR200", "RC", "PR: 100"])).toStrictEqual({
      attributes: ["PR200", "RC"],
      unnumberedPrintRun: 100,
    });
    expect(normalizeBscAttributeTokens(["PR100", "RC", "PR: 100"])).toStrictEqual({
      attributes: ["RC"],
      unnumberedPrintRun: 100,
    });
  });

  test("the same PR run twice is one run", () => {
    expect(normalizeBscAttributeTokens(["PR100", "PR: 100"])).toStrictEqual({
      attributes: [],
      unnumberedPrintRun: 100,
    });
  });

  test("isBscAttributeLabel treats a PR token as a known attribute token", () => {
    expect(isBscAttributeLabel("AU PR5493", [])).toBe(true);
    expect(isBscAttributeLabel("PR5493", [])).toBe(true);
    expect(isBscAttributeLabel("Seattle Mariners", [])).toBe(false);
    expect(isBscAttributeLabel("PR", [])).toBe(false);
  });

  test.each(["(PR5493)", "[PR 5493]", "[PR: 5,493]"])("NEO-790: a bracketed %s token is the run", (token) => {
    expect(normalizeBscAttributeTokens(["AU", token])).toStrictEqual({
      attributes: ["AU"],
      unnumberedPrintRun: 5493,
    });
  });

  test("NEO-790: '(Gold PR500)' as a token is no run", () => {
    expect(normalizeBscAttributeTokens(["(Gold PR500)"]).unnumberedPrintRun).toBeUndefined();
  });

  test("isBscAttributeLabel still holds for a team value that is all tokens", () => {
    expect(isBscAttributeLabel("AU SN1", [])).toBe(true);
    expect(isBscAttributeLabel("AU  SN1", ["AU", "SN1"])).toBe(true);
  });
});
