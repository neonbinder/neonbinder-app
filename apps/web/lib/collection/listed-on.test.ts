import { describe, expect, it } from "vitest";
import { bscListedOn, ebayListedOn, myslabsListedOn, type BscSyncFacts } from "./listed-on";

describe("ebayListedOn (NEO-793)", () => {
  it("a live link is listed, with or without a pending row", () => {
    expect(ebayListedOn({ linkStatuses: ["live"], outboxPending: false, copyToList: true })).toBe("listed");
    expect(ebayListedOn({ linkStatuses: ["live"], outboxPending: true, copyToList: true })).toBe("listed");
  });

  it("one live bucket wins over an ended or draft one", () => {
    expect(ebayListedOn({ linkStatuses: ["ended", "draft", "live"], outboxPending: false, copyToList: true })).toBe("listed");
  });

  it("a draft (what is left after eBay refused the publish) is off without a pending row, queued with one", () => {
    expect(ebayListedOn({ linkStatuses: ["draft"], outboxPending: false, copyToList: true })).toBe("off");
    expect(ebayListedOn({ linkStatuses: ["ended", "draft"], outboxPending: false, copyToList: true })).toBe("off");
    expect(ebayListedOn({ linkStatuses: ["draft"], outboxPending: true, copyToList: true })).toBe("queued");
    expect(ebayListedOn({ linkStatuses: ["ended", "draft"], outboxPending: true, copyToList: true })).toBe("queued");
  });

  it("a pending row with no live link is queued", () => {
    expect(ebayListedOn({ linkStatuses: [], outboxPending: true, copyToList: true })).toBe("queued");
    expect(ebayListedOn({ linkStatuses: ["ended"], outboxPending: true, copyToList: true })).toBe("queued");
  });

  it("an ended link or none, and nothing pending, is off", () => {
    expect(ebayListedOn({ linkStatuses: [], outboxPending: false, copyToList: true })).toBe("off");
    expect(ebayListedOn({ linkStatuses: ["ended"], outboxPending: false, copyToList: true })).toBe("off");
  });
});

describe("myslabsListedOn (NEO-793)", () => {
  it("a live slab is listed, pending row or not", () => {
    expect(myslabsListedOn({ linkStatuses: ["live"], outboxPending: false, copyToList: true })).toBe("listed");
    expect(myslabsListedOn({ linkStatuses: ["live"], outboxPending: true, copyToList: true })).toBe("listed");
  });

  it("a pending link (also set for a sold slab) is not listed: off, or queued with a pending row", () => {
    expect(myslabsListedOn({ linkStatuses: ["pending"], outboxPending: false, copyToList: true })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: ["sold", "pending"], outboxPending: false, copyToList: true })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: ["pending"], outboxPending: true, copyToList: true })).toBe("queued");
    expect(myslabsListedOn({ linkStatuses: ["pending", "live"], outboxPending: false, copyToList: true })).toBe("listed");
  });

  it("a pending row with nothing live is queued, ended and sold links included", () => {
    expect(myslabsListedOn({ linkStatuses: [], outboxPending: true, copyToList: true })).toBe("queued");
    expect(myslabsListedOn({ linkStatuses: ["ended"], outboxPending: true, copyToList: true })).toBe("queued");
    expect(myslabsListedOn({ linkStatuses: ["sold"], outboxPending: true, copyToList: true })).toBe("queued");
  });

  it("a posting link with no row (the mayBeListed hold), ended and sold are off", () => {
    expect(myslabsListedOn({ linkStatuses: ["posting"], outboxPending: false, copyToList: true })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: ["ended"], outboxPending: false, copyToList: true })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: ["sold", "ended"], outboxPending: false, copyToList: true })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: [], outboxPending: false, copyToList: true })).toBe("off");
  });
});

describe("nothing left to list (NEO-982)", () => {
  it.each([
    ["eBay", ebayListedOn],
    ["MySlabs", myslabsListedOn],
  ] as const)("%s: a pending row with no copy to list is off; a live listing stays listed", (_site, listedOn) => {
    expect(listedOn({ linkStatuses: [], outboxPending: true, copyToList: false })).toBe("off");
    expect(listedOn({ linkStatuses: ["ended"], outboxPending: true, copyToList: false })).toBe("off");
    expect(listedOn({ linkStatuses: ["live"], outboxPending: true, copyToList: false })).toBe("listed");
    expect(listedOn({ linkStatuses: ["live"], outboxPending: false, copyToList: false })).toBe("listed");
  });
});

