import { describe, expect, it } from "vitest";
import { demoCard } from "../data/demoStore";
import { setLabel } from "../data/labels";
import type { Card, Copy } from "../data/types";
import { cardWalkKeys, variantName, variantRole } from "../walkOrder";
import type { BoxSection, SectionLabel } from "./bigBoxTypes";
import { flowSections, orderSections, PRIVATE_SECTION_TEXT } from "./sectionFlow";
import { flowRows, setFlow, type FlowTile } from "./setFlow";

const pick = (id: string) => demoCard(id)!;
const base = pick("1996-playoff-contenders:base:1");
const foil = pick("1996-playoff-contenders:blue-foil:1");
const hockey = pick("1996-97-upper-deck-hockey:base:1");

const labelOf = (card: Card): SectionLabel => ({
  variantId: card.variant.id,
  setText: setLabel(card.set),
  variantText: variantName(card),
  role: variantRole(card),
  walk: cardWalkKeys(card),
});
const labels = (...cards: Card[]) => new Map(cards.map((c) => [c.variant.id, labelOf(c)]));
const section = (card: Card, slot: number | null, lines: number, copies = lines): BoxSection => ({
  slot,
  setId: card.set.id,
  variantId: card.variant.id,
  lines,
  copies,
});

describe("orderSections", () => {
  it("sums a variant across rows and puts the sets and variants in walking order, base before parallel", () => {
    const out = orderSections(
      [section(foil, 1, 3), section(hockey, 0, 2), section(base, 4, 5), section(base, 0, 1)],
      labels(base, foil, hockey),
    );
    expect(out.ready).toBe(true);
    const walked = [base, foil, hockey].map((c) => c.variant.id);
    // Both sets walk in the Pick List's order, whichever came first in the stored rows.
    expect(out.entries.map((e) => e.pile.variantId).sort()).toEqual([...walked].sort());
    const baseEntry = out.entries.find((e) => e.pile.variantId === base.variant.id)!;
    expect(baseEntry.lines).toBe(6);
    expect(baseEntry.copies).toBe(6);
    const at = (c: Card) => out.entries.findIndex((e) => e.pile.variantId === c.variant.id);
    expect(at(base)).toBeLessThan(at(foil));
  });

  it("gives a set divider on a set change and a variant divider only for a variant that is not Base", () => {
    const out = orderSections([section(base, 0, 2), section(foil, 0, 2), section(hockey, 1, 2)], labels(base, foil, hockey));
    const byVariant = (c: Card) => out.entries.find((e) => e.pile.variantId === c.variant.id)!;
    expect(byVariant(base).dividers.map((d) => d.label)).toEqual([`Set divider: ${setLabel(base.set)}`]);
    // The foil stands in the base's set: no second set divider, just its own.
    const foilDividers = byVariant(foil).dividers;
    expect(foilDividers).toHaveLength(1);
    expect(foilDividers[0].key).toBe(`variant:${foil.variant.id}`);
    expect(byVariant(base).text).toBe(setLabel(base.set));
    expect(byVariant(foil).text).toBe(foilDividers[0].text);
    expect(byVariant(hockey).dividers.map((d) => d.key)).toEqual([`set:${hockey.set.id}`]);
  });

  it("matches the dividers setFlow draws for the same cards", () => {
    const cards = [base, foil, hockey];
    const copies = cards.map(
      (c, i): Copy => ({ id: `c${i}`, cardId: c.id, quantity: 1, slot: 0 }) as unknown as Copy,
    );
    const small = setFlow(copies, new Map(cards.map((c) => [c.id, c]))).filter((t) => t.kind === "divider");
    const big = orderSections(
      cards.map((c) => section(c, 0, 1)),
      labels(...cards),
    ).entries.flatMap((e) => e.dividers);
    expect(big.map((d) => [d.key, d.role, d.text, d.label])).toEqual(
      small.map((d) => [d.key, d.role, d.text, d.label]),
    );
  });

  it("puts private cards in one section after every NB set", () => {
    const priv = (slot: number, lines: number): BoxSection => ({ slot, setId: null, variantId: null, lines, copies: lines });
    const out = orderSections([priv(0, 2), section(hockey, 0, 1), priv(3, 4)], labels(hockey));
    expect(out.entries).toHaveLength(2);
    const last = out.entries[1];
    expect(last.pile).toEqual({ kind: "section", setId: null, variantId: null });
    expect(last.lines).toBe(6);
    expect(last.text).toBe(PRIVATE_SECTION_TEXT);
  });

  it("draws a variant whose label is gone like the private cards, after every set, and is ready", () => {
    const sections = [section(foil, 0, 2), section(base, 0, 3), section(hockey, 1, 4)];
    const out = orderSections(sections, labels(base, hockey), new Set([foil.variant.id]));
    expect(out.ready).toBe(true);
    expect(out.entries.map((e) => e.pile.variantId)).toEqual([base.variant.id, hockey.variant.id, foil.variant.id]);
    const last = out.entries[2];
    expect(last.pile).toEqual({ kind: "section", setId: foil.set.id, variantId: foil.variant.id });
    expect(last.lines).toBe(2);
    expect(last.text).toBe(PRIVATE_SECTION_TEXT);
    expect(last.dividers.map((d) => d.text)).toEqual([PRIVATE_SECTION_TEXT]);
    // Still waiting for a variant that is neither labelled nor gone.
    expect(orderSections(sections, labels(base, hockey), new Set())).toEqual({ ready: false, entries: [] });
  });

  it("is not ready while a variant's label has not arrived, and drops a section with nothing in it", () => {
    expect(orderSections([section(base, 0, 2), section(foil, 0, 2)], labels(base))).toEqual({ ready: false, entries: [] });
    expect(orderSections([section(base, 0, 0, 0)], labels(base))).toEqual({ ready: true, entries: [] });
  });
});

