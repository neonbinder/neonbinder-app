/**
 * NEO-743 - a checklist row's card-type chips (`chips` on the row, `claimedChips`
 * on the card), end to end on the client: the question a hand link asks, the
 * answer folded onto the card, the hand-link merge, the row an Unlink lists
 * again, and what an Unlink takes off.
 *
 * Like `isManager`, they are claims about the card: a card made from the row is
 * born with them beside its own `attributes`, and an Unlink removes only what
 * the row added.
 */

import { describe, expect, test } from "vitest";
import {
  applyChecklistAnswers,
  buildChecklistPairRequests,
  pairedRowCard,
  pairedRowOf,
  revertServerChecklistPair,
  type ChecklistLinkRow,
  type ServerPairedRow,
} from "./checklist-match-apply";
import { checklistRowOf, mergePair, type PairingCard } from "./CardPairingModal";
import { candidateToPairingCard, type ReadyCandidate } from "./pairing-cards";

const chipRow: ServerPairedRow = {
  number: "202",
  players: ["Nolan Ryan"],
  teams: ["Houston Astros"],
  chips: ["LL", "CL"],
  cardName: "Nolan Ryan",
};

describe("the row the dialog lists", () => {
  test("a row keeps its chips through pairedRowOf; a plain row has none", () => {
    expect(pairedRowOf(chipRow)).toEqual({
      number: "202",
      players: ["Nolan Ryan"],
      teams: ["Houston Astros"],
      chips: ["LL", "CL"],
    });
    expect(pairedRowOf({ ...chipRow, chips: undefined })).not.toHaveProperty("chips");
    expect(pairedRowOf({ ...chipRow, chips: [] })).not.toHaveProperty("chips");
  });

  test("the row as a card of its own carries them as claimedChips", () => {
    expect(pairedRowCard(chipRow, "x")).toMatchObject({ claimedChips: ["LL", "CL"] });
    expect(pairedRowCard({ ...chipRow, chips: undefined }, "x")).not.toHaveProperty("claimedChips");
  });

  test("a checklist-only card sends its chips as the row's, so an operator link does not lose them", () => {
    const row = checklistRowOf({
      cardNumber: "202",
      cardName: "Nolan Ryan",
      players: ["Nolan Ryan"],
      teams: ["Houston Astros"],
      teamLookup: "checklist",
      claimedChips: ["LL"],
      platformData: {},
    });
    expect(row).toMatchObject({ chips: ["LL"] });
    expect(checklistRowOf({ cardNumber: "1", cardName: "Card #1", platformData: {} })).not.toHaveProperty("chips");
  });

  test("the candidate the server streams becomes a card carrying claimedChips; absent stays absent", () => {
    const ready = {
      cardNumber: "202",
      cardName: "Nolan Ryan",
      claimedChips: ["LL"],
      bucket: "checklistOnly",
      platformData: {},
    } as ReadyCandidate;
    expect(candidateToPairingCard(ready)).toMatchObject({ claimedChips: ["LL"] });
    expect(candidateToPairingCard({ ...ready, claimedChips: undefined })).not.toHaveProperty("claimedChips");
    expect(candidateToPairingCard({ ...ready, claimedChips: [] })).not.toHaveProperty("claimedChips");
  });
});

describe("the question and the answer", () => {
  const rows: ChecklistLinkRow[] = [
    { number: "202", players: ["Nolan Ryan"], teams: [], chips: ["LL"] },
    { number: "203", players: ["Other Player"], teams: [] },
  ];
  type C = { key: string; cardNumber: string; claimedChips?: string[] };
  const keyOf = (c: C) => c.key;

  test("the request carries the row's chips, and a row without them carries none", () => {
    const cards: C[] = [
      { key: "a", cardNumber: "202" },
      { key: "b", cardNumber: "203" },
    ];
    const out = buildChecklistPairRequests(
      cards,
      new Map([
        ["a", 0],
        ["b", 1],
      ]),
      rows,
      keyOf,
    );
    expect(out[0].row).toMatchObject({ chips: ["LL"] });
    expect(out[1].row).not.toHaveProperty("chips");
  });

  test("the answer marks the card claimedChips; no claim leaves the card alone", () => {
    const cards: C[] = [
      { key: "a", cardNumber: "202" },
      { key: "b", cardNumber: "203" },
    ];
    const out = applyChecklistAnswers(
      cards,
      [
        { cardKey: "a", claimedChips: ["LL", "CL"] },
        { cardKey: "b", teams: [], teamLookup: "checklist" },
      ],
      keyOf,
    );
    expect(out[0]).toMatchObject({ claimedChips: ["LL", "CL"] });
    expect(out[1]).not.toHaveProperty("claimedChips");
  });
});

describe("a hand link merges the two halves", () => {
  const half = (extra: Partial<PairingCard>): PairingCard => ({
    cardNumber: "202",
    cardName: "Nolan Ryan",
    platformData: {},
    ...extra,
  });

  test("the chips ride on whichever half carried them, each once", () => {
    expect(mergePair(half({ claimedChips: ["LL"] }), half({})).claimedChips).toEqual(["LL"]);
    expect(mergePair(half({}), half({ claimedChips: ["CL"] })).claimedChips).toEqual(["CL"]);
    expect(mergePair(half({ claimedChips: ["LL"] }), half({ claimedChips: ["LL", "CL"] })).claimedChips).toEqual([
      "LL",
      "CL",
    ]);
  });

  test("no claim anywhere leaves the key off, so the card is as it was", () => {
    expect(mergePair(half({}), half({}))).not.toHaveProperty("claimedChips");
    expect(mergePair(half({ claimedChips: [] }), half({}))).not.toHaveProperty("claimedChips");
  });

  test("the card's own chips (attributes) are never turned into claims", () => {
    const merged = mergePair(half({ attributes: ["LL"] }), half({}));
    expect(merged.attributes).toEqual(["LL"]);
    expect(merged).not.toHaveProperty("claimedChips");
  });
});

describe("Unlink takes off only what the row added", () => {
  const linked = (extra: Partial<PairingCard>): PairingCard => ({
    cardNumber: "202",
    cardName: "Nolan Ryan",
    players: ["Nolan Ryan"],
    platformData: { bsc: { ref: "bsc-202", setId: "s" } },
    claimedChips: ["LL", "CL"],
    checklistLink: { via: "number", row: chipRow, revert: { teamsFromRow: false } },
    ...extra,
  });

  test("the row's chips go, and a chip in the card's own attributes stays", () => {
    const out = revertServerChecklistPair(linked({ attributes: ["SP", "LL"] }))!;
    expect(out).not.toHaveProperty("claimedChips");
    expect(out.attributes).toEqual(["SP", "LL"]);
  });

  test("a card with no attributes loses the claim and gains nothing", () => {
    const out = revertServerChecklistPair(linked({}))!;
    expect(out).not.toHaveProperty("claimedChips");
    expect(out).not.toHaveProperty("attributes");
  });

  test("unlink then relink puts the same chips back", () => {
    const unlinked = revertServerChecklistPair(linked({}))!;
    const row = pairedRowOf(chipRow);
    const [request] = buildChecklistPairRequests(
      [{ key: "a", cardNumber: "202" }],
      new Map([["a", 0]]),
      [row],
      () => "a",
    );
    expect(request.row.chips).toEqual(["LL", "CL"]);
    const [relinked] = applyChecklistAnswers([unlinked], [{ cardKey: "a", claimedChips: request.row.chips }], () => "a");
    expect(relinked.claimedChips).toEqual(["LL", "CL"]);
  });
});
