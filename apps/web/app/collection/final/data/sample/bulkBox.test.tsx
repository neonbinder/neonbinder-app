import "@/app/collection/final/data/sample";
import { describe, expect, it } from "vitest";
import { cards } from "@/app/collection/prototypes/_shared/data";
import { BOX_ROWS } from "../types";
import { initialCollectionState } from "../../store";
import { demoCard } from "../demoStore";
import { flowRows, setFlow } from "../../binders/setFlow";
import { BULK_BOX_ID, bulkBoxRow, bulkCopyId, WANT_LIST_CARDS } from "./bulkBox";

describe("NEO-805: the demo's Bulk box", () => {
  const state = initialCollectionState();
  const lines = state.copies.filter((c) => c.homeId === BULK_BOX_ID);
  const setsOf = (variant: (c: (typeof cards)[number]) => boolean) =>
    new Set(lines.map((l) => cards.find((c) => c.id === l.cardId)!).filter(variant).map((c) => c.setId));

  it("is a box beside the Show box, holding a few hundred copies priced to move", () => {
    expect(state.containers.find((c) => c.id === BULK_BOX_ID)).toMatchObject({ kind: "box", name: "Bulk box" });
    const copies = lines.reduce((n, l) => n + l.quantity, 0);
    expect(copies).toBeGreaterThanOrEqual(300);
    expect(copies).toBeLessThanOrEqual(500);
    for (const l of lines) expect(Math.round((l.minPrice ?? 0) * 100)).toBeGreaterThan(0);
    expect(new Set(lines.map((l) => l.quantity)).size).toBeGreaterThan(3);
  });

  it("fills every row past what fits a line at desktop width (about 15 tiles), one of them with over a hundred cards", () => {
    const rowLines = (r: number) => lines.filter((l) => l.slot === r);
    for (let r = 0; r < BOX_ROWS; r++) expect(rowLines(r).length).toBeGreaterThan(30);
    const cardsIn = (r: number) => rowLines(r).reduce((n, l) => n + l.quantity, 0);
    expect(Math.max(...Array.from({ length: BOX_ROWS }, (_, r) => cardsIn(r)))).toBeGreaterThan(100);
    expect(lines.every((l) => l.slot !== undefined && l.slot < BOX_ROWS)).toBe(true);
  });

  it("stands Base, an insert and a parallel for Sort by set, two sets with all three", () => {
    const base = setsOf((c) => c.variantPath.type === "Base");
    const insert = setsOf((c) => c.variantPath.type === "Inserts");
    const parallel = setsOf((c) => c.variantPath.type === "Parallels");
    expect(base.size).toBeGreaterThanOrEqual(5);
    expect(insert.size).toBeGreaterThanOrEqual(2);
    expect(parallel.size).toBeGreaterThanOrEqual(3);
    const full = [...base].filter((s) => insert.has(s) && parallel.has(s));
    expect(full.length).toBeGreaterThanOrEqual(2);
  });

  it("fills every row under Sort by set past what fits a line at desktop width, too", () => {
    const owned = new Map(lines.map((l) => [l.cardId, demoCard(l.cardId)!]));
    const flow = flowRows(setFlow(lines, owned));
    expect(flow).toHaveLength(BOX_ROWS);
    for (const row of flow) expect(row.length).toBeGreaterThan(15);
  });

  it("holds no card the Show box holds, and its ids name their row", () => {
    const show = new Set(state.copies.filter((c) => c.homeId === "box-show").map((c) => c.cardId));
    expect(lines.some((l) => show.has(l.cardId))).toBe(false);
    expect(bulkBoxRow(bulkCopyId(3, 7))).toBe(3);
    expect(bulkBoxRow("copy-box-01")).toBeUndefined();
  });

  it("holds no Want List card, and no autograph or relic (a box of commons and dupes)", () => {
    const wanted = new Set(state.wants.map((w) => w.cardId));
    expect(wanted.size).toBeGreaterThan(3);
    expect(lines.some((l) => wanted.has(l.cardId))).toBe(false);
    // The leave-out list is the store's Want List: the two must not part ways.
    const listed = new Set(
      WANT_LIST_CARDS.flatMap(([setId, variant, cardNumber]) =>
        cards
          .filter((c) => c.setId === setId && c.variantPath.name === variant && c.cardNumber === cardNumber && c.variation === null)
          .map((c) => c.id),
      ),
    );
    expect(listed).toEqual(wanted);
    const names = new Set(lines.map((l) => cards.find((c) => c.id === l.cardId)!.variantPath.name ?? ""));
    for (const name of names) expect(name).not.toMatch(/autograph|jersey|relic|patch/i);
  });

  it("is the same box every time", () => {
    expect(initialCollectionState().copies.filter((c) => c.homeId === BULK_BOX_ID)).toEqual(lines);
  });
});

describe("the public demo's Up for Trade pile", () => {
  const state = initialCollectionState();
  const flagged = state.copies.filter((c) => c.upForTrade);
  const homeKinds = flagged.map((c) => state.containers.find((h) => h.id === c.homeId)?.kind);

  it("holds a handful of copies, some in binders and some in boxes, so its \"In <binder>\" and box tags show", () => {
    expect(flagged.length).toBeGreaterThanOrEqual(5);
    expect(flagged.length).toBeLessThanOrEqual(6);
    expect(homeKinds.filter((k) => k === "binder").length).toBeGreaterThanOrEqual(3);
    expect(homeKinds.filter((k) => k === "box").length).toBeGreaterThanOrEqual(2);
  });

  it("only flags copies; a boxed one keeps its row and its price", () => {
    const boxed = flagged.filter((c) => state.containers.find((h) => h.id === c.homeId)?.kind === "box");
    for (const c of boxed) {
      expect(c.slot).toBeDefined();
      expect(c.minPrice ?? 0).toBeGreaterThan(0);
    }
    expect(boxed.some((c) => c.homeId === BULK_BOX_ID)).toBe(true);
  });
});