describe("flowSections", () => {
  /** What flowRows deals when a section's copies are expanded to one tile each. */
  const expanded = (sections: { dividers: FlowTile[]; copies: number }[]): number[][] => {
    const tiles: FlowTile[] = [];
    sections.forEach((s, i) => {
      tiles.push(...s.dividers);
      for (let n = 0; n < s.copies; n++) tiles.push({ kind: "copy", copy: { id: `${i}:${n}`, quantity: 1 } as Copy });
    });
    return flowRows(tiles).map((row) => [...new Set(row.flatMap((t) => (t.kind === "copy" ? [Number(t.copy.id.split(":")[0])] : [])))]);
  };
  const dividerOf = (n: number): FlowTile => ({ kind: "divider", key: `d${n}`, role: "base", text: `D${n}`, label: `Set divider: D${n}` });
  const mk = (copies: number[], dividersEach = 1) =>
    copies.map((c, i) => ({ id: i, copies: c, dividers: Array.from({ length: dividersEach }, () => dividerOf(i)) as never }));

  it("deals the same rows flowRows deals over the sections' expanded tiles", () => {
    const shapes = [[5, 1, 1], [3, 3, 3, 3, 3, 3], [10, 2, 2, 2, 9, 1, 1, 1], [1], [40, 1, 1, 1, 1, 1, 30], [2, 2, 2, 2]];
    for (const copies of shapes) {
      const sections = mk(copies);
      const dealt = flowSections(sections).map((row) => row.map((s) => s.id));
      expect(dealt).toEqual(expanded(sections));
    }
  });

  it("keeps a section whole in one row and returns five rows, empty ones included", () => {
    const sections = mk([6, 1, 1]);
    const rows = flowSections(sections);
    expect(rows).toHaveLength(5);
    expect(rows[0].map((s) => s.id)).toEqual([0]);
    expect(rows.flat()).toHaveLength(3);
    expect(flowSections([])).toEqual([[], [], [], [], []]);
  });

  it("counts a section's two dividers as two units, as flowRows does", () => {
    for (const copies of [[2, 2, 2, 2, 2, 2], [4, 1, 3, 1, 1, 6]]) {
      const sections = mk(copies, 2);
      expect(flowSections(sections).map((row) => row.map((s) => s.id))).toEqual(expanded(sections));
    }
  });
});
