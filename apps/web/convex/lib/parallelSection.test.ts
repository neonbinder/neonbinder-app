/**
 * NEO-1107 — the parallel's own checklist section read as a third list beside
 * the marketplaces (`parallelSection.ts`). Pure.
 */

import { describe, expect, test } from "vitest";
import {
  pairSectionWithSource,
  sectionRowsAsCards,
  variationNumbersOf,
  type SectionRow,
} from "./parallelSection";
import type { LinkableNbCard } from "./parallelCardLink";
import { STARTING_NAME_TAGS } from "../../lib/cards/staff-code-tokens";

const nbCard = (
  id: string,
  cardNumber: string,
  who: string,
  extra: Partial<LinkableNbCard> = {},
): LinkableNbCard => ({
  id,
  cardNumber,
  cardName: who,
  namesOnCard: [who],
  isTeamCard: false,
  isVariation: false,
  ...extra,
});

const row = (number: string, who: string, extra: Partial<SectionRow> = {}): SectionRow => ({
  number,
  players: [who],
  teams: [],
  ...extra,
});

describe("sectionRowsAsCards", () => {
  test("a lettered row with no variation note pairs with the variation card, not the plain one", () => {
    const source = [
      nbCard("plain", "38", "Ken Kay"),
      nbCard("variation", "38b", "Ken Kay", {
        isVariation: true,
        cardVariation: "Photo Variation",
      }),
    ];
    const section = sectionRowsAsCards([row("38b", "Ken Kay")], variationNumbersOf(source));

    const pairs = pairSectionWithSource(section, source, {}, STARTING_NAME_TAGS);

    expect([...pairs.rowBySourceId]).toEqual([["variation", section[0]]]);
  });

  test("a row flagged as having no number is read with none", () => {
    const [card] = sectionRowsAsCards([row("NNO", "Ken Kay", { noNumber: true })], new Set());

    expect(card.cardNumber).toBe("");
    expect(card.isVariation).toBeUndefined();
  });
});
