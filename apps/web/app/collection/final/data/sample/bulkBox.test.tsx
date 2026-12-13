import "@/app/collection/final/data/sample";
import { describe, expect, it } from "vitest";
import { cards } from "@/app/collection/prototypes/_shared/data";
import { BOX_ROWS } from "../types";
import { initialCollectionState } from "../../store";
import { BULK_BOX_ID, bulkBoxRow, bulkCopyId } from "./bulkBox";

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

  it("stands several sets as Base plus an insert and a parallel, for Sort by set", () => {
    const base = setsOf((c) => c.variantPath.type === "Base");
    const insert = setsOf((c) => c.variantPath.type === "Inserts");
    const parallel = setsOf((c) => c.variantPath.type === "Parallels");
    const full = [...base].filter((s) => insert.has(s) && parallel.has(s));
    expect(full.length).toBeGreaterThanOrEqual(3);
  });

  it("holds no card the Show box holds, and its ids name their row", () => {
    const show = new Set(state.copies.filter((c) => c.homeId === "box-show").map((c) => c.cardId));
    expect(lines.some((l) => show.has(l.cardId))).toBe(false);
    expect(bulkBoxRow(bulkCopyId(3, 7))).toBe(3);
    expect(bulkBoxRow("copy-box-01")).toBeUndefined();
  });

  it("is the same box every time", () => {
    expect(initialCollectionState().copies.filter((c) => c.homeId === BULK_BOX_ID)).toEqual(lines);
  });
});
