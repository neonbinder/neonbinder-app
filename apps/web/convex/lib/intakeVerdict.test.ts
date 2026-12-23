import { describe, expect, test } from "vitest";
import { DEFAULT_INTAKE_THRESHOLDS } from "./intakeThresholds";
import {
  decideAfterHaiku,
  decideAfterSonnet,
  decideBeforeModel,
  isBaseVersion,
  narrowByPrintRun,
  parseSerial,
  printedInsertVersion,
  type IntakeStep,
  type IntakeVerdictThresholds,
  type IntakeVersion,
} from "./intakeVerdict";

function version(
  versionId: string,
  level: string,
  title: string,
  printRun?: number,
  cardRun?: number,
): IntakeVersion {
  return {
    versionId,
    level,
    title,
    printRun,
    cards: [{ cardId: `card-${versionId}`, printRun: cardRun }],
  };
}

const base = version("base", "variantType", "Base");
const stars = version("stars", "insert", "Silver Stars");
const gold = version("gold", "parallel", "Gold");
const listed = [base, stars, gold];
const T = DEFAULT_INTAKE_THRESHOLDS;

const found = (versions: IntakeVersion[]) =>
  ({ kind: "found", setId: "set", versions }) as const;

function verdictOf(step: IntakeStep) {
  if (step.kind !== "done") throw new Error(`still ${step.kind}`);
  return step.verdict;
}

function haiku(
  versionId: string | null,
  sure: number,
  opts: {
    border?: number | null;
    setText?: string;
    insertTitle?: string;
    versions?: IntakeVersion[];
    thresholds?: Partial<IntakeVerdictThresholds>;
  } = {},
) {
  return decideAfterHaiku({
    versions: opts.versions ?? listed,
    answer: { versionId, sure },
    setText: opts.setText ?? null,
    insertTitle: opts.insertTitle ?? null,
    borderDistance: opts.border === undefined ? 5 : opts.border,
    thresholds: { ...T, ...opts.thresholds },
  });
}

function sonnet(
  versionId: string | null,
  sure: number,
  border: number | null = 5,
  thresholds: Partial<IntakeVerdictThresholds> = {},
) {
  return decideAfterSonnet({
    versions: listed,
    answer: { versionId, sure, runnerUpId: "stars" },
    borderDistance: border,
    thresholds: { ...T, ...thresholds },
  }).verdict;
}

describe("serial", () => {
  test("digits over digits only", () => {
    expect(parseSerial("57/299")).toEqual({ copy: 57, printRun: 299 });
    expect(parseSerial(" 007/010 ")).toEqual({ copy: 7, printRun: 10 });
    for (const text of ["Production Run: 125", "57 of 299", "/299", "1/0", "", null]) {
      expect(parseSerial(text)).toBeNull();
    }
  });

  test("drops a known different run and keeps an unknown one", () => {
    const rowRun = version("a", "parallel", "A", 50);
    const cardRun = version("b", "parallel", "B", undefined, 299);
    const unknown = version("c", "parallel", "C");
    expect(
      narrowByPrintRun([rowRun, cardRun, unknown], 299).map((v) => v.versionId),
    ).toEqual(["b", "c"]);
  });

  test("a card's own run is read before its row's", () => {
    const own = version("a", "parallel", "A", 50, 299);
    expect(narrowByPrintRun([own], 299)).toEqual([own]);
    expect(narrowByPrintRun([own], 50)).toEqual([]);
  });

  test("one same-run version with no unknown left is Matched with no model", () => {
    const step = decideBeforeModel(
      found([version("a", "parallel", "A", 50), version("b", "parallel", "B", 299)]),
      "57/299",
    );
    expect(verdictOf(step)).toMatchObject({
      band: "matched",
      decidedBy: "serial",
      versionId: "b",
      sure: null,
    });
  });

  test("a same-run version beside an unknown one goes to Haiku", () => {
    const step = decideBeforeModel(
      found([base, version("a", "parallel", "A", 50), version("b", "parallel", "B", 299)]),
      "57/299",
    );
    expect(step).toMatchObject({
      kind: "needsHaiku",
      versions: [{ versionId: "base" }, { versionId: "b" }],
    });
  });

  test.each([
    ["the Base row", base],
    ["a parallel", gold],
  ])("%s left alone with no known run after dropping is Check this", (_, survivor) => {
    const step = decideBeforeModel(
      found([survivor, version("a", "parallel", "A", 50)]),
      "57/299",
    );
    expect(verdictOf(step)).toMatchObject({
      band: "checkThis",
      reason: "serialUnconfirmed",
      decidedBy: null,
      versionId: null,
      guessVersionId: survivor.versionId,
      versions: [survivor],
    });
  });

  test("a card with only one version to begin with is still Matched", () => {
    expect(verdictOf(decideBeforeModel(found([base]), "57/299"))).toMatchObject({
      band: "matched",
      decidedBy: "single",
      versionId: "base",
    });
  });

  test("one same-run version left after dropping is still Matched", () => {
    const step = decideBeforeModel(
      found([version("a", "parallel", "A", 50), version("b", "parallel", "B", 299)]),
      "57/299",
    );
    expect(verdictOf(step)).toMatchObject({
      band: "matched",
      decidedBy: "serial",
      versionId: "b",
    });
  });

  test("nothing left is Check this, the serial and NB disagree", () => {
    const versions = [version("a", "parallel", "A", 50)];
    expect(verdictOf(decideBeforeModel(found(versions), "57/299"))).toMatchObject({
      band: "checkThis",
      reason: "serialDisagrees",
      versionId: null,
      versions,
    });
  });

  test("no serial, or text that is not one, drops nothing", () => {
    const versions = [version("a", "parallel", "A", 25), base];
    for (const serial of [null, "Production Run: 125"]) {
      expect(decideBeforeModel(found(versions), serial)).toEqual({
        kind: "needsHaiku",
        versions,
      });
    }
  });
});

