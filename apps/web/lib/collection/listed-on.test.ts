import { describe, expect, it } from "vitest";
import { bscListedOn, ebayListedOn, myslabsListedOn, type BscSyncFacts } from "./listed-on";

describe("ebayListedOn (NEO-793)", () => {
  it("a live link is listed, with or without a pending row", () => {
    expect(ebayListedOn({ linkStatuses: ["live"], outboxPending: false })).toBe("listed");
    expect(ebayListedOn({ linkStatuses: ["live"], outboxPending: true })).toBe("listed");
  });

  it("one live bucket wins over an ended or draft one", () => {
    expect(ebayListedOn({ linkStatuses: ["ended", "draft", "live"], outboxPending: false })).toBe("listed");
  });

  it("a draft is queued, with or without a pending row", () => {
    expect(ebayListedOn({ linkStatuses: ["draft"], outboxPending: false })).toBe("queued");
    expect(ebayListedOn({ linkStatuses: ["ended", "draft"], outboxPending: true })).toBe("queued");
  });

  it("a pending row with no live or draft link is queued", () => {
    expect(ebayListedOn({ linkStatuses: [], outboxPending: true })).toBe("queued");
    expect(ebayListedOn({ linkStatuses: ["ended"], outboxPending: true })).toBe("queued");
  });

  it("an ended link or none, and nothing pending, is off", () => {
    expect(ebayListedOn({ linkStatuses: [], outboxPending: false })).toBe("off");
    expect(ebayListedOn({ linkStatuses: ["ended"], outboxPending: false })).toBe("off");
  });
});

describe("myslabsListedOn (NEO-793)", () => {
  it("a live slab is listed, pending row or not", () => {
    expect(myslabsListedOn({ linkStatuses: ["live"], outboxPending: false })).toBe("listed");
    expect(myslabsListedOn({ linkStatuses: ["live"], outboxPending: true })).toBe("listed");
  });

  it("a pending (sale awaiting payment) slab is still listed", () => {
    expect(myslabsListedOn({ linkStatuses: ["pending"], outboxPending: false })).toBe("listed");
    expect(myslabsListedOn({ linkStatuses: ["sold", "pending"], outboxPending: true })).toBe("listed");
  });

  it("a pending row with nothing live is queued, ended and sold links included", () => {
    expect(myslabsListedOn({ linkStatuses: [], outboxPending: true })).toBe("queued");
    expect(myslabsListedOn({ linkStatuses: ["ended"], outboxPending: true })).toBe("queued");
    expect(myslabsListedOn({ linkStatuses: ["sold"], outboxPending: true })).toBe("queued");
  });

  it("a posting link with no row (the mayBeListed hold), ended and sold are off", () => {
    expect(myslabsListedOn({ linkStatuses: ["posting"], outboxPending: false })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: ["ended"], outboxPending: false })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: ["sold", "ended"], outboxPending: false })).toBe("off");
    expect(myslabsListedOn({ linkStatuses: [], outboxPending: false })).toBe("off");
  });
});

describe("bscListedOn (NEO-793)", () => {
  const sync: BscSyncFacts = { lastSuccessAt: 1000, status: "idle", problems: [], problemsTotal: 0 };
  const base = { cardId: "card1", hasBscLink: true, forSaleCount: 2, outboxPending: false, sync };

  it("every condition holding and no pending row is listed", () => {
    expect(bscListedOn(base)).toBe("listed");
  });

  it("every condition holding and a pending row is queued", () => {
    expect(bscListedOn({ ...base, outboxPending: true })).toBe("queued");
  });

  it("no BSC link is off, pending row or not", () => {
    expect(bscListedOn({ ...base, hasBscLink: false })).toBe("off");
    expect(bscListedOn({ ...base, hasBscLink: false, outboxPending: true })).toBe("off");
  });

  it("no for-sale count in a listed box is off", () => {
    expect(bscListedOn({ ...base, forSaleCount: 0 })).toBe("off");
    expect(bscListedOn({ ...base, forSaleCount: 0, outboxPending: true })).toBe("off");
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

  it("a card named in the record's problems is off, pending row or not", () => {
    const named: BscSyncFacts = { ...sync, problems: [{ cardId: "other" }, { cardId: "card1" }], problemsTotal: 2 };
    expect(bscListedOn({ ...base, sync: named })).toBe("off");
    expect(bscListedOn({ ...base, sync: named, outboxPending: true })).toBe("off");
  });

  it("another card's problem does not hold this card back", () => {
    const other: BscSyncFacts = { ...sync, problems: [{ cardId: "other" }, {}], problemsTotal: 2 };
    expect(bscListedOn({ ...base, sync: other })).toBe("listed");
  });

  it("a stored list shorter than the true count, with the card not named, cannot be confirmed: off", () => {
    const cut: BscSyncFacts = { ...sync, problems: [{ cardId: "other" }], problemsTotal: 250 };
    expect(bscListedOn({ ...base, sync: cut })).toBe("off");
    expect(bscListedOn({ ...base, sync: cut, outboxPending: true })).toBe("off");
  });

  it("a record with no problemsTotal reads its stored list as the whole of it", () => {
    expect(bscListedOn({ ...base, sync: { lastSuccessAt: 1, status: "idle", problems: [], problemsTotal: undefined } })).toBe("listed");
  });
});
