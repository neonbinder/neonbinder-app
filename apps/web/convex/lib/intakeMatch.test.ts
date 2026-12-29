/**
 * NEO-379 — the intake matcher's rules, pinned on fixtures shaped like the
 * cases the plan's collector review listed: shared numbers, variations,
 * number/player conflicts, multi-player cards, prefixed numbers and OCR
 * look-alikes.
 */

import { describe, expect, test } from "vitest";
import {
  INTAKE_MATCHED_MIN,
  INTAKE_NONE_BELOW,
  intakeAsksRepeat,
  intakeBandFor,
  intakeBulkGroup,
  intakeLeastSure,
  intakeNamesFor,
  intakeSavedPairOwns,
  intakeShownCheckState,
  intakeTiles,
  matchIntakePair,
  normalizeIntakeCardNumber,
  type IntakeCandidate,
} from "./intakeMatch";

const set: IntakeCandidate[] = [
  { id: "c1", cardNumber: "1", names: ["Shohei Ohtani"], team: "Los Angeles Dodgers" },
  { id: "c2", cardNumber: "2", names: ["Mike Trout"], team: "Los Angeles Angels" },
  { id: "c27", cardNumber: "27", names: ["Aaron Judge"], team: "New York Yankees" },
  // #27 has a photo variation of Judge.
  { id: "c27v", cardNumber: "27", names: ["Aaron Judge"], team: "New York Yankees", variationOf: "c27" },
  // Two different cards share #150 (an SP image swap with a different player).
  { id: "c150a", cardNumber: "150", names: ["Juan Soto"], team: "New York Yankees" },
  { id: "c150b", cardNumber: "150", names: ["Gunnar Henderson"], team: "Baltimore Orioles" },
  // Two Ohtani cards, so the player alone is a tie.
  { id: "c300", cardNumber: "300", names: ["Shohei Ohtani"], team: "Los Angeles Dodgers" },
  // Multi-player card.
  { id: "c400", cardNumber: "400", names: ["Aaron Judge", "Juan Soto"], team: "New York Yankees" },
  // An auto with a lettered number.
  { id: "cRA", cardNumber: "RA-MT", names: ["Mike Trout"], team: "Los Angeles Angels" },
];

const read = (cardNumber: string | null, players: string[] = [], team: string | null = null) => ({
  cardNumber,
  players,
  team,
});

describe("normalizeIntakeCardNumber", () => {
  test("drops #, spaces, case and leading zeros, keeps letter prefixes", () => {
    expect(normalizeIntakeCardNumber("#007")).toBe("7");
    expect(normalizeIntakeCardNumber(" no. 27 ")).toBe("27");
    expect(normalizeIntakeCardNumber("ra-mt")).toBe("RA-MT");
    expect(normalizeIntakeCardNumber("PR-012")).toBe("PR-12");
    expect(normalizeIntakeCardNumber("0")).toBe("0");
  });
});

describe("intakeBandFor", () => {
  test("no card is none; the thresholds split matched from check", () => {
    expect(intakeBandFor(null, 99)).toBe("none");
    expect(intakeBandFor("x", INTAKE_NONE_BELOW - 1)).toBe("none");
    expect(intakeBandFor("x", INTAKE_MATCHED_MIN - 1)).toBe("check");
    expect(intakeBandFor("x", INTAKE_MATCHED_MIN)).toBe("matched");
  });
});

