/**
 * NEO-255 — the one mapping from a streamed candidate to a `PairingCard`.
 *
 * It was a closure inside `CardChecklist`'s `streamedPairing` memo until the
 * auto-keep path (exactly one marketplace attached, no dialog) needed to build
 * the same cards from the same rows. Two copies of this mapping is the shape
 * that drifts — NEO-199 and NEO-251 each added a field to one and had to chase
 * it into the other — so these tests pin the two properties that make one copy
 * safe: every field survives, and the committable form drops exactly the two
 * fields the dialog would have lifted off before Confirm.
 *
 * Pure functions, no Convex, no React.
 */

import { describe, expect, test } from "vitest";
import {
  candidateToPairingCard,
  candidatesToPairingCards,
  type ReadyCandidate,
} from "./pairing-cards";

/** Every optional field populated, so a dropped one is visible. */
const FULL: ReadyCandidate = {
  cardNumber: "11",
  cardName: "Ken Griffey Jr.",
  teams: ["Mariners"],
  players: ["Ken Griffey Jr."],
  attributes: ["Rookie"],
  isRookie: true,
  isRelic: false,
  printRun: 199,
  autographType: "On-card",
  cardVariation: "Photo Variation",
  isVariation: true,
  platformData: {
    bsc: { ref: "bsc-11", setId: "2024-topps" },
    sportlots: { ref: "#11 Ken Griffey Jr.", setId: "884412" },
  },
  nameConflict: { bsc: "Ken Griffey Jr.", sportlots: "Ken Griffey" },
  playersConflict: {
    bsc: ["Ken Griffey Jr."],
    sportlots: ["Ken Griffey"],
    preferred: "sportlots",
  },
  bucket: "matched",
};

describe("candidateToPairingCard", () => {
  test("carries every field the dialog reads, disagreements included", () => {
    expect(candidateToPairingCard(FULL)).toEqual({
      cardNumber: "11",
      cardName: "Ken Griffey Jr.",
      teams: ["Mariners"],
      players: ["Ken Griffey Jr."],
      attributes: ["Rookie"],
      isRookie: true,
      isRelic: false,
      printRun: 199,
      autographType: "On-card",
      cardVariation: "Photo Variation",
      isVariation: true,
      platformData: FULL.platformData,
      nameConflict: FULL.nameConflict,
      playersConflict: FULL.playersConflict,
      // A matched pair is missing nothing.
      unmatched: undefined,
    });
  });

  test("reads the bucket from the OTHER end: bscOnly is missing SportLots", () => {
    // The direction is the thing to get right — this value becomes the
    // `unmatched-<side>` attribute on the committed card and the badge on its
    // row, so a flipped bucket labels every kept single with the wrong
    // marketplace.
    expect(candidateToPairingCard({ ...FULL, bucket: "bscOnly" }).unmatched).toBe(
      "sl",
    );
    expect(candidateToPairingCard({ ...FULL, bucket: "slOnly" }).unmatched).toBe(
      "bsc",
    );
    expect(candidateToPairingCard({ ...FULL, bucket: "matched" }).unmatched).toBe(
      undefined,
    );
  });

  test("a sparse candidate stays sparse — nothing is invented", () => {
    const card = candidateToPairingCard({
      cardNumber: "1",
      cardName: "Rookie Card",
      platformData: { sportlots: { ref: "#1 Rookie Card" } },
      bucket: "slOnly",
    });
    expect(card.teams).toBeUndefined();
    expect(card.players).toBeUndefined();
    expect(card.isVariation).toBeUndefined();
    expect(card.printRun).toBeUndefined();
    expect(card.unmatched).toBe("bsc");
  });
});

describe("candidatesToPairingCards", () => {
  test("produces COMMITTABLE cards — no conflicts ride along", () => {
    // `commitCardChecklist` throws on a card still carrying `playersConflict`,
    // because a card being written has one answer rather than an open
    // question. The dialog lifts them onto the pair; this path has no pair to
    // lift them onto, so it drops them.
    const [card] = candidatesToPairingCards([{ ...FULL, bucket: "bscOnly" }]);
    expect(card.nameConflict).toBeUndefined();
    expect(card.playersConflict).toBeUndefined();
    expect("nameConflict" in card).toBe(false);
    expect("playersConflict" in card).toBe(false);
  });

  test("carries a checklist disagreement through: it is not a cross-marketplace conflict (NEO-478)", () => {
    const checklistConflict = {
      players: { marketplace: ["Rhett Lowder"], checklist: ["Rhett Loder"] },
      teams: { marketplace: ["Reds"], checklist: ["Cincinnati Reds"] },
    };
    const [card] = candidatesToPairingCards([
      { ...FULL, bucket: "bscOnly", checklistConflict, teamLookup: "checklist" },
    ]);
    expect(card.checklistConflict).toEqual(checklistConflict);
    expect(card.teamLookup).toBe("checklist");
    // Marketplace conflicts are still dropped beside it.
    expect(card.playersConflict).toBeUndefined();
  });

  test("a candidate with no checklist disagreement gets no key at all", () => {
    const [card] = candidatesToPairingCards([{ ...FULL, bucket: "bscOnly" }]);
    expect("checklistConflict" in card).toBe(false);
  });

  test("everything else is identical to the dialog's own mapping", () => {
    const candidate: ReadyCandidate = { ...FULL, bucket: "slOnly" };
    const viaDialog = candidateToPairingCard(candidate);
    delete viaDialog.nameConflict;
    delete viaDialog.playersConflict;
    expect(candidatesToPairingCards([candidate])).toEqual([viaDialog]);
  });

  test("keeps every row, in order", () => {
    const cards = candidatesToPairingCards([
      { ...FULL, cardNumber: "1", bucket: "bscOnly" },
      { ...FULL, cardNumber: "2", bucket: "bscOnly" },
      { ...FULL, cardNumber: "3", bucket: "bscOnly" },
    ]);
    expect(cards.map((c) => c.cardNumber)).toEqual(["1", "2", "3"]);
    expect(cards.every((c) => c.unmatched === "sl")).toBe(true);
  });

  test("an empty batch maps to an empty array", () => {
    expect(candidatesToPairingCards([])).toEqual([]);
  });
});

