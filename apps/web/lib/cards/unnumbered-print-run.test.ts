import { describe, expect, test } from "vitest";
import { isUnnumberedPrintRun, splitUnnumberedPrintRun } from "./unnumbered-print-run";

describe("splitUnnumberedPrintRun (NEO-714)", () => {
  test.each([
    ["Shohei Ohtani PR25812", 25812],
    ["Shohei Ohtani PR: 25812", 25812],
    ["Shohei Ohtani PR:25812", 25812],
    ["Shohei Ohtani PR 25812", 25812],
    ["Shohei Ohtani PR: 25,812", 25812],
    ["Shohei Ohtani PR25,812", 25812],
    ["Shohei Ohtani pr25812", 25812],
    ["Shohei Ohtani Pr: 25812", 25812],
    ["Shohei Ohtani pR 25,812", 25812],
  ])("takes the run off the end of %j", (input, run) => {
    expect(splitUnnumberedPrintRun(input)).toEqual({
      name: "Shohei Ohtani",
      unnumberedPrintRun: run,
    });
  });

  test("an ordinary name comes back as just { name }, with no undefined-valued key", () => {
    const out = splitUnnumberedPrintRun("Mike Trout");
    expect(out).toEqual({ name: "Mike Trout" });
    expect("unnumberedPrintRun" in out).toBe(false);
  });

  test("the run keeps a multi-word name whole and trims the gap before it", () => {
    expect(splitUnnumberedPrintRun("Fernando Tatis Jr.   PR500")).toEqual({
      name: "Fernando Tatis Jr.",
      unnumberedPrintRun: 500,
    });
  });

  test("1 and 1,000,000 parse", () => {
    expect(splitUnnumberedPrintRun("A Guy PR1")).toEqual({ name: "A Guy", unnumberedPrintRun: 1 });
    expect(splitUnnumberedPrintRun("A Guy PR1000000")).toEqual({
      name: "A Guy",
      unnumberedPrintRun: 1_000_000,
    });
    expect(splitUnnumberedPrintRun("A Guy PR: 1,000,000")).toEqual({
      name: "A Guy",
      unnumberedPrintRun: 1_000_000,
    });
  });

  test.each(["A Guy PR0", "A Guy PR1000001", "A Guy PR: 1,000,001", "A Guy PR: 0"])(
    "%j is out of bounds and stays exactly as it came",
    (input) => {
      expect(splitUnnumberedPrintRun(input)).toEqual({ name: input });
    },
  );

  test.each([
    ["SPR12 is not its own token", "Mike SPR12"],
    ["a bare PR12 is a name, not a run", "PR12"],
    ["a bare PR: 12 is a name, not a run", "PR: 12"],
    ["a token after the number", "Mike Trout PR25812 B"],
    ["a comma group of two digits", "Mike Trout PR: 25,81"],
    ["a space inside the number", "Mike Trout PR 25 812"],
    ["PR in the middle of the name", "Mike PR500 Trout"],
    ["a decimal number", "Mike Trout PR12.5"],
    ["a negative number", "Mike Trout PR-5"],
  ])("refuses: %s", (_why, input) => {
    expect(splitUnnumberedPrintRun(input)).toEqual({ name: input });
  });
});

describe("isUnnumberedPrintRun (NEO-714)", () => {
  test.each([1, 25812, 1_000_000])("accepts %d", (n) => {
    expect(isUnnumberedPrintRun(n)).toBe(true);
  });

  test.each([0, -1, 1_000_001, 1.5, NaN, Infinity, "5", null, undefined])("refuses %j", (n) => {
    expect(isUnnumberedPrintRun(n)).toBe(false);
  });
});

describe("splitUnnumberedPrintRun on a long whitespace run (NEO-714)", () => {
  test("a name padded with a very long run of spaces is read in linear time, with the same answer", () => {
    const pad = " ".repeat(200_000);
    const started = Date.now();
    expect(splitUnnumberedPrintRun(`A Guy${pad}PR${pad}x`)).toEqual({ name: `A Guy${pad}PR${pad}x` });
    expect(splitUnnumberedPrintRun(`A Guy${pad}PR${pad}`)).toEqual({ name: `A Guy${pad}PR${pad}` });
    expect(splitUnnumberedPrintRun(`A Guy${pad}PR :${pad}25,812`)).toEqual({
      name: "A Guy",
      unnumberedPrintRun: 25812,
    });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
