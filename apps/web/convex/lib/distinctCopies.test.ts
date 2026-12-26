/**
 * NEO-979 — which raw copies list on their own, who keeps the card's existing
 * listing, and which copy a sale on an unowned card listing takes.
 */
import { describe, expect, test } from "vitest";
import {
  chooseUnownedSaleCopies,
  comparePicturedFirst,
  isDistinctCopy,
  keeperOfCardListing,
  type PicturedCopy,
} from "./distinctCopies";

const copy = (copyId: string, over: Partial<PicturedCopy> = {}): PicturedCopy => ({
  copyId,
  homeId: "box",
  creationTime: 1000,
  hasPhotos: true,
  ...over,
});

describe("isDistinctCopy", () => {
  test.each([
    ["a raw copy of a 1/1", { graded: false, printRun: 1 }, true],
    ["a raw copy with its own serial number", { graded: false, serialNumber: "12/50", printRun: 50 }, true],
    ["a serial number on a card with no print run", { graded: false, serialNumber: "7" }, true],
    ["a numbered card whose copy has no serial", { graded: false, printRun: 50 }, false],
    ["an ordinary copy", { graded: false }, false],
    ["a blank serial", { graded: false, serialNumber: "   " }, false],
    ["a null serial and null print run", { graded: false, serialNumber: null, printRun: null }, false],
    ["a graded 1/1 (graded lists its own way)", { graded: true, printRun: 1, serialNumber: "1/1" }, false],
  ])("%s", (_name, input, expected) => {
    expect(isDistinctCopy(input)).toBe(expected);
  });
});

describe("comparePicturedFirst", () => {
  test("a copy with photos sorts before an older one without", () => {
    const old = copy("a", { hasPhotos: false, acquiredOn: "2020-01-01" });
    const pictured = copy("b", { acquiredOn: "2026-01-01" });
    expect([old, pictured].sort(comparePicturedFirst)[0]).toBe(pictured);
  });
  test("between two pictured copies the older wins", () => {
    const older = copy("b", { acquiredOn: "2020-01-01" });
    const newer = copy("a", { acquiredOn: "2026-01-01" });
    expect([newer, older].sort(comparePicturedFirst)[0]).toBe(older);
  });
});

describe("keeperOfCardListing", () => {
  const base = { ownerCopyId: null, out: true, hasShared: false, distinct: [copy("a")] };

  test("a listing that already belongs to a copy stays with it, and ordinary copies move off it", () => {
    expect(keeperOfCardListing({ ...base, ownerCopyId: "z", hasShared: true })).toEqual({
      copyId: "z",
      sharedMoves: true,
    });
  });
  test("an owned listing stays with its owner even once it is no longer out", () => {
    expect(keeperOfCardListing({ ...base, ownerCopyId: "z", out: false })).toEqual({ copyId: "z", sharedMoves: true });
  });
  test("while ordinary copies remain the card listing stays theirs", () => {
    expect(keeperOfCardListing({ ...base, hasShared: true })).toEqual({ copyId: null, sharedMoves: false });
  });
  test("a listing that is not up is not handed to anybody", () => {
    expect(keeperOfCardListing({ ...base, out: false })).toEqual({ copyId: null, sharedMoves: false });
  });
  test("with only distinct copies left, the one the listing pictures takes it over an older one", () => {
    const distinct = [copy("old", { acquiredOn: "2020-01-01" }), copy("shown", { acquiredOn: "2026-01-01" })];
    expect(keeperOfCardListing({ ...base, distinct, isPictured: (id) => id === "shown" }).copyId).toBe("shown");
  });
  test("when nothing says which is pictured, a copy with photos beats an older one without, then the oldest", () => {
    const distinct = [
      copy("bare", { hasPhotos: false, acquiredOn: "2019-01-01" }),
      copy("newer", { acquiredOn: "2026-01-01" }),
      copy("older", { acquiredOn: "2024-01-01" }),
    ];
    expect(keeperOfCardListing({ ...base, distinct }).copyId).toBe("older");
  });
  test("with no distinct copy at all, nobody takes it", () => {
    expect(keeperOfCardListing({ ...base, distinct: [] })).toEqual({ copyId: null, sharedMoves: false });
  });
});

describe("chooseUnownedSaleCopies", () => {
  const line = (
    copyId: string,
    over: Partial<PicturedCopy & { quantity: number; distinct: boolean; pictured: boolean }> = {},
  ) => ({ ...copy(copyId), quantity: 1, distinct: false, pictured: false, ...over });

  test("an unpictured distinct copy is never taken while ordinary copies exist", () => {
    const out = chooseUnownedSaleCopies(
      [line("serial", { distinct: true, acquiredOn: "2020-01-01" }), line("plain", { acquiredOn: "2026-01-01" })],
      1,
    );
    expect(out).toEqual({ decrements: [{ copyId: "plain", by: 1 }], shortfall: 0 });
  });
  test("selling more than the ordinary copies hold is short, not taken from a distinct copy", () => {
    const out = chooseUnownedSaleCopies([line("serial", { distinct: true }), line("plain")], 3);
    expect(out).toEqual({ decrements: [{ copyId: "plain", by: 1 }], shortfall: 2 });
  });
  test("the pictured distinct copy comes first", () => {
    const out = chooseUnownedSaleCopies(
      [line("plain"), line("shown", { distinct: true, pictured: true, acquiredOn: "2026-01-01" })],
      1,
    );
    expect(out.decrements).toEqual([{ copyId: "shown", by: 1 }]);
  });
  test("with only distinct copies, one is taken even though none was pictured", () => {
    const out = chooseUnownedSaleCopies(
      [line("b", { distinct: true, acquiredOn: "2026-01-01" }), line("a", { distinct: true, acquiredOn: "2020-01-01" })],
      1,
    );
    expect(out.decrements).toEqual([{ copyId: "a", by: 1 }]);
  });
  test("copies with no stock are ignored, so a spent ordinary line does not protect the distinct one", () => {
    const out = chooseUnownedSaleCopies([line("plain", { quantity: 0 }), line("serial", { distinct: true })], 1);
    expect(out).toEqual({ decrements: [{ copyId: "serial", by: 1 }], shortfall: 0 });
  });
  test.each([0, -1, 1.5, Number.NaN])("a sale of %s takes nothing", (sold) => {
    expect(chooseUnownedSaleCopies([line("a")], sold)).toEqual({ decrements: [], shortfall: 0 });
  });
});