describe("before any model", () => {
  test.each([
    [{ kind: "lookupFailed" } as const, "lookupFailed"],
    [{ kind: "notFound" } as const, "notFound"],
    [found([]), "notFound"],
  ])("Check this when %o", (input, reason) => {
    expect(verdictOf(decideBeforeModel(input, null))).toMatchObject({
      band: "checkThis",
      reason,
      decidedBy: null,
      versionId: null,
    });
  });

  test("a tie carries the sets", () => {
    expect(
      verdictOf(decideBeforeModel({ kind: "tie", setIds: ["x", "y"] }, null)),
    ).toMatchObject({ band: "checkThis", reason: "tie", tiedSetIds: ["x", "y"] });
  });

  test("one version is Matched", () => {
    expect(verdictOf(decideBeforeModel(found([gold]), null))).toMatchObject({
      band: "matched",
      decidedBy: "single",
      reason: "singleVersion",
      versionId: "gold",
    });
  });
});

describe("Haiku says Base", () => {
  test.each([
    [85, "matched"],
    [84, "likelyBase"],
    [70, "likelyBase"],
  ])("sure %i with the border within 20 is %s", (sure, band) => {
    expect(verdictOf(haiku("base", sure, { border: 20 }))).toMatchObject({
      band,
      decidedBy: "haiku",
      sure,
      versionId: "base",
    });
  });

  test("sure 69 goes to Sonnet", () => {
    expect(haiku("base", 69)).toMatchObject({ kind: "needsSonnet" });
  });

  test("a border over 20 goes to Sonnet however sure", () => {
    expect(haiku("base", 100, { border: 20.1 })).toMatchObject({ kind: "needsSonnet" });
  });

  test("exactly one listed insert's name printed wins, whatever sure and border", () => {
    const step = haiku("base", 10, { border: 90, insertTitle: "Silver-Stars" });
    expect(verdictOf(step)).toMatchObject({
      band: "matched",
      decidedBy: "printedName",
      versionId: "stars",
      sure: null,
    });
  });

  test("two printed names are not used", () => {
    const aces = version("aces", "insert", "Aces");
    const step = haiku("base", 90, {
      versions: [...listed, aces],
      setText: "Silver Stars",
      insertTitle: "Aces",
    });
    expect(verdictOf(step)).toMatchObject({ decidedBy: "haiku", versionId: "base" });
  });

  test("the printed name must be whole words, over 3 characters, on an insert", () => {
    const short = version("ace", "insert", "Ace");
    expect(printedInsertVersion([stars], "silver starship", null)).toBeNull();
    expect(printedInsertVersion([short], "ace", null)).toBeNull();
    expect(printedInsertVersion([gold], "gold", null)).toBeNull();
    expect(printedInsertVersion([stars], "Topps Silver", "Stars")).toBe(stars);
  });

  test("Base is the Base-kind row, not a title elsewhere or a numbered row", () => {
    expect(isBaseVersion(base)).toBe(true);
    expect(isBaseVersion(version("x", "variantType", "bases"))).toBe(true);
    expect(isBaseVersion(version("x", "insert", "Base"))).toBe(false);
    expect(isBaseVersion(version("x", "variantType", "Base Set"))).toBe(false);
    expect(isBaseVersion(version("x", "variantType", "Base", 99))).toBe(false);
  });
});

