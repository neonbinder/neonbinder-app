/**
 * NEO-815 — a big box sorted by set, the pure half: the box's stored section
 * counts put in the Pick List's walking order and dealt into Rows 1 to 5.
 *
 * A small box deals every card tile (`setFlow`, `flowRows`). A big box has no
 * cards to deal, only counts, so each set/variant section is one pile tile
 * behind its divider(s). The dealing is `flowRows` itself, called on tiles whose
 * pile counts for its copies, so a big box's rows balance exactly as a small
 * box's do (a section is never split; a divider is one unit, a copy its
 * quantity). Nothing is re-derived here.
 */

import { VARIANT_ROLE_LABEL } from "../pick/model";
import { compareKeys, compareSetWalk, compareVariantWalk } from "../walkOrder";
import type { Copy } from "../data/types";
import type { BoxSection, PileKey, SectionLabel } from "./bigBoxTypes";
import { flowRows, type FlowTile } from "./setFlow";

/** A divider card of a sorted box, as `setFlow` makes them. */
export type SectionDivider = Extract<FlowTile, { kind: "divider" }>;

/** What a private-card section's divider says: the tag a card NB doesn't list already wears. */
export const PRIVATE_SECTION_TEXT = "Unlisted cards";

/** One set/variant section of the box, summed across rows, with the dividers that stand in front of it. */
export interface SectionEntry {
  /** A stable key: set and variant ids. */
  key: string;
  pile: Extract<PileKey, { kind: "section" }>;
  lines: number;
  /** Physical cards (quantities summed): what the pile's count says. */
  copies: number;
  /** The set's divider when the set changes, then the variant's when it is not Base. */
  dividers: SectionDivider[];
  /** What the section is called: its last divider's text. */
  text: string;
}

const NO_GONE: ReadonlySet<string> = new Set();

export const sectionKey = (setId: string | null, variantId: string | null) => `${setId ?? ""}|${variantId ?? ""}`;

/**
 * The sections in walking order with their dividers. Sections are summed per
 * set/variant across rows. Every variant's label must have arrived to put them in
 * order, so `ready` is false until then (and `entries` is empty). The lines of a
 * private card (no set or variant id) form one section after every NB set. So
 * does a variant in `gone`: one whose label read has finished without it (the
 * variant no longer exists), which would otherwise hold the box on empty wells
 * for good. It is drawn like the private cards, after every set.
 */
export function orderSections(
  sections: readonly BoxSection[],
  labels: ReadonlyMap<string, SectionLabel>,
  gone: ReadonlySet<string> = NO_GONE,
): { ready: boolean; entries: SectionEntry[] } {
  const summed = new Map<string, { setId: string | null; variantId: string | null; lines: number; copies: number }>();
  for (const s of sections) {
    if (s.lines <= 0 && s.copies <= 0) continue;
    const key = sectionKey(s.setId, s.variantId);
    const got = summed.get(key);
    if (got) {
      got.lines += s.lines;
      got.copies += s.copies;
    } else summed.set(key, { setId: s.setId, variantId: s.variantId, lines: s.lines, copies: s.copies });
  }
  const known: { setId: string; variantId: string; lines: number; copies: number; label: SectionLabel }[] = [];
  const priv: { setId: string | null; variantId: string | null; lines: number; copies: number }[] = [];
  for (const s of summed.values()) {
    if (s.variantId === null) {
      priv.push(s);
      continue;
    }
    const label = labels.get(s.variantId);
    if (!label) {
      if (!gone.has(s.variantId)) return { ready: false, entries: [] };
      priv.push(s);
      continue;
    }
    known.push({ ...s, setId: s.setId ?? "", variantId: s.variantId, label });
  }
  known.sort(
    (a, b) => compareSetWalk(a.label.walk, b.label.walk) || compareVariantWalk(a.label.walk, b.label.walk) || compareKeys(a.variantId, b.variantId),
  );
  const entries: SectionEntry[] = [];
  let setId: string | null = null;
  for (const s of known) {
    const dividers: SectionDivider[] = [];
    if (s.setId !== setId) {
      setId = s.setId;
      dividers.push({
        kind: "divider",
        key: `set:${s.setId}`,
        role: "base",
        text: s.label.setText,
        label: `Set divider: ${s.label.setText}`,
      });
    }
    if (s.label.role !== "base") {
      const text = s.label.variantText ?? VARIANT_ROLE_LABEL[s.label.role];
      dividers.push({
        kind: "divider",
        key: `variant:${s.variantId}`,
        role: s.label.role,
        text,
        label: `${VARIANT_ROLE_LABEL[s.label.role]} divider: ${text}`,
      });
    }
    entries.push({
      key: sectionKey(s.setId, s.variantId),
      pile: { kind: "section", setId: s.setId, variantId: s.variantId },
      lines: s.lines,
      copies: s.copies,
      dividers,
      text: dividers[dividers.length - 1]?.text ?? s.label.setText,
    });
  }
  for (const s of priv) {
    entries.push({
      key: sectionKey(s.setId, s.variantId),
      pile: { kind: "section", setId: s.setId, variantId: s.variantId },
      lines: s.lines,
      copies: s.copies,
      dividers: [
        {
          kind: "divider",
          key: `set:${sectionKey(s.setId, s.variantId)}`,
          role: "base",
          text: PRIVATE_SECTION_TEXT,
          label: `Set divider: ${PRIVATE_SECTION_TEXT}`,
        },
      ],
      text: PRIVATE_SECTION_TEXT,
    });
  }
  return { ready: true, entries };
}

/**
 * Deals the sections into `rows` rows with `flowRows`: each section stands in as its dividers and one copy tile
 * whose quantity is the section's copies, so the units (a divider is one, a copy its quantity) and the section
 * boundaries are the small box's. Always `rows` arrays, empty ones included.
 */
export function flowSections<S extends { dividers: readonly SectionDivider[]; copies: number }>(sections: readonly S[], rows = 5): S[][] {
  const tiles: FlowTile[] = [];
  sections.forEach((s, i) => {
    tiles.push(...s.dividers);
    // Only `id` and `quantity` are read by the dealing; the tile stands for the whole section.
    tiles.push({ kind: "copy", copy: { id: String(i), quantity: s.copies } as Copy });
  });
  return flowRows(tiles, rows).map((row) =>
    row.flatMap((t) => (t.kind === "copy" ? [sections[Number(t.copy.id)]] : [])),
  );
}
