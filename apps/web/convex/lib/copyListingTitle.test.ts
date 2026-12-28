/** NEO-979 — one distinct copy's own title, and no two of a card alike. */
import { describe, expect, test } from "vitest";
import {
  MAX_LISTING_LABEL_CHARS,
  copyListingTitle,
  copyListingTitles,
} from "./copyListingTitle";

const title = (copy: { serialNumber?: string; listingLabel?: string }, over: Record<string, unknown> = {}) =>
  copyListingTitle({
    title: "2021 Topps #1 Gold /50 Baseball",
    printRun: 50,
    sport: "Baseball",
    copy,
    hasOtherListing: true,
    max: 80,
    ...over,
  });

describe("copyListingTitle", () => {
  test("a serial number takes the place of the print run", () => {
    expect(title({ serialNumber: "12/50" })).toBe("2021 Topps #1 Gold 12/50 Baseball");
  });
  test("a bare serial is read against the card's print run", () => {
    expect(title({ serialNumber: "12" })).toBe("2021 Topps #1 Gold 12/50 Baseball");
  });
  test("a label goes at the end", () => {
    expect(title({ listingLabel: "silver dress" })).toBe("2021 Topps #1 Gold /50 Baseball silver dress");
  });
  test("a 1/1 reads 1/1 once", () => {
    expect(
      copyListingTitle({ title: "Show #5 /1", printRun: 1, copy: { serialNumber: "1/1" }, hasOtherListing: true, max: 80 }),
    ).toBe("Show #5 1/1");
  });
  test("a copy with neither keeps the card's title exactly, NNO included", () => {
    expect(title({ serialNumber: "  ", listingLabel: "" })).toBe("2021 Topps #1 Gold /50 Baseball");
    const numberless = "2021 Topps #NNO Gold /50 Baseball";
    expect(title({}, { title: numberless })).toBe(numberless);
  });
  test("a title with no print-run word gets the serial appended", () => {
    expect(
      copyListingTitle({ title: "Show #5", copy: { serialNumber: "7/25" }, hasOtherListing: true, max: 80 }),
    ).toBe("Show #5 7/25");
  });
  test.each(["A7", "ask Bob", "51/50", "0", "12/99"])("a serial that can't be read (%s) is ignored", (serialNumber) => {
    expect(title({ serialNumber })).toBe("2021 Topps #1 Gold /50 Baseball");
  });
  test("characters that don't show are stripped from a serial before it is read", () => {
    expect(title({ serialNumber: "1\u200b2/\u202e50" })).toBe("2021 Topps #1 Gold 12/50 Baseball");
  });
  test("a lone numbered copy keeps the card's title, however long it is", () => {
    const long = "2021 Topps NNO /50 Baseball";
    expect(title({ serialNumber: "12/50" }, { title: long, max: 20, hasOtherListing: false })).toBe(long);
  });
  test("a lone copy's label still goes at the end, without its serial", () => {
    expect(title({ serialNumber: "12/50", listingLabel: "silver" }, { hasOtherListing: false })).toBe(
      "2021 Topps #1 Gold /50 Baseball silver",
    );
  });
  test.each(["NNO", "#NNO"])("a copy's own title never says %s, even under the limit", (nno) => {
    const stored = `2021 Topps ${nno} /50 Baseball`;
    expect(title({ listingLabel: "abc" }, { title: stored })).toBe("2021 Topps /50 Baseball abc");
    expect(title({ serialNumber: "12/50" }, { title: stored })).toBe("2021 Topps 12/50 Baseball");
  });
  test("only a whole word that says NNO goes, in any case", () => {
    expect(title({ listingLabel: "abc" }, { title: "2021 nno NNOX #1 /50" })).toBe("2021 NNOX #1 /50 abc");
    expect(title({ listingLabel: "abc" }, { title: "2021 #Nno. Canno #1 /50" })).toBe("2021 Canno #1 /50 abc");
  });
  test("the label is never altered, even if it says NNO", () => {
    expect(title({ listingLabel: "NNO #NNO" }, { title: "2021 Topps #NNO /50" })).toBe("2021 Topps /50 NNO #NNO");
  });
  test("an NNO card's copy fits eBay's 80 exactly once NNO and the sport go", () => {
    const got = copyListingTitle({
      title: "2026 HA America's 250 Slideshow of America Sylvester Stallone #NNO RELIC /1",
      printRun: 1,
      copy: { serialNumber: "1/1", listingLabel: "w/ Frank" },
      hasOtherListing: true,
      max: 80,
    });
    expect(got).toBe("2026 HA America's 250 Slideshow of America Sylvester Stallone RELIC 1/1 w/ Frank");
    expect(got).toHaveLength(80);
  });
  test("under the limit with NNO gone, the sport stays", () => {
    const got = title({ listingLabel: "abc" }, { title: "2021 Topps #NNO /50 Baseball", max: 27 });
    expect(got).toBe("2021 Topps /50 Baseball abc");
  });
  test("over the limit without NNO, the sport at the end goes", () => {
    const got = title({ listingLabel: "abc" }, { title: "2021 Topps #NNO /50 Baseball", max: 26 });
    expect(got).toBe("2021 Topps /50 abc");
  });
  test("a hyphenated sport is dropped whole", () => {
    const got = title({ listingLabel: "xyz" }, { title: "Show #1 /50 Non Sport", sport: "Non-Sport", max: 18 });
    expect(got).toBe("Show #1 /50 xyz");
  });
  test("still over with a label, the sport stays and NNO does not, for the platform to hold", () => {
    const got = title({ listingLabel: "x".repeat(40) }, { title: "2021 Topps #NNO /50 Baseball", max: 30 });
    expect(got).toBe(`2021 Topps /50 Baseball ${"x".repeat(40)}`);
  });
  test("a serial that alone does not fit is left off: the stored title goes up whole", () => {
    expect(title({ serialNumber: "12/50" }, { title: "2021 Topps #1 /50", max: 17 })).toBe("2021 Topps #1 /50");
    const stored = "2021 Topps #NNO /50 Baseball";
    expect(title({ serialNumber: "12/50" }, { title: stored, max: 15 })).toBe(stored);
  });
  test("the label limit is 40", () => {
    expect(MAX_LISTING_LABEL_CHARS).toBe(40);
  });
});