describe("NEO-335 — the fetch-time team lookup outcome rides to the commit", () => {
  test("an answered or failed lookup is carried onto the card", () => {
    expect(candidateToPairingCard({ ...FULL, teamLookup: "answered" }).teamLookup).toBe(
      "answered",
    );
    expect(candidateToPairingCard({ ...FULL, teamLookup: "failed" }).teamLookup).toBe(
      "failed",
    );
  });

  test("no lookup leaves no key at all, so the card is byte-identical to before", () => {
    const card = candidateToPairingCard(FULL);
    expect("teamLookup" in card).toBe(false);
  });

  test("the committable form keeps it — only the two disagreements are dropped", () => {
    const [card] = candidatesToPairingCards([
      { ...FULL, bucket: "bscOnly", teamLookup: "answered" },
    ]);
    expect(card.teamLookup).toBe("answered");
  });
});

describe("NEO-335 — BSC's raw team value rides to the commit", () => {
  const RAW = "Cleveland Guardians, Washington Nationals";

  test("carried onto the card when the server kept one", () => {
    expect(candidateToPairingCard({ ...FULL, rawTeamName: RAW }).rawTeamName).toBe(RAW);
  });

  test("absent leaves no key at all, so the card is byte-identical to before", () => {
    expect("rawTeamName" in candidateToPairingCard(FULL)).toBe(false);
  });

  test("the committable form (the no-dialog auto-keep path) keeps it", () => {
    const [card] = candidatesToPairingCards([
      { ...FULL, bucket: "bscOnly", teamLookup: "answered", rawTeamName: RAW },
    ]);
    expect(card.rawTeamName).toBe(RAW);
  });
});

describe("NEO-693 — BSC's error note rides to the commit", () => {
  const NOTE = "Wrong birth year";

  test("carried onto the card when the candidate has one", () => {
    expect(candidateToPairingCard({ ...FULL, cardError: NOTE }).cardError).toBe(NOTE);
  });

  test("absent leaves no key at all, so the card is byte-identical to before", () => {
    expect("cardError" in candidateToPairingCard(FULL)).toBe(false);
  });

  test("the committable form (the no-dialog auto-keep path) keeps it, and isVariation with it", () => {
    const [card] = candidatesToPairingCards([
      { ...FULL, bucket: "bscOnly", cardError: NOTE },
    ]);
    expect(card.cardError).toBe(NOTE);
    expect(card.isVariation).toBe(true);
  });
});

describe("NEO-591 — the numbers each source printed ride to the dialog and on to the commit (NEO-645)", () => {
  const PRINTED = { bsc: "OV-ANFI", checklist: "NNO" };

  test("carried onto the card when the server sent them", () => {
    expect(candidateToPairingCard({ ...FULL, sourceNumbers: PRINTED }).sourceNumbers).toEqual(
      PRINTED,
    );
  });

  test("absent leaves no key at all, so the card is byte-identical to before", () => {
    expect("sourceNumbers" in candidateToPairingCard(FULL)).toBe(false);
  });

  test("the committable form (the no-dialog auto-keep path) keeps them: the new row stores them", () => {
    const [card] = candidatesToPairingCards([
      { ...FULL, bucket: "bscOnly", sourceNumbers: PRINTED },
    ]);
    expect(card.sourceNumbers).toEqual(PRINTED);
  });
});

describe("NEO-591 — the minted number and variation group ride to the commit", () => {
  test("carried onto the card, and kept by the committable form (the commit uses both)", () => {
    const candidate = {
      ...FULL,
      bucket: "slOnly" as const,
      numberMinted: true as const,
      variationGroup: "grp-38",
    };
    expect(candidateToPairingCard(candidate)).toMatchObject({
      numberMinted: true,
      variationGroup: "grp-38",
    });
    const [card] = candidatesToPairingCards([candidate]);
    expect(card.numberMinted).toBe(true);
    expect(card.variationGroup).toBe("grp-38");
  });

  test("absent leaves no key at all", () => {
    const card = candidateToPairingCard(FULL);
    expect("numberMinted" in card).toBe(false);
    expect("variationGroup" in card).toBe(false);
  });
});
