/**
 * NEO-779 (D8) — Match Cards when the checklist is the set's own cards.
 *
 * The leftover column is "Set cards only"; an NB card needs no Keep (it is
 * already in the set) and a pair with one carries the NB number with no number
 * picker and no "Checklist says otherwise" question. Dialog-open rules and
 * every other control are the existing ones.
 */

import { describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import CardPairingModal, {
  SET_CARDS_ALL_FOUND,
  SET_CARDS_LINK_HINT,
  checklistLinkDroppedAnnouncement,
  checklistLinkedAnnouncement,
  checklistSelectedAnnouncement,
  checklistUnlinkedAnnouncement,
  type PairingCard,
} from "./CardPairingModal";

const nb = (n: string) => `nb-${n}` as unknown as Id<"cardChecklist">;

const bscCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: { bsc: { ref: `bsc-${n}`, setId: "sig-1" } },
  unmatched: "sl",
});

const setCard = (n: string, name: string): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: {},
  checklistRowId: `row-${n}`,
  nbCardId: nb(n),
});

function mount(initialData: Record<string, unknown>) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(
    <CardPairingModal
      isOpen
      onClose={vi.fn()}
      onConfirm={onConfirm}
      sources={["bsc", "checklist"]}
      initialData={initialData as never}
    />,
  );
  return { onConfirm };
}

describe("Match Cards over the set's own cards (NEO-779)", () => {
  test("the leftover column is Set cards only, with no Keep all and no per-row Keep", () => {
    mount({
      autoMatched: [],
      unmatchedBsc: [bscCard("OV-1", "Elly De La Cruz")],
      unmatchedSl: [],
      checklistOnly: [setCard("1", "Rhett Lowder")],
    });
    expect(screen.getByText("Set cards only (1)")).toBeTruthy();
    expect(screen.queryByText(/Checklist only/)).toBeNull();
    expect(screen.getByText(SET_CARDS_LINK_HINT)).toBeTruthy();
    // The marketplace column's own Keep all stays; the set cards' column has none.
    expect(screen.queryByRole("button", { name: "Keep all checklist-only cards" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Keep all set cards/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Keep #1/ })).toBeNull();
    expect(screen.getByLabelText("Filter set cards")).toBeTruthy();
  });

  test("an uploaded checklist keeps its own heading and Keep controls", () => {
    mount({
      autoMatched: [],
      unmatchedBsc: [bscCard("OV-1", "Elly De La Cruz")],
      unmatchedSl: [],
      checklistOnly: [{ ...setCard("1", "Rhett Lowder"), nbCardId: undefined }],
    });
    expect(screen.getByText("Checklist only (1)")).toBeTruthy();
    expect(screen.queryByText(/Set cards only/)).toBeNull();
  });

  test("a pair with an NB card confirms carrying the NB id and the NB number", async () => {
    const paired: PairingCard = {
      ...bscCard("OV-1", "Elly De La Cruz"),
      cardNumber: "38",
      nbCardId: nb("1"),
      sourceNumbers: { bsc: "250", checklist: "38" },
      checklistLink: {
        via: "playerName",
        confidence: 0.9,
        row: { number: "1", players: ["Elly De La Cruz"], teams: [] },
        revert: { teamsFromRow: false, cardNumber: "OV-1" },
      } as never,
    };
    const { onConfirm } = mount({
      autoMatched: [],
      unmatchedBsc: [paired],
      unmatchedSl: [],
      checklistOnly: [],
    });
    // The existing numbers-differ note, and no picker for the number.
    const expand = screen.queryByLabelText(/^Expand matched cards/);
    if (expand) fireEvent.click(expand);
    expect(screen.getByText(/Numbers differ/)).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: /number/i })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Confirm card matches"));
    });
    const cards = onConfirm.mock.calls[0][0].cards as PairingCard[];
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ nbCardId: nb("1"), cardNumber: "38" });
  });

  test("a leftover set card is listed as a radio to pick", () => {
    mount({
      autoMatched: [],
      unmatchedBsc: [bscCard("OV-1", "Elly De La Cruz")],
      unmatchedSl: [],
      checklistOnly: [setCard("1", "Rhett Lowder")],
    });
    expect(screen.getByRole("radio", { name: "Select #1 Rhett Lowder" })).toBeTruthy();
    expect(SET_CARDS_ALL_FOUND).toMatch(/found its marketplace match/);
  });

  test("pick, link and unlink all say set card, never checklist row (A1)", () => {
    mount({
      autoMatched: [],
      unmatchedBsc: [bscCard("OV-1", "Elly De La Cruz")],
      unmatchedSl: [],
      checklistOnly: [setCard("1", "Rhett Lowder")],
    });
    const announcer = () =>
      screen.getAllByRole("status").find((el) => !el.id) as HTMLElement;
    fireEvent.click(screen.getByRole("radio", { name: "Select #1 Rhett Lowder" }));
    expect(announcer().textContent).toBe("Set card 1 selected. Press Link on a card.");
    expect(screen.getByRole("button", { name: "Clear selected set card" })).toBeTruthy();
    expect(screen.queryByLabelText(/checklist row/i)).toBeNull();
    fireEvent.click(screen.getByLabelText("Link selected set card to #OV-1 Elly De La Cruz"));
    expect(announcer().textContent).toBe(
      "Linked set card 1 to #OV-1 Elly De La Cruz. Moved to Matched. Every set card is linked.",
    );
    const expand = screen.queryByLabelText(/^Expand matched cards/);
    if (expand) fireEvent.click(expand);
    fireEvent.click(screen.getByLabelText(/^Unlink card #OV-1 Elly De La Cruz from set card /));
    expect(announcer().textContent).toBe(
      "Unlinked from #OV-1 Elly De La Cruz. Moved back to BSC only and Set cards only.",
    );
    expect(announcer().textContent).not.toMatch(/hecklist/);
  });

  test("the announcements keep the checklist words by default", () => {
    expect(checklistSelectedAnnouncement("3")).toBe("Checklist row 3 selected. Press Link on a card.");
    expect(checklistLinkedAnnouncement("3", "#A", 0)).toBe(
      "Linked checklist row 3 to #A. Every checklist row is linked or kept.",
    );
    expect(checklistUnlinkedAnnouncement("#A")).toBe("Unlinked from #A. Checklist row's back on the list.");
    expect(checklistUnlinkedAnnouncement("#A", true)).toBe("Unlinked from #A. Set card's back on the list.");
    expect(checklistLinkDroppedAnnouncement("3")).toBe("Checklist row 3 unlinked too.");
  });
});