describe("matchIntakePair", () => {
  test("number and player agree: matched", () => {
    const m = matchIntakePair(read("2", ["M. Trout"]), set);
    expect(m).toMatchObject({ cardId: "c2", band: "matched", reason: "numberAndPlayer" });
  });

  test("a unique number with no player read is still matched", () => {
    const m = matchIntakePair(read("#002"), set);
    expect(m).toMatchObject({ cardId: "c2", band: "matched", reason: "numberOnly" });
  });

  test("a number/player disagreement proposes the number's card and asks", () => {
    // Read #2 but the name says Judge: the number ranks higher, the band says check.
    const m = matchIntakePair(read("2", ["Aaron Judge"]), set);
    expect(m.cardId).toBe("c2");
    expect(m.band).toBe("check");
    expect(m.reason).toBe("numberPlayerConflict");
    expect(m.candidates).toEqual(["c2", "c27", "c400"]);
  });

  test("a player the variant does not know leaves a unique number at check", () => {
    const m = matchIntakePair(read("2", ["Somebody Else"]), set);
    expect(m).toMatchObject({ cardId: "c2", band: "check", reason: "playerUnconfirmed" });
  });

  test("a variation is not a tie: the parent is proposed, the variation listed", () => {
    const m = matchIntakePair(read("27", ["Judge"]), set);
    expect(m).toMatchObject({ cardId: "c27", band: "matched", variations: ["c27v"] });
  });

  test("a shared number is picked by the player, but only to check", () => {
    const m = matchIntakePair(read("150", ["Gunnar Henderson"]), set);
    expect(m).toMatchObject({ cardId: "c150b", band: "check", reason: "numberSharedPlayerPicked" });
    expect(m.candidates).toEqual(["c150b", "c150a"]);
  });

  test("a shared number nothing breaks stays unmatched, never the first card", () => {
    const m = matchIntakePair(read("150"), set);
    expect(m).toMatchObject({ cardId: null, band: "none", reason: "numberShared" });
    expect(m.candidates).toEqual(["c150a", "c150b"]);
  });

  test("a multi-player card matches on any one name read", () => {
    const m = matchIntakePair(read("400", ["Juan Soto"]), set);
    expect(m).toMatchObject({ cardId: "c400", band: "matched", reason: "numberAndPlayer" });
  });

  test("a lettered auto number keeps its prefix", () => {
    const m = matchIntakePair(read("RA-MT", ["Mike Trout"]), set);
    expect(m).toMatchObject({ cardId: "cRA", band: "matched" });
  });

  test("the variant's marketplace prefix is taken off the read number", () => {
    const dk: IntakeCandidate[] = [{ id: "dk12", cardNumber: "12", names: ["Ken Griffey Jr."] }];
    const m = matchIntakePair(read("DK-12", ["Ken Griffey"]), dk, "DK-");
    expect(m).toMatchObject({ cardId: "dk12", band: "matched" });
    // Without the prefix known, nothing matches on the number.
    expect(matchIntakePair(read("DK-12"), dk).cardId).toBeNull();
  });

  test("an OCR look-alike number is a lead, never matched on its own", () => {
    const m = matchIntakePair(read("2O"), [{ id: "c20", cardNumber: "20", names: ["X Y"] }]);
    expect(m).toMatchObject({ cardId: "c20", band: "check", reason: "numberFuzzy" });
    const withPlayer = matchIntakePair(read("2O", ["X Y"]), [{ id: "c20", cardNumber: "20", names: ["X Y"] }]);
    expect(withPlayer.band).toBe("check");
  });

  test("no number hit: a player naming one card is proposed to check", () => {
    const m = matchIntakePair(read("999", ["Mike Trout"]), set.filter((c) => c.id !== "cRA"));
    expect(m).toMatchObject({ cardId: "c2", band: "check", reason: "playerOnly" });
  });

  test("no number hit: a player on several cards is a tie unless the team breaks it", () => {
    const tie = matchIntakePair(read(null, ["Shohei Ohtani"]), set);
    expect(tie).toMatchObject({ cardId: null, reason: "playerShared" });
    expect(tie.candidates).toEqual(["c1", "c300"]);
    const teams: IntakeCandidate[] = [
      { id: "a", cardNumber: "1", names: ["Will Smith"], team: "Los Angeles Dodgers" },
      { id: "b", cardNumber: "2", names: ["Will Smith"], team: "Atlanta Braves" },
    ];
    const byTeam = matchIntakePair(read(null, ["Will Smith"], "Braves"), teams);
    expect(byTeam).toMatchObject({ cardId: "b", band: "check" });
  });

  test("nothing read, and nothing fitting", () => {
    expect(matchIntakePair(read(null), set).reason).toBe("nothingRead");
    expect(matchIntakePair(read("999", ["Nobody Here"]), set)).toMatchObject({
      cardId: null,
      band: "none",
      reason: "noMatch",
    });
  });
});

describe("intakeNamesFor", () => {
  test("printed names plus the card name split on multi-player separators", () => {
    expect(
      intakeNamesFor("Aaron Judge / Juan Soto", [{ nameOnCard: "Aaron Judge" }]),
    ).toEqual(["Aaron Judge", "Juan Soto"]);
    expect(intakeNamesFor("Doc Gooden", undefined)).toEqual(["Doc Gooden"]);
  });
});