describe("no confirmed Base scan", () => {
  const at = (noBaseScan: "pass" | "sonnet" | "likelyBase", sure: number) =>
    haiku("base", sure, { border: null, thresholds: { noBaseScan } });

  test("pass treats it as usual", () => {
    expect(verdictOf(at("pass", 85)).band).toBe("matched");
    expect(verdictOf(at("pass", 84)).band).toBe("likelyBase");
    expect(at("pass", 69).kind).toBe("needsSonnet");
  });

  test("sonnet always asks Sonnet", () => {
    expect(at("sonnet", 100).kind).toBe("needsSonnet");
  });

  test("likelyBase never goes above Likely Base", () => {
    expect(verdictOf(at("likelyBase", 100)).band).toBe("likelyBase");
    expect(at("likelyBase", 69).kind).toBe("needsSonnet");
  });

  test("a printed name still wins under either", () => {
    for (const noBaseScan of ["sonnet", "likelyBase"] as const) {
      const step = haiku("base", 10, {
        border: null,
        setText: "silver stars",
        thresholds: { noBaseScan },
      });
      expect(verdictOf(step).versionId).toBe("stars");
    }
  });

  test("the settings do nothing when the set has a Base scan", () => {
    const step = haiku("base", 90, { thresholds: { noBaseScan: "sonnet" } });
    expect(verdictOf(step).band).toBe("matched");
  });

  test("the stricter bars are off by default and apply only without a scan", () => {
    expect(verdictOf(haiku("gold", 70, { border: null })).band).toBe("matched");
    expect(sonnet("gold", 85, null).band).toBe("matched");

    const strict = { noBaseScanOtherBar: 80, noBaseScanSonnetBar: 90 };
    expect(haiku("gold", 79, { border: null, thresholds: strict }).kind).toBe(
      "needsSonnet",
    );
    expect(verdictOf(haiku("gold", 80, { border: null, thresholds: strict })).band).toBe(
      "matched",
    );
    expect(sonnet("gold", 89, null, strict).band).toBe("checkThis");
    expect(sonnet("gold", 90, null, strict).band).toBe("matched");
    expect(verdictOf(haiku("gold", 70, { thresholds: strict })).band).toBe("matched");
    expect(sonnet("gold", 85, 5, strict).band).toBe("matched");
  });
});

describe("Haiku says another version", () => {
  test("70 is Matched, border unused", () => {
    expect(verdictOf(haiku("gold", 70, { border: 90 }))).toMatchObject({
      band: "matched",
      decidedBy: "haiku",
      versionId: "gold",
    });
  });

  test.each([
    ["gold", 69],
    [null, 100],
    ["unsure", 100],
    ["gold", Number.NaN],
  ])("%s at %f goes to Sonnet", (id, sure) => {
    expect(haiku(id, sure)).toEqual({ kind: "needsSonnet", versions: listed });
  });
});

describe("Sonnet", () => {
  test("85 is Matched, Base included, whatever the border", () => {
    expect(sonnet("base", 85, 90)).toMatchObject({
      band: "matched",
      decidedBy: "sonnet",
      sure: 85,
      versionId: "base",
      guessVersionId: null,
      runnerUpVersionId: "stars",
    });
  });

  test("84 is Check this with its best guess", () => {
    expect(sonnet("gold", 84)).toMatchObject({
      band: "checkThis",
      reason: "unsure",
      versionId: null,
      guessVersionId: "gold",
    });
  });

  test("a version that was not listed is never chosen", () => {
    expect(sonnet("elsewhere", 100)).toMatchObject({
      band: "checkThis",
      versionId: null,
      guessVersionId: null,
    });
  });
});
