/**
 * NEO-715 — a checklist row's rookie and manager claims, end to end on the
 * client: the question a hand link asks, the answer folded onto the card, the
 * hand-link merge, the row an Unlink lists again, and what an Unlink puts back.
 *
 * A checklist's rookie claim is the card's `isRookie` (the flag a marketplace's
 * RC also sets, so the card is born with one RC chip); its manager claim is
 * `isManager` (the MGR chip). Both are claims about the card, like `isProspect`.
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

const claimRow: ServerPairedRow = {
  number: "104",
  players: ["Ryuta Inagawa"],
  teams: ["Hanshin Tigers"],
  rookie: true,
  manager: true,
  cardName: "Ryuta Inagawa",
};

describe("the row the dialog lists", () => {
  test("a rookie and manager row keeps both claims through pairedRowOf, and a plain row has neither", () => {
    expect(pairedRowOf(claimRow)).toEqual({
      number: "104",
      players: ["Ryuta Inagawa"],
      teams: ["Hanshin Tigers"],
      rookie: true,
      manager: true,
    });
    const plain = pairedRowOf({ ...claimRow, rookie: undefined, manager: undefined });
    expect(plain).not.toHaveProperty("rookie");
    expect(plain).not.toHaveProperty("manager");
  });

  test("the row as a card of its own is born a rookie (isRookie) and a manager (isManager)", () => {
    expect(pairedRowCard(claimRow, "x")).toMatchObject({ isRookie: true, isManager: true });
    const plain = pairedRowCard({ ...claimRow, rookie: undefined, manager: undefined }, "x");
    expect(plain).not.toHaveProperty("isRookie");
    expect(plain).not.toHaveProperty("isManager");
  });

  test("a checklist-only card sends its claims as the row's, so an operator link does not lose them", () => {
    const row = checklistRowOf({
      cardNumber: "104",
      cardName: "Ryuta Inagawa",
      players: ["Ryuta Inagawa"],
      teams: ["Hanshin Tigers"],
      teamLookup: "checklist",
      isRookie: true,
      isManager: true,
      platformData: {},
    });
    expect(row).toMatchObject({ rookie: true, manager: true });
    expect(
      checklistRowOf({ cardNumber: "1", cardName: "Card #1", platformData: {} }),
    ).not.toHaveProperty("rookie");
  });

  test("the candidate the server streams becomes a card carrying isManager; absent stays absent", () => {
    const ready: ReadyCandidate = {
      cardNumber: "104",
      cardName: "Ryuta Inagawa",
      isRookie: true,
      isManager: true,
      bucket: "checklistOnly",
      platformData: {},
    } as ReadyCandidate;
    expect(candidateToPairingCard(ready)).toMatchObject({ isRookie: true, isManager: true });
    expect(candidateToPairingCard({ ...ready, isRookie: undefined, isManager: undefined })).not.toHaveProperty(
      "isManager",
    );
  });
});

describe("the question and the answer", () => {
  const rows: ChecklistLinkRow[] = [
    { number: "104", players: ["Ryuta Inagawa"], teams: [], rookie: true, manager: true },
    { number: "105", players: ["Other Player"], teams: [] },
  ];
  type C = { key: string; cardNumber: string; isRookie?: boolean; isManager?: boolean };
  const keyOf = (c: C) => c.key;

  test("the request carries the row's claims, and a row without them carries none", () => {
    const cards: C[] = [
      { key: "a", cardNumber: "104" },
      { key: "b", cardNumber: "105" },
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
    expect(out[0].row).toMatchObject({ rookie: true, manager: true });
    expect(out[1].row).not.toHaveProperty("rookie");
    expect(out[1].row).not.toHaveProperty("manager");
  });

  test("the answer marks the card isRookie and isManager; no claim leaves the card alone", () => {
    const cards: C[] = [
      { key: "a", cardNumber: "104" },
      { key: "b", cardNumber: "105" },
    ];
    const out = applyChecklistAnswers(
      cards,
      [
        { cardKey: "a", isRookie: true, isManager: true },
        { cardKey: "b", teams: [], teamLookup: "checklist" },
      ],
      keyOf,
    );
    expect(out[0]).toMatchObject({ isRookie: true, isManager: true });
    expect(out[1]).not.toHaveProperty("isRookie");
    expect(out[1]).not.toHaveProperty("isManager");
  });
});

describe("a hand link merges the two halves", () => {
  const half = (extra: Partial<PairingCard>): PairingCard => ({
    cardNumber: "104",
    cardName: "Ryuta Inagawa",
    platformData: {},
    ...extra,
  });

  test("a rookie claim on the checklist-paired half survives although neither half's chips say RC", () => {
    const merged = mergePair(half({ isRookie: true }), half({}));
    expect(merged.isRookie).toBe(true);
    // And on the SportLots half too.
    expect(mergePair(half({}), half({ isRookie: true })).isRookie).toBe(true);
  });

  test("a marketplace's own RC still sets it, and no claim anywhere leaves it unset", () => {
    expect(mergePair(half({ attributes: ["RC"] }), half({})).isRookie).toBe(true);
    expect(mergePair(half({}), half({})).isRookie).toBeUndefined();
  });

  test("a tag matched to RC (ROO) counts as the card's own RC (NEO-743)", () => {
    const tags = [{ token: "ROO", meaning: { kind: "chip" as const, chip: "RC" } }];
    expect(mergePair(half({ attributes: ["ROO"] }), half({}), tags).isRookie).toBe(true);
    expect(mergePair(half({ attributes: ["ROO"] }), half({})).isRookie).toBeUndefined();
  });

  test("a manager claim rides on whichever half carried it", () => {
    expect(mergePair(half({ isManager: true }), half({})).isManager).toBe(true);
    expect(mergePair(half({}), half({ isManager: true })).isManager).toBe(true);
    expect(mergePair(half({}), half({}))).not.toHaveProperty("isManager");
  });
});

describe("Unlink puts back what the marketplace said", () => {
  const linked = (extra: Partial<PairingCard>): PairingCard => ({
    cardNumber: "104",
    cardName: "Ryuta Inagawa",
    players: ["Ryuta Inagawa"],
    platformData: { bsc: { ref: "bsc-104", setId: "s" } },
    isProspect: true,
    isRookie: true,
    isManager: true,
    checklistLink: { via: "number", row: claimRow, revert: { teamsFromRow: false } },
    ...extra,
  });

  test("the row's manager claim goes, and its rookie claim goes when the marketplace's own chips do not say RC", () => {
    const out = revertServerChecklistPair(linked({ attributes: ["SP"] }))!;
    expect(out).not.toHaveProperty("isManager");
    expect(out).not.toHaveProperty("isRookie");
    expect(out).not.toHaveProperty("isProspect");
    expect(out.attributes).toEqual(["SP"]);
  });

  test("a marketplace RC chip keeps isRookie, and a marketplace MGR chip survives in attributes", () => {
    const out = revertServerChecklistPair(linked({ attributes: ["rc", "MGR"] }))!;
    expect(out.isRookie).toBe(true);
    expect(out).not.toHaveProperty("isManager");
    expect(out.attributes).toEqual(["rc", "MGR"]);
  });

  test("a card with no attributes at all loses the claim", () => {
    expect(revertServerChecklistPair(linked({}))).not.toHaveProperty("isRookie");
  });

  test("a tag the vocabulary maps to RC is the card's own RC, only given the vocabulary (NEO-743)", () => {
    const tags = [{ token: "ROO", meaning: { kind: "chip", chip: "RC" } }];
    expect(revertServerChecklistPair(linked({ attributes: ["roo"] }), tags)!.isRookie).toBe(true);
    expect(revertServerChecklistPair(linked({ attributes: ["roo"] }))).not.toHaveProperty("isRookie");
    expect(revertServerChecklistPair(linked({ attributes: ["SP"] }), tags)).not.toHaveProperty("isRookie");
  });
});