describe("intakeBulkGroup (NEO-939)", () => {
  const open = { cardId: "c1", band: "matched" as const };
  test("Matched and Likely Base are separate groups; Check this is in neither", () => {
    expect(intakeBulkGroup(open)).toBe("matched");
    expect(intakeBulkGroup({ ...open, versionBand: "matched" })).toBe("matched");
    expect(intakeBulkGroup({ ...open, band: "check", versionBand: "likelyBase" })).toBe("likelyBase");
    expect(intakeBulkGroup({ ...open, band: "check", versionBand: "checkThis" })).toBeNull();
  });

  test("no card, set aside or saved is in neither", () => {
    expect(intakeBulkGroup({ band: "matched" })).toBeNull();
    expect(intakeBulkGroup({ ...open, setAside: true })).toBeNull();
    expect(intakeBulkGroup({ ...open, savedAt: 1 })).toBeNull();
  });

  test("on one checklist a kept wide verdict is in neither", () => {
    expect(intakeBulkGroup(open, true)).toBe("matched");
    for (const versionBand of ["likelyBase", "checkThis"] as const) {
      expect(intakeBulkGroup({ ...open, versionBand }, true)).toBeNull();
    }
  });

  test("a pair still being read waits for its serial number; a check that stopped does not hold it", () => {
    expect(intakeBulkGroup({ ...open, checkState: "pending" })).toBeNull();
    for (const checkState of ["done", "failed", "capped"] as const) {
      expect(intakeBulkGroup({ ...open, checkState })).toBe("matched");
    }
  });
});

describe("intakeTiles (NEO-1073)", () => {
  type Row = Parameters<typeof intakeTiles>[0][number] & { id: string };
  const row = (id: string, at: number, over: Partial<Row> = {}): Row => ({
    id,
    _creationTime: at,
    cardId: "c1",
    ...over,
  });
  const tiles = (rows: Row[], { wide = false, ownLine = [] as string[] } = {}) =>
    intakeTiles(rows, { wide, ownLine: (cardId) => ownLine.includes(cardId) }).map((t) => t.map((r) => r.id));
  const mark = { repeatIsSecondCopy: true };

  test("open rows of one card are one tile, in the order made; another card has its own", () => {
    expect(tiles([row("b", 2), row("x", 3, { cardId: "c2" }), row("a", 1)])).toEqual([["a", "b"], ["x"]]);
  });

  test("no card, set aside, saved and (wide) still being checked are in no tile", () => {
    const rows = [
      row("a", 1, { cardId: undefined }),
      row("b", 2, { setAside: true }),
      row("c", 3, { savedAt: 1 }),
      row("d", 4, { checkState: "pending", versionBand: "matched" }),
      row("e", 5, { versionBand: "matched" }),
      // Picked by hand: never checked, so not waiting.
      row("f", 6, { byUser: true }),
    ];
    expect(tiles(rows, { wide: true })).toEqual([["e", "f"]]);
    // On one checklist a row still being read for its serial is counted.
    expect(tiles([row("a", 1, { checkState: "pending" }), row("b", 2, { checkAttempt: 0 })])).toEqual([["a", "b"]]);
  });

  test("a serial number or a card that keeps its own line is a tile each", () => {
    expect(tiles([row("a", 1), row("b", 2, { serialNumber: "3/50" }), row("c", 3, { serialNumber: "" })])).toEqual([
      ["b"],
      ["a", "c"],
    ]);
    expect(tiles([row("a", 1), row("b", 2)], { ownLine: ["c1"] })).toEqual([["a"], ["b"]]);
  });

  test("\"Different Cards\" rows are a tile each; an unmarked scan joins the first of them", () => {
    expect(tiles([row("a", 1, mark), row("b", 2, mark)])).toEqual([["a"], ["b"]]);
    expect(tiles([row("a", 1, mark), row("b", 2, mark), row("c", 3)])).toEqual([["a", "c"], ["b"]]);
    // An answered "second copy" from before: one tile, with its unmarked scan.
    expect(tiles([row("a", 1), row("b", 2, mark)])).toEqual([["a", "b"]]);
    // Brought back from set aside, the earlier one counts with the one still marked.
    expect(tiles([row("a", 1), row("b", 2, mark), row("c", 3, mark)])).toEqual([["a", "b"], ["c"]]);
  });
});

