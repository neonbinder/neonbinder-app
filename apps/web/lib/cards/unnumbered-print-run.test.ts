import { describe, expect, test } from "vitest";
import {
  isUnnumberedPrintRun,
  readBracketedUnnumberedPrintRun,
  readUnnumberedPrintRun,
  splitUnnumberedPrintRun,
  takeUnnumberedPrintRun,
  unnumberedPrintRunFromToken,
} from "./unnumbered-print-run";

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
    ["a comma group of two digits", "Mike Trout PR: 25,81"],
    ["a space inside the number", "Mike Trout PR 25 812"],
    ["a decimal number", "Mike Trout PR12.5"],
    ["a negative number", "Mike Trout PR-5"],
  ])("refuses: %s", (_why, input) => {
    expect(splitUnnumberedPrintRun(input)).toEqual({ name: input });
  });
});

describe("splitUnnumberedPrintRun reads the token wherever it stands (NEO-790)", () => {
  test.each([
    ["Darian Mensah PR5493 RC", "Darian Mensah RC", 5493],
    ["Darian Mensah PR: 5,493 - Miami", "Darian Mensah - Miami", 5493],
    ["Mike PR500 Trout", "Mike Trout", 500],
    ["PR 123 Mike Trout", "Mike Trout", 123],
    ["Mike Trout PR: 123 RC", "Mike Trout RC", 123],
    ["Mike pr:123 Trout", "Mike Trout", 123],
    ["Mike PR25812 PR: 25,812", "Mike PR25812", 25812],
    ["Mike PR100 Trout PR200", "Mike PR100 Trout", 200],
    ["Mike PR100 Trout PR100", "Mike PR100 Trout", 100],
  ])("%j", (input, name, run) => {
    expect(splitUnnumberedPrintRun(input)).toEqual({ name, unnumberedPrintRun: run });
  });

  test.each([
    ["a space inside the number, mid-name", "Mike PR 25 812 Trout"],
    ["SPR12 mid-name", "Mike SPR12 Trout"],
    ["PR glued to the name mid-name", "MikePR12 Trout"],
    ["an out-of-bounds run mid-name", "Mike PR1000001 Trout"],
    ["a decimal mid-name", "Mike PR12.5 Trout"],
  ])("%s stays exactly as it came", (_why, input) => {
    expect(splitUnnumberedPrintRun(input)).toEqual({ name: input });
  });

  test("two runs in one text: the LAST is the run and is the only one taken, the earlier one stays as it was", () => {
    expect(readUnnumberedPrintRun("Mike PR100 Trout PR200")).toEqual({
      name: "Mike PR100 Trout",
      unnumberedPrintRun: 200,
    });
    expect(readUnnumberedPrintRun("Mike PR200 Trout PR100")).toEqual({
      name: "Mike PR200 Trout",
      unnumberedPrintRun: 100,
    });
  });

  test("a long whitespace run mid-name is read in linear time", () => {
    const pad = " ".repeat(200_000);
    const started = Date.now();
    expect(splitUnnumberedPrintRun(`A${pad}PR${pad}x${pad}PR${pad}B`)).toEqual({
      name: `A${pad}PR${pad}x${pad}PR${pad}B`,
    });
    expect(splitUnnumberedPrintRun(`A${pad}PR 5${pad}B`).unnumberedPrintRun).toBe(5);
    expect(Date.now() - started).toBeLessThan(2000);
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

describe("unnumberedPrintRunFromToken (NEO-790)", () => {
  test.each([
    ["PR5493", 5493],
    ["PR 5493", 5493],
    ["PR: 5493", 5493],
    ["PR:5493", 5493],
    ["PR: 5,493", 5493],
    ["PR123", 123],
    ["PR 123", 123],
    ["PR: 123", 123],
    ["pr5493", 5493],
    ["Pr: 5,493", 5493],
    ["  PR5493  ", 5493],
    ["PR1", 1],
    ["PR1000000", 1_000_000],
  ])("reads the run from %j", (token, run) => {
    expect(unnumberedPrintRunFromToken(token)).toBe(run);
  });

  test.each([
    "PR",
    "PR:",
    "PR0",
    "PR1000001",
    "SPR12",
    "XPR12",
    "PR12X",
    "PR 25 812",
    "PR: 25,81",
    "PR12.5",
    "PR-5",
    "SN25",
    "A Guy PR12",
    "",
  ])("%j is not a print-run token", (token) => {
    expect(unnumberedPrintRunFromToken(token)).toBeUndefined();
  });

  test("a very long whitespace run is read in linear time, with the same answer", () => {
    const pad = " ".repeat(200_000);
    const started = Date.now();
    expect(unnumberedPrintRunFromToken(`PR${pad}x`)).toBeUndefined();
    expect(unnumberedPrintRunFromToken(`PR :${pad}5,493`)).toBe(5493);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("a PR token in its own brackets (NEO-790)", () => {
  test.each([
    ["Darian Mensah (PR5493)", "Darian Mensah", 5493],
    ["Darian Mensah [PR 5493]", "Darian Mensah", 5493],
    ["Darian Mensah (PR: 5,493)", "Darian Mensah", 5493],
    ["Darian Mensah ( pr 5493 )", "Darian Mensah", 5493],
    ["(PR5493) Darian Mensah", "Darian Mensah", 5493],
    ["Darian (PR5493) Mensah", "Darian Mensah", 5493],
    ["Darian Mensah (PR5493) RC", "Darian Mensah RC", 5493],
    ["Darian Mensah (PR5493), Miami", "Darian Mensah, Miami", 5493],
  ])("%j is read and removed with its brackets", (input, name, run) => {
    expect(readUnnumberedPrintRun(input)).toEqual({ name, unnumberedPrintRun: run });
    expect(readBracketedUnnumberedPrintRun(input)).toEqual({ name, unnumberedPrintRun: run });
  });

  test.each([
    "Darian Mensah (Gold PR500)",
    "Darian Mensah (PR500 Gold)",
    "Darian Mensah (PR500, RC)",
    "Darian Mensah (PR5493]",
    "Darian Mensah [PR5493)",
    "Darian Mensah {PR5493}",
    "Darian Mensah(PR5493)",
    "Darian Mensah (PR1000001)",
    "Darian Mensah (SPR12)",
  ])("%j is not the bracket rule: nothing is taken by it", (input) => {
    expect(readBracketedUnnumberedPrintRun(input)).toEqual({ name: input });
  });

  test("a bracketed token beside an unbracketed one: the last in the text is the run, the earlier one stays", () => {
    expect(readUnnumberedPrintRun("Darian (PR100) Mensah PR200")).toEqual({
      name: "Darian (PR100) Mensah",
      unnumberedPrintRun: 200,
    });
    expect(readUnnumberedPrintRun("Darian PR200 Mensah (PR100)")).toEqual({
      name: "Darian PR200 Mensah",
      unnumberedPrintRun: 100,
    });
  });

  test("the bracketed-only read leaves an unbracketed token alone", () => {
    expect(readBracketedUnnumberedPrintRun("Darian Mensah PR5493")).toEqual({ name: "Darian Mensah PR5493" });
  });

  test("a bracket that is only the token is left for the whole-token readers", () => {
    expect(readUnnumberedPrintRun("(PR5493)")).toEqual({ name: "(PR5493)" });
    expect(unnumberedPrintRunFromToken("(PR5493)")).toBe(5493);
    expect(unnumberedPrintRunFromToken("[PR: 5,493]")).toBe(5493);
    expect(unnumberedPrintRunFromToken("(Gold PR500)")).toBeUndefined();
    expect(unnumberedPrintRunFromToken("(PR5493]")).toBeUndefined();
  });

  test("a long run of open brackets and spaces is read in linear time", () => {
    const hostile = `x ${"(PR ".repeat(50_000)}1`;
    const started = Date.now();
    expect(readUnnumberedPrintRun(hostile)).toEqual({ name: hostile });
    const digits = `x (PR${"1".repeat(200_000)}`;
    expect(readUnnumberedPrintRun(digits).unnumberedPrintRun).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("takeUnnumberedPrintRun (NEO-790)", () => {
  test.each([
    ["PR5493", "", 5493],
    ["(PR 5493)", "", 5493],
    ["Miami Hurricanes PR5493", "Miami Hurricanes", 5493],
    ["PR5493 Miami", "Miami", 5493],
  ])("%j", (input, text, run) => {
    expect(takeUnnumberedPrintRun(input)).toEqual({ text, run });
  });

  test("text with no token comes back untouched; two runs: the last is taken, the earlier stays", () => {
    expect(takeUnnumberedPrintRun("Miami Hurricanes")).toEqual({ text: "Miami Hurricanes" });
    expect(takeUnnumberedPrintRun("A PR1 B PR2")).toEqual({ text: "A PR1 B", run: 2 });
  });
});

describe("a PR token before a delimiter (NEO-1109)", () => {
  test.each([
    ["Mike Trout PR847, ERR", "Mike Trout, ERR", 847],
    ["Mike Trout PR847/ERR", "Mike Trout/ERR", 847],
    ["Mike Trout PR847;", "Mike Trout", 847],
    ["PR847, ERR", "ERR", 847],
    ["Mike Trout PR25,812", "Mike Trout", 25812],
    ["Mike Trout PR25,812, ERR", "Mike Trout, ERR", 25812],
  ])("%j -> %j, run %d", (input, name, run) => {
    expect(splitUnnumberedPrintRun(input)).toEqual({ name, unnumberedPrintRun: run });
  });
});