describe("copyListingTitles", () => {
  const cards = new Map([
    ["c1", { listingTitle: "Show #1 /1", facts: { printRun: 1 } }],
    ["c2", { listingTitle: "Show #1 /1", facts: { printRun: 1 } }],
  ]);
  const run = (
    targets: Array<{ sku: string; cardId: string; copy?: { serialNumber?: string; listingLabel?: string } }>,
    live: string[] = [],
  ) =>
    copyListingTitles({
      targets,
      scope: targets,
      isLive: (t) => live.includes(t.sku),
      cardOf: (id) => cards.get(id),
      max: 80,
    });

  test("the first given keeps a shared title and the later copy waits", () => {
    const out = run([
      { sku: "a", cardId: "c1", copy: {} },
      { sku: "b", cardId: "c1", copy: {} },
    ]);
    expect([...out.shared]).toEqual(["b"]);
  });
  test("a live listing keeps the title over an earlier one that is not up", () => {
    const out = run(
      [
        { sku: "a", cardId: "c1", copy: {} },
        { sku: "b", cardId: "c1", copy: {} },
      ],
      ["b"],
    );
    expect([...out.shared]).toEqual(["a"]);
  });
  test("two live listings with one title both stay; only a copy not yet listed waits", () => {
    const out = run(
      [
        { sku: "a", cardId: "c1", copy: {} },
        { sku: "b", cardId: "c1", copy: {} },
        { sku: "c", cardId: "c1", copy: {} },
      ],
      ["a", "b"],
    );
    expect([...out.shared]).toEqual(["c"]);
  });
  test("a serial is said once the card has another listing, held ones too", () => {
    const target = { sku: "a", cardId: "c1", copy: { serialNumber: "1/1" } };
    const titleOf = (scope: Array<{ cardId: string }>) =>
      copyListingTitles({ targets: [target], scope, isLive: () => false, cardOf: (id) => cards.get(id), max: 80 }).titles.get("a");
    expect(titleOf([target, { cardId: "c2" }])).toBe("Show #1 /1");
    expect(titleOf([target, { cardId: "c1" }])).toBe("Show #1 1/1");
  });
  test("titles that differ only in case are the same title", () => {
    const out = run([
      { sku: "a", cardId: "c1", copy: { listingLabel: "Silver" } },
      { sku: "b", cardId: "c1", copy: { listingLabel: "silver" } },
    ]);
    expect([...out.shared]).toEqual(["b"]);
  });
  test("a label apart makes two titles", () => {
    const out = run([
      { sku: "a", cardId: "c1", copy: { listingLabel: "silver" } },
      { sku: "b", cardId: "c1", copy: { listingLabel: "gold" } },
    ]);
    expect(out.shared.size).toBe(0);
    expect(out.titles.get("a")).toBe("Show #1 /1 silver");
  });
  test("two different cards may carry the same title", () => {
    const out = run([
      { sku: "a", cardId: "c1", copy: {} },
      { sku: "b", cardId: "c2", copy: {} },
    ]);
    expect(out.shared.size).toBe(0);
  });
  test("a shared listing (no copy) is neither titled nor held", () => {
    const out = run([{ sku: "s", cardId: "c1" }]);
    expect(out.titles.size).toBe(0);
    expect(out.shared.size).toBe(0);
  });
});
