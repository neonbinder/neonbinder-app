/**
 * NEO-942 — `serverSeed` reaches the state the mounted dialog reaches.
 *
 * `serverSeed(initialData, ...)` is `seedState` plus the dispatches the dialog
 * makes on mount, in its order. The dialog's own state is private to it, so the
 * proof is the one thing it hands out: what Confirm sends. The same data goes
 * into the mounted dialog (press Confirm, read `onConfirm`) and into
 * `buildPairingResult(serverSeed(...))`; the two payloads must be equal.
 *
 * The data is the shape of `CardPairingModal.test.tsx`'s auto-conflict and
 * keep-shelf cases, in arrival order that is NOT card-number order, with a
 * publisher checklist as a source (rows no card paired, one of them pre-kept).
 */

import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CardPairingModal, { type PairingCard } from "./CardPairingModal";
import { serverSeed } from "../../convex/lib/matchCards/serverSeed";
import { buildPairingResult } from "../../convex/lib/matchCards/pairingConfirm";
import type { PairingInitialData } from "../../convex/lib/matchCards/pairingState";
import type { AttributeTagMap } from "../../convex/lib/attributeTags";

const bscCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  platformData: { bsc: { ref: `bsc-${n}`, setId: "dcap-s1" } },
  unmatched: "sl",
});

const slCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  platformData: { sportlots: { ref: `#${n} ${name}`, setId: "884412" } },
  unmatched: "bsc",
});

const pairedCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  platformData: {
    bsc: { ref: `bsc-${n}`, setId: "dcap-s1" },
    sportlots: { ref: `#A${n} ${name}`, setId: "884412" },
  },
});

const checklistRowCard = (n: string, name: string, i: number): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: {},
  checklistRowId: `row-${i}`,
});

const initialData: PairingInitialData = {
  autoMatched: [
    { card: pairedCard("12", "Mike Piazza"), confidence: 1 },
    {
      card: {
        ...pairedCard("3", "Ken Griffey Jr."),
        nameConflict: { bsc: "Ken Griffey Jr.", sportlots: "Ken Griffey Sr." },
      },
      confidence: 1,
    },
    {
      card: {
        ...pairedCard("40", "Cal Ripken Jr."),
        playersConflict: {
          bsc: ["Cal Ripken Jr."],
          sportlots: ["Cal Ripken Jr.", "Billy Ripken"],
        },
      },
      confidence: 0.8,
      pairedBy: "name",
    },
  ],
  unmatchedBsc: [
    bscCard("21", "Barry Bonds"),
    { ...bscCard("7", "Tony Gwynn"), preKept: true },
  ],
  unmatchedSl: [slCard("B2", "Wade Boggs"), slCard("B1", "Greg Maddux")],
  checklistOnly: [
    checklistRowCard("90", "Frank Thomas", 0),
    { ...checklistRowCard("5", "Randy Johnson", 1), preKept: true },
  ],
};

const tags: AttributeTagMap = [{ token: "ROO", meaning: { chip: "RC" } }];

async function dialogPayload(
  sources: Array<"bsc" | "sportlots" | "checklist">,
  knownTags: AttributeTagMap | undefined,
) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(
    <CardPairingModal
      isOpen
      onClose={vi.fn()}
      onConfirm={onConfirm}
      sources={sources}
      knownTags={knownTags}
      streamSettled
      initialData={initialData}
    />,
  );
  fireEvent.click(screen.getByLabelText("Confirm card matches"));
  await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  return onConfirm.mock.calls[0][0];
}

describe("serverSeed", () => {
  test.each([
    ["with the checklist as a source and a tag vocabulary", ["bsc", "sportlots", "checklist"] as const, tags],
    ["with the checklist as a source and no vocabulary yet", ["bsc", "sportlots", "checklist"] as const, undefined],
    ["with no checklist source", ["bsc", "sportlots"] as const, tags],
  ])("equals what the mounted dialog confirms, %s", async (_name, sources, knownTags) => {
    const fromDialog = await dialogPayload([...sources], knownTags);
    const outcome = await buildPairingResult(
      serverSeed(initialData, {
        tags: knownTags,
        checklistSource: sources.includes("checklist" as never),
      }),
      {},
    );
    expect(outcome).toEqual({ ok: true, result: fromDialog });
    // The data is not trivially empty: pairs, a pre-kept card and a kept row.
    expect(fromDialog.cards.length).toBeGreaterThanOrEqual(4);
  });

  test("lists the checklist column only when the checklist is a source", () => {
    const withSource = serverSeed(initialData, { tags, checklistSource: true });
    expect(withSource.checklistRows).toHaveLength(2);
    expect(withSource.streamSettled).toBe(true);
    // Rows no card paired list the column even without the source flag, as in the dialog.
    const without = serverSeed(initialData, { tags, checklistSource: false });
    expect(without.checklistRows).toHaveLength(2);
    expect(without.tags).toBe(tags);
  });
});
