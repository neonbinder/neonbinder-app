/**
 * NEO-717 — Match Cards' "Only cards that need you" filter (Jason,
 * 2026-12-02: "add a toggle to it so that it only shows cards that need to be
 * updated and turn that toggle on by default").
 *
 * The filter hides the Matched rows `cardNeedsOperator` (the same per-card
 * rule that lets the dialog be skipped) says need nothing. It changes what is
 * drawn, never what is saved.
 */

import { describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import CardPairingModal, { type PairingCard } from "./CardPairingModal";
import type { FetchSource } from "./match-cards-needed";

type Pair = {
  card: PairingCard;
  confidence: number;
  pairedBy?: "stored" | "crossRef" | "variation" | "number" | "name";
};

const BOTH: FetchSource[] = ["bsc", "sportlots"];

/** A BSC + SportLots pair paired by name at full confidence: needs nothing. */
const pair = (
  n: string,
  name: string,
  over: Partial<Pair> = {},
  card: Partial<PairingCard> = {},
): Pair => ({
  card: {
    cardNumber: n,
    cardName: name,
    players: [name],
    platformData: {
      bsc: { ref: `bsc-${n}`, setId: "b" },
      sportlots: { ref: `#${n} ${name}`, setId: "s" },
    },
    ...card,
  },
  confidence: 1,
  pairedBy: "name",
  ...over,
});

const CLEAN = [pair("1", "Elly De La Cruz"), pair("2", "Hunter Greene"), pair("3", "Spencer Steer")];

function mount(
  autoMatched: Pair[],
  extra: { sources?: FetchSource[]; unmatchedBsc?: PairingCard[]; unmatchedSl?: PairingCard[] } = {},
) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const ui = (matched: Pair[]) => (
    <CardPairingModal
      isOpen
      onClose={vi.fn()}
      onConfirm={onConfirm}
      sources={extra.sources ?? BOTH}
      initialData={{
        autoMatched: matched,
        unmatchedBsc: extra.unmatchedBsc ?? [],
        unmatchedSl: extra.unmatchedSl ?? [],
      }}
    />
  );
  const view = render(ui(autoMatched));
  return { onConfirm, update: (matched: Pair[]) => view.rerender(ui(matched)) };
}

const filter = () => screen.getByRole("checkbox", { name: "Only cards that need you" });
const rowTitle = (n: string, name: string) =>
  screen.queryByRole("button", { name: `Edit name for #${n} ${name}` });
const confirm = () =>
  act(async () => {
    fireEvent.click(screen.getByLabelText("Confirm card matches"));
  });