describe("intakeLeastSure (NEO-1073)", () => {
  test("the least sure band wins, the earliest of equals", () => {
    type Scan = { id: string; band: "matched" | "check"; versionBand?: "likelyBase" | "checkThis" };
    const matched: Scan = { id: "m", band: "matched" };
    const likely: Scan = { id: "l", band: "check", versionBand: "likelyBase" };
    const check: Scan = { id: "c", band: "check" };
    const checkThis: Scan = { id: "t", band: "check", versionBand: "checkThis" };
    expect(intakeLeastSure([matched, likely]).id).toBe("l");
    expect(intakeLeastSure([likely, checkThis, check]).id).toBe("t");
    expect(intakeLeastSure([matched, { ...matched, id: "n" }]).id).toBe("m");
  });
});

describe("intakeShownCheckState on one checklist (NEO-939)", () => {
  test("a row with a try and no answer waits, whatever the try", () => {
    expect(intakeShownCheckState({ checkAttempt: 0 }, false)).toBe("pending");
    expect(intakeShownCheckState({ checkAttempt: 3 }, false)).toBe("pending");
    expect(intakeShownCheckState({ checkAttempt: 3, byUser: true }, false)).toBe("pending");
  });

  test("a row from before checks, an answered one, a saved or a set-aside one does not", () => {
    expect(intakeShownCheckState({}, false)).toBeUndefined();
    expect(intakeShownCheckState({ checkAttempt: 2, checkState: "done" }, false)).toBe("done");
    expect(intakeShownCheckState({ checkAttempt: 2, savedAt: 1 }, false)).toBeUndefined();
    expect(intakeShownCheckState({ checkAttempt: 2, setAside: true }, false)).toBeUndefined();
  });
});

describe("intakeAsksRepeat (NEO-1073)", () => {
  const scan = (frontIndex: number, extra: Record<string, unknown> = {}) => ({
    pairId: `p${frontIndex}`,
    frontIndex,
    ...extra,
  });
  const serial = { serialNumber: "3/50" };
  const asks = (row: ReturnType<typeof scan>, others: ReturnType<typeof scan>[], savedOwns = false, oneOfOne = false) =>
    intakeAsksRepeat(row, [row, ...others], { oneOfOne, savedOwns });

  test("only a later scan of the same serial, or of a raw 1 of 1", () => {
    expect(asks(scan(2, serial), [scan(0, serial)])).toBe(true);
    expect(asks(scan(0, serial), [scan(2, serial)])).toBe(false);
    expect(asks(scan(2, serial), [scan(0, { serialNumber: "4/50" })])).toBe(false);
    expect(asks(scan(2), [scan(0)])).toBe(false);
    expect(asks(scan(2), [scan(0)], false, true)).toBe(true);
    expect(asks(scan(2), [scan(0, { setAside: true })], false, true)).toBe(false);
    expect(asks(scan(2, { repeatIsSecondCopy: true }), [scan(0)], false, true)).toBe(false);
  });

  test("a saved later scan is asked about on any run, raw 1 of 1 included", () => {
    expect(asks(scan(0, serial), [scan(2, { ...serial, savedAt: 1 })])).toBe(true);
    expect(asks(scan(0), [scan(2, { savedAt: 1 })], false, true)).toBe(true);
  });

  test("a saved later scan already answered \"Second copy\" asks again only where saved scans own", () => {
    const answered = scan(2, { ...serial, savedAt: 1, repeatIsSecondCopy: true });
    expect(asks(scan(0, serial), [answered])).toBe(false);
    expect(asks(scan(0, serial), [answered], true)).toBe(true);
  });

  test("leading zeros don't make another serial; text that doesn't parse is compared trimmed", () => {
    expect(asks(scan(2, { serialNumber: "3/50" }), [scan(0, { serialNumber: "03/50" })])).toBe(true);
    expect(asks(scan(2, { serialNumber: " 003/050 " }), [scan(0, serial)])).toBe(true);
    expect(asks(scan(2, { serialNumber: "3/51" }), [scan(0, serial)])).toBe(false);
    expect(asks(scan(2, { serialNumber: " A3 " }), [scan(0, { serialNumber: "A3" })])).toBe(true);
    expect(asks(scan(2, { serialNumber: "A03" }), [scan(0, { serialNumber: "A3" })])).toBe(false);
  });

  test("on a wide or narrowed run a saved scan comes first, whatever the order", () => {
    const later = scan(2, { ...serial, savedAt: 1 });
    expect(asks(scan(0, serial), [later], true)).toBe(true);
    expect(intakeSavedPairOwns({ scope: {} })).toBe(true);
    expect(intakeSavedPairOwns({ variantId: "v", wasWide: true })).toBe(true);
    expect(intakeSavedPairOwns({ variantId: "v" })).toBe(false);
  });
});