describe("bscListedOn (NEO-793)", () => {
  const sync: BscSyncFacts = { lastSuccessAt: 1000, status: "idle", problems: [], problemsTotal: 0 };
  const base = { cardId: "card1", bscRef: "ref1", hasBscLink: true, syncing: true, pushableConditions: 2, outboxPending: false, sync };

  it("every condition holding and no pending row is listed", () => {
    expect(bscListedOn(base)).toBe("listed");
  });

  it("every condition holding and a pending row is queued", () => {
    expect(bscListedOn({ ...base, outboxPending: true })).toBe("queued");
  });

  it("a BSC sign-in that is not syncing is off, whatever the record or a pending row says", () => {
    expect(bscListedOn({ ...base, syncing: false })).toBe("off");
    expect(bscListedOn({ ...base, syncing: false, outboxPending: true })).toBe("off");
    expect(bscListedOn({ ...base, syncing: false, sync: null, outboxPending: true })).toBe("off");
  });

  it("no BSC link is off, pending row or not", () => {
    expect(bscListedOn({ ...base, hasBscLink: false })).toBe("off");
    expect(bscListedOn({ ...base, hasBscLink: false, outboxPending: true })).toBe("off");
  });

  it("nothing BSC would push (no pushable condition) is off", () => {
    expect(bscListedOn({ ...base, pushableConditions: 0 })).toBe("off");
    expect(bscListedOn({ ...base, pushableConditions: 0, outboxPending: true })).toBe("off");
  });

  it("no sync record, or one that never succeeded, with nothing pending is off", () => {
    expect(bscListedOn({ ...base, sync: null })).toBe("off");
    expect(bscListedOn({ ...base, sync: { ...sync, lastSuccessAt: undefined } })).toBe("off");
  });

  it("a pending row is queued even when the set has no sync record or no lastSuccessAt yet", () => {
    expect(bscListedOn({ ...base, sync: null, outboxPending: true })).toBe("queued");
    expect(bscListedOn({ ...base, sync: { ...sync, lastSuccessAt: undefined }, outboxPending: true })).toBe("queued");
  });

  it("a latest run that ended in an error (rows cleared, nothing pending) is off despite lastSuccessAt", () => {
    expect(bscListedOn({ ...base, sync: { ...sync, status: "error" } })).toBe("off");
  });

  it("an errored run that kept the card's row is still queued; a run in progress does not hold a listed card back", () => {
    expect(bscListedOn({ ...base, sync: { ...sync, status: "error" }, outboxPending: true })).toBe("queued");
    expect(bscListedOn({ ...base, sync: { ...sync, status: "running" } })).toBe("listed");
  });

  it("a card-level problem (no link, shared link) is off, pending row or not", () => {
    const named: BscSyncFacts = { ...sync, problems: [{ cardId: "other", reason: "sharedLink" }, { cardId: "card1", reason: "sharedLink" }], problemsTotal: 2 };
    expect(bscListedOn({ ...base, sync: named })).toBe("off");
    expect(bscListedOn({ ...base, sync: named, outboxPending: true })).toBe("off");
  });

  it("another card's problem does not hold this card back", () => {
    const other: BscSyncFacts = { ...sync, problems: [{ cardId: "other", reason: "sharedLink" }, { reason: "rejected" }], problemsTotal: 2 };
    expect(bscListedOn({ ...base, sync: other })).toBe("listed");
  });

  it("a stored list shorter than the true count, with the card not named, cannot be confirmed: off", () => {
    const cut: BscSyncFacts = { ...sync, problems: [{ cardId: "other", reason: "sharedLink" }], problemsTotal: 250 };
    expect(bscListedOn({ ...base, sync: cut })).toBe("off");
    expect(bscListedOn({ ...base, sync: cut, outboxPending: true })).toBe("off");
  });

  it("a record with no problemsTotal reads its stored list as the whole of it", () => {
    expect(bscListedOn({ ...base, sync: { lastSuccessAt: 1, status: "idle", problems: [], problemsTotal: undefined } })).toBe("listed");
  });
  const withProblems = (
    problems: BscSyncFacts["problems"],
    over: Partial<BscSyncFacts> = {},
  ): BscSyncFacts => ({ ...sync, problems, problemsTotal: problems.length, ...over });

  it("W1: a duplicate_sheet_row (stored with only the card's own BSC ref, no card id) is off for a one-condition card", () => {
    const dup = withProblems([{ platformCardId: "ref1", reason: "rejected", duplicateSheetRow: true }]);
    expect(bscListedOn({ ...base, pushableConditions: 1, sync: dup })).toBe("off");
    expect(bscListedOn({ ...base, pushableConditions: 1, sync: dup, outboxPending: true })).toBe("off");
  });

  it("D1: a rejected ZERO put (own ref, no card id) never blocks a pushable condition", () => {
    // pushable {NM, EX}: priceTooHigh on NM, plus a rejected zero for a condition NB does not hold.
    const withZero = withProblems([
      { cardId: "card1", platformCardId: "ref1", reason: "priceTooHigh" },
      { platformCardId: "ref1", reason: "rejected" },
    ]);
    expect(bscListedOn({ ...base, pushableConditions: 2, sync: withZero })).toBe("listed");
    expect(bscListedOn({ ...base, pushableConditions: 2, sync: withZero, outboxPending: true })).toBe("queued");
    // A zero alone is no block even on a one-condition card.
    const zeroOnly = withProblems([{ platformCardId: "ref1", reason: "rejected" }]);
    expect(bscListedOn({ ...base, pushableConditions: 1, sync: zeroOnly })).toBe("listed");
    // A duplicate sheet row still counts as a blocked condition.
    const withDup = withProblems([
      { cardId: "card1", platformCardId: "ref1", reason: "priceTooHigh" },
      { platformCardId: "ref1", reason: "rejected", duplicateSheetRow: true },
    ]);
    expect(bscListedOn({ ...base, pushableConditions: 2, sync: withDup })).toBe("off");
  });

  it("W1: a problem naming another card's ref does not touch this card", () => {
    const other = withProblems([{ platformCardId: "ref2", reason: "rejected" }]);
    expect(bscListedOn({ ...base, pushableConditions: 1, sync: other })).toBe("listed");
    expect(bscListedOn({ ...base, bscRef: undefined, pushableConditions: 1, sync: withProblems([{ reason: "rejected" }]) })).toBe("listed");
  });

  it("a problem on one condition does not blank the conditions the drain still pushed", () => {
    for (const reason of ["notOnSheet", "noPrice", "priceTooHigh", "rejected"]) {
      const one = withProblems([{ cardId: "card1", platformCardId: "ref1", reason }]);
      expect(bscListedOn({ ...base, pushableConditions: 2, sync: one })).toBe("listed");
      expect(bscListedOn({ ...base, pushableConditions: 2, sync: one, outboxPending: true })).toBe("queued");
      expect(bscListedOn({ ...base, pushableConditions: 1, sync: one })).toBe("off");
    }
  });

  it("problems that cover every pushable condition make the card off", () => {
    const both = withProblems([
      { cardId: "card1", reason: "noPrice" },
      { cardId: "card1", reason: "notOnSheet" },
    ]);
    expect(bscListedOn({ ...base, pushableConditions: 2, sync: both })).toBe("off");
    expect(bscListedOn({ ...base, pushableConditions: 3, sync: both })).toBe("listed");
  });

  it("graded and no-condition problems are copy-level: the copies the drain still pushed keep the card listed", () => {
    const fold = withProblems([
      { cardId: "card1", reason: "graded" },
      { cardId: "card1", reason: "noCondition" },
    ]);
    expect(bscListedOn({ ...base, pushableConditions: 1, sync: fold })).toBe("listed");
    expect(bscListedOn({ ...base, pushableConditions: 1, sync: fold, outboxPending: true })).toBe("queued");
  });

  it("a photo refresh that gave up leaves the stock listed", () => {
    const gaveUp = withProblems([{ cardId: "card1", reason: "rejected", photoRefreshGaveUp: true }]);
    expect(bscListedOn({ ...base, pushableConditions: 1, sync: gaveUp })).toBe("listed");
  });

  it("a shared or missing BSC id blocks every condition", () => {
    for (const reason of ["sharedLink", "noLink"]) {
      expect(bscListedOn({ ...base, sync: withProblems([{ cardId: "card1", reason }]) })).toBe("off");
    }
  });
});