describe("Match Cards — Only cards that need you (NEO-717)", () => {
  test("is on by default and tucks the clean matches away, keeping the header count whole", () => {
    mount([...CLEAN, pair("4", "Tyler Stephenson", { confidence: 0.9 })]);
    expect((filter() as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Matched \(4\)/)).toBeTruthy();
    expect(screen.getByText("3 clean matches tucked away")).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
    expect(rowTitle("4", "Tyler Stephenson")).toBeTruthy();
    // The checkbox says how many it tucked away without that being its name.
    expect(filter().getAttribute("aria-describedby")).toBeTruthy();
  });

  test("turning it off shows the full list, and on again tucks them away", () => {
    mount([...CLEAN, pair("4", "Tyler Stephenson", { confidence: 0.9 })]);
    fireEvent.click(filter());
    expect(rowTitle("1", "Elly De La Cruz")).toBeTruthy();
    expect(rowTitle("4", "Tyler Stephenson")).toBeTruthy();
    expect(screen.queryByText(/tucked away/)).toBeNull();
    fireEvent.click(filter());
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
  });

  const needsYou: Array<[string, Pair]> = [
    ["below 100%", pair("9", "Needs Percent", { confidence: 0.82 })],
    ["with no pairedBy (written before NEO-640)", pair("9", "Needs Percent", { pairedBy: undefined })],
    [
      "with a number choice pending (Numbers differ)",
      pair("9", "Needs Percent", {}, { sourceNumbers: { bsc: "BC-9", sportlots: "9a" } }),
    ],
    [
      "with a name conflict",
      pair("9", "Needs Percent", {}, { nameConflict: { bsc: "Needs Percent", sportlots: "Wants Percent" } }),
    ],
    [
      "with a player conflict",
      pair("9", "Needs Percent", {}, {
        playersConflict: { bsc: ["Needs Percent"], sportlots: ["Needs Percent", "Other Person"] },
      }),
    ],
    [
      "with the checklist disagreeing about who is on it",
      pair("9", "Needs Percent", {}, {
        checklistConflict: { players: { checklist: ["Someone Else"], marketplace: ["Needs Percent"] } },
      } as Partial<PairingCard>),
    ],
  ];

  test.each(needsYou)("a row %s stays visible while the clean ones are tucked away", (_label, row) => {
    mount([...CLEAN, row]);
    expect(rowTitle("9", "Needs Percent")).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
    expect(screen.getByText("3 clean matches tucked away")).toBeTruthy();
  });

  test("a name pair below 100% stays visible", () => {
    mount([...CLEAN, pair("9", "Name Pair", { confidence: 0.9, pairedBy: "name" })]);
    expect(rowTitle("9", "Name Pair")).toBeTruthy();
  });

  test("when every match is clean it says so and keeps the toggle reachable", () => {
    mount(CLEAN);
    expect(screen.getByText("All 3 matched cleanly. Nothing here needs you.")).toBeTruthy();
    expect(screen.queryByText(/tucked away/)).toBeNull();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
    fireEvent.click(filter());
    expect(screen.queryByText(/matched cleanly/)).toBeNull();
    expect(rowTitle("1", "Elly De La Cruz")).toBeTruthy();
  });

  test("the dialog opens with the unmatched columns and the Keeping section as before", () => {
    mount(CLEAN, {
      unmatchedBsc: [
        {
          cardNumber: "50",
          cardName: "Only On Bsc",
          platformData: { bsc: { ref: "bsc-50" } },
          unmatched: "sl",
        },
      ],
    });
    expect(screen.getByRole("heading", { name: /BSC only \(1\)/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Keeping \(0\)/ })).toBeTruthy();
    // Matched opens collapsed while there is unmatched work; the filter is still there.
    expect(screen.getByLabelText(/^Expand matched cards/)).toBeTruthy();
    expect(filter()).toBeTruthy();
  });

  test("Confirm saves the hidden rows too, and the footer count does not change", async () => {
    const { onConfirm } = mount([...CLEAN, pair("4", "Tyler Stephenson", { confidence: 0.9 })]);
    expect(screen.getByText(/4 cards will be saved/)).toBeTruthy();
    fireEvent.click(filter());
    expect(screen.getByText(/4 cards will be saved/)).toBeTruthy();
    fireEvent.click(filter());
    await confirm();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].cards.map((c: PairingCard) => c.cardNumber).sort()).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    // The wire-only field the filter reads is not saved.
    expect(onConfirm.mock.calls[0][0].cards[0]).not.toHaveProperty("pairedBy");
  });

  test("a row that comes to need the operator appears: the filter reads live state, not a snapshot", () => {
    // No checklist among the sources: the clean pairs are tucked away.
    const { update } = mount(CLEAN);
    expect(rowTitle("2", "Hunter Greene")).toBeNull();
    // A re-delivery brings a card the stream paired below 100%, and one it paired clean.
    update([...CLEAN, pair("5", "Late Arrival", { confidence: 0.82 }), pair("6", "Late Clean")]);
    expect(rowTitle("5", "Late Arrival")).toBeTruthy();
    expect(rowTitle("6", "Late Clean")).toBeNull();
    expect(screen.getByText("4 clean matches tucked away")).toBeTruthy();
    expect(screen.getByText(/Matched \(5\)/)).toBeTruthy();
  });

  test("a pair the operator links by hand shows at once, whatever the filter says", () => {
    mount(CLEAN, {
      unmatchedBsc: [
        {
          cardNumber: "70",
          cardName: "Hand Linked",
          platformData: { bsc: { ref: "bsc-70" } },
          unmatched: "sl",
        },
      ],
      unmatchedSl: [
        {
          cardNumber: "70",
          cardName: "Hand Linked",
          platformData: { sportlots: { ref: "#70 Hand Linked" } },
          unmatched: "bsc",
        },
      ],
    });
    fireEvent.click(screen.getByLabelText("Select BSC card #70 Hand Linked"));
    fireEvent.click(screen.getByLabelText("Link selected BSC card to #70 Hand Linked"));
    fireEvent.click(screen.queryByLabelText(/^Expand matched cards/) ?? document.body);
    expect(rowTitle("70", "Hand Linked")).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
  });
});
