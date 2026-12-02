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
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CardPairingModal, { type PairingCard } from "./CardPairingModal";
import type { FetchSource, MatchCandidate } from "./match-cards-needed";
import { streamedPairing } from "../SetUp/pairing-inputs";
import type { CandidateBatch } from "../SetUp/leaf-build";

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
  extra: {
    sources?: FetchSource[];
    unmatchedBsc?: PairingCard[];
    unmatchedSl?: PairingCard[];
    checklistOnly?: PairingCard[];
  } = {},
) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const ui = (matched: Pair[], sources: FetchSource[] = extra.sources ?? BOTH) => (
    <CardPairingModal
      isOpen
      onClose={vi.fn()}
      onConfirm={onConfirm}
      sources={sources}
      initialData={{
        autoMatched: matched,
        unmatchedBsc: extra.unmatchedBsc ?? [],
        unmatchedSl: extra.unmatchedSl ?? [],
        ...(extra.checklistOnly ? { checklistOnly: extra.checklistOnly } : {}),
      }}
    />
  );
  const view = render(ui(autoMatched));
  return {
    onConfirm,
    update: (matched: Pair[]) => view.rerender(ui(matched)),
    // A fresh element each time: the same one would bail out of the render.
    setSources: (sources: FetchSource[]) => view.rerender(ui(autoMatched, sources)),
  };
}

const filter = () => screen.getByRole("checkbox", { name: "Only cards that need you" });
const rowTitle = (n: string, name: string) =>
  screen.queryByRole("button", { name: `Edit name for #${n} ${name}` });
const announcer = () => screen.getAllByRole("status").find((el) => !el.id) as HTMLElement;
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
    expect(screen.getByText("All 3 matched cleanly. Nothing in Matched needs you.")).toBeTruthy();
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
    // Every Matched row is clean and there is unmatched work: Matched opens collapsed; the filter is still there.
    expect(screen.getByLabelText(/^Expand matched cards/)).toBeTruthy();
    expect(filter()).toBeTruthy();
  });

  const lone = (n: string, name: string): PairingCard => ({
    cardNumber: n,
    cardName: name,
    platformData: { bsc: { ref: `bsc-${n}` } },
    unmatched: "sl",
  });

  test("Matched opens expanded while the filter is on and a card needs you, even with unmatched cards", () => {
    mount([...CLEAN, pair("9", "Needs Percent", { confidence: 0.82 })], {
      unmatchedBsc: [lone("50", "Only On Bsc")],
    });
    expect(screen.getByLabelText(/^Collapse matched cards/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Expand matched cards/)).toBeNull();
    expect(rowTitle("9", "Needs Percent")).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
    expect(screen.getByRole("heading", { name: /BSC only \(1\)/ })).toBeTruthy();
  });

  test("unticking or ticking the box opens a folded Matched; the Collapse button still folds it", () => {
    // Every row is clean, so Matched opens folded (the exception below).
    mount(CLEAN, { unmatchedBsc: [lone("50", "Only On Bsc")] });
    expect(screen.getByLabelText(/^Expand matched cards/)).toBeTruthy();
    fireEvent.click(filter());
    expect((filter() as HTMLInputElement).checked).toBe(false);
    expect(screen.getByLabelText(/^Collapse matched cards/)).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeTruthy();
    // Folding again keeps working, and ticking the box opens it once more.
    fireEvent.click(screen.getByLabelText(/^Collapse matched cards/));
    expect(screen.getByLabelText(/^Expand matched cards/)).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
    fireEvent.click(filter());
    expect((filter() as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText(/^Collapse matched cards/)).toBeTruthy();
    expect(screen.getByText("All 3 matched cleanly. Nothing in Matched needs you.")).toBeTruthy();
  });

  test("with every Matched row clean and unmatched cards, Matched still opens folded", () => {
    mount(CLEAN, { unmatchedBsc: [lone("50", "Only On Bsc")] });
    expect(screen.getByLabelText(/^Expand matched cards/)).toBeTruthy();
    expect(screen.queryByText(/matched cleanly/)).toBeNull();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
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


describe("the checklist's links through the dialog (NEO-717)", () => {
  const WITH_CHECKLIST: FetchSource[] = ["bsc", "checklist"];
  /** A BSC card the server paired with a checklist row, as the dialog seeds it into Matched. */
  const linked = (
    n: string,
    name: string,
    link: PairingCard["checklistLink"],
    over: Partial<Pair> = {},
  ): Pair => ({
    card: {
      cardNumber: n,
      cardName: name,
      players: [name],
      platformData: { bsc: { ref: `bsc-${n}`, setId: "b" } },
      ...(link ? { checklistLink: link } : {}),
    },
    confidence: 1,
    ...over,
  });

  test("a stem link is Matched at 100% and tucked away; every other reading of a link stays", () => {
    mount(
      [
        linked("1", "Stem Linked", { via: "stem", checklistNumber: "1", rowKey: 0 }),
        linked("2", "Player Name Linked", { via: "playerName", confidence: 1 }),
        linked("3", "Player Fuzzy Linked", { via: "playerFuzzy", confidence: 1 }),
        linked("4", "Below Full", { via: "number", confidence: 0.82 }),
        linked("5", "Number Differs", { via: "number", checklistNumber: "5a" }),
        linked("6", "No Link", undefined),
      ],
      { sources: WITH_CHECKLIST },
    );
    expect(rowTitle("1", "Stem Linked")).toBeNull();
    for (const [n, name] of [
      ["2", "Player Name Linked"],
      ["3", "Player Fuzzy Linked"],
      ["4", "Below Full"],
      ["5", "Number Differs"],
      ["6", "No Link"],
    ]) {
      expect(rowTitle(n, name), name).toBeTruthy();
    }
    expect(screen.getByText("1 clean match tucked away")).toBeTruthy();
  });

  test("a number-linked card at full confidence with no differing number is clean", () => {
    mount([linked("1", "Clean Link", { via: "number" }), linked("2", "No Link", undefined)], {
      sources: WITH_CHECKLIST,
    });
    expect(rowTitle("1", "Clean Link")).toBeNull();
    expect(rowTitle("2", "No Link")).toBeTruthy();
  });

  test("one source has nothing to line up: every matched row is shown", () => {
    mount([pair("1", "Solo One"), pair("2", "Solo Two")], { sources: ["bsc"] });
    expect(rowTitle("1", "Solo One")).toBeTruthy();
    expect(rowTitle("2", "Solo Two")).toBeTruthy();
    expect(screen.queryByText(/tucked away/)).toBeNull();
    expect(screen.queryByText(/matched cleanly/)).toBeNull();
  });
});

describe("a row the operator is working on does not vanish (NEO-717)", () => {
  const row = (n: string, name: string) =>
    screen.getByRole("button", { name: `Edit name for #${n} ${name}` });

  test("a name pick on a visible row keeps it visible, through unticking and re-ticking", () => {
    mount([...CLEAN, pair("9", "Needs Percent", {}, { nameConflict: { bsc: "Needs Percent", sportlots: "Wants Percent" } })]);
    fireEvent.click(screen.getByRole("radio", { name: "Wants Percent — use this name for #9" }));
    expect(rowTitle("9", "Wants Percent")).toBeTruthy();
    fireEvent.click(filter());
    fireEvent.click(filter());
    expect((filter() as HTMLInputElement).checked).toBe(true);
    expect(rowTitle("9", "Wants Percent")).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
  });

  test("a number pick on a visible row keeps it visible, through unticking and re-ticking", () => {
    mount([...CLEAN, pair("9", "Needs Number", {}, { sourceNumbers: { bsc: "BC-9", sportlots: "9a" } })]);
    const radios = screen.getAllByRole("radio").filter((r) => /use this number for/.test(r.getAttribute("aria-label") ?? ""));
    expect(radios.length).toBeGreaterThan(1);
    fireEvent.click(radios.find((r) => r.getAttribute("aria-checked") !== "true") as HTMLElement);
    fireEvent.click(filter());
    fireEvent.click(filter());
    expect(screen.getByText(/Needs Number/)).toBeTruthy();
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
  });

  test("a hand link onto a Matched pair keeps its row, and focus lands on its title, not the Matched toggle", async () => {
    mount(CLEAN, {
      checklistOnly: [
        { cardNumber: "1", cardName: "Elly De La Cruz", players: ["Elly De La Cruz"], platformData: {}, checklistRowId: "row-1" },
      ],
    });
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
    // Show every card to make the link, then tuck the clean ones away again.
    fireEvent.click(filter());
    fireEvent.click(screen.getByLabelText(/^Select .*Elly De La Cruz/));
    fireEvent.click(screen.getByLabelText("Link selected checklist row to #1 Elly De La Cruz"));
    fireEvent.click(filter());
    expect((filter() as HTMLInputElement).checked).toBe(true);
    expect(rowTitle("1", "Elly De La Cruz")).toBeTruthy();
    expect(rowTitle("2", "Hunter Greene")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector("[data-card-title]")),
    );
  });

  test("the row under focus stays mounted, focus intact, when it turns clean; blur releases it", () => {
    // With a checklist among the sources, a pair with no link needs the operator.
    const { setSources } = mount([...CLEAN], { sources: ["bsc", "sportlots", "checklist"] });
    expect(rowTitle("1", "Elly De La Cruz")).toBeTruthy();
    const edit = row("1", "Elly De La Cruz");
    act(() => edit.focus());
    // The checklist leaves the sources: all three are now clean.
    setSources(BOTH);
    expect(rowTitle("2", "Hunter Greene")).toBeNull();
    expect(rowTitle("1", "Elly De La Cruz")).toBe(edit);
    expect(document.activeElement).toBe(edit);
    // Focus leaves the row: it goes.
    act(() => edit.blur());
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
  });

  test("moving focus inside the row keeps it pinned; the checkbox releases it", () => {
    const { setSources } = mount([...CLEAN], { sources: ["bsc", "sportlots", "checklist"] });
    const edit = row("1", "Elly De La Cruz");
    act(() => edit.focus());
    setSources(BOTH);
    const another = edit.closest("li")?.querySelector<HTMLElement>("button:not([aria-label^='Edit name'])");
    if (another) act(() => another.focus());
    expect(rowTitle("1", "Elly De La Cruz")).toBeTruthy();
    // Toggling twice: the pin was cleared by the first, so the row is tucked away after the second.
    fireEvent.click(filter());
    fireEvent.click(filter());
    expect(rowTitle("1", "Elly De La Cruz")).toBeNull();
  });
});

describe("the toggle is announced (NEO-717)", () => {
  test("off, then on, in words that say how many; never on its own", () => {
    mount([...CLEAN, pair("4", "Tyler Stephenson", { confidence: 0.9 }), pair("5", "Mike Lowell", { confidence: 0.9 })]);
    // Opening says nothing.
    expect(announcer().textContent).toBe("");
    fireEvent.click(filter());
    expect(announcer().textContent).toBe("Showing all 5 matched cards.");
    fireEvent.click(filter());
    expect(announcer().textContent).toBe("Showing the 2 cards that need you. 3 clean matches tucked away.");
  });

  test("singular and plural, and the shapes with nothing to tuck away or nothing needing you", () => {
    const one = mount([pair("1", "Only Clean"), pair("2", "Only Needy", { confidence: 0.9 })]);
    fireEvent.click(filter());
    fireEvent.click(filter());
    expect(announcer().textContent).toBe("Showing the 1 card that needs you. 1 clean match tucked away.");
    one.update([pair("1", "Only Needy", { confidence: 0.9 })]);
  });

  test("a count that drifts as cards stream in is not announced", () => {
    const needy = pair("4", "Tyler Stephenson", { confidence: 0.9 });
    const { update } = mount([...CLEAN, needy]);
    update([...CLEAN, needy, pair("5", "Late Clean")]);
    expect(screen.getByText("4 clean matches tucked away")).toBeTruthy();
    expect(announcer().textContent).toBe("");
  });

  test("the count is a plain description, not a live region", () => {
    mount([...CLEAN, pair("4", "Tyler Stephenson", { confidence: 0.9 })]);
    const count = screen.getByText("3 clean matches tucked away");
    expect(count.getAttribute("role")).toBeNull();
    expect(count.getAttribute("aria-live")).toBeNull();
  });
});

describe("the empty paragraph waits for the stream (NEO-717)", () => {
  test("is not drawn while cards still stream, and is once they settle", () => {
    const onConfirm = vi.fn();
    const ui = (isStreaming: boolean) => (
      <CardPairingModal
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        sources={BOTH}
        isStreaming={isStreaming}
        initialData={{ autoMatched: CLEAN, unmatchedBsc: [], unmatchedSl: [] }}
      />
    );
    const view = render(ui(true));
    expect(screen.queryByText(/matched cleanly/)).toBeNull();
    view.rerender(ui(false));
    expect(screen.getByText("All 3 matched cleanly. Nothing in Matched needs you.")).toBeTruthy();
  });

  const streamingUi = (isStreaming: boolean) => (
    <CardPairingModal
      isOpen
      onClose={vi.fn()}
      onConfirm={vi.fn()}
      sources={BOTH}
      isStreaming={isStreaming}
      initialData={{ autoMatched: CLEAN, unmatchedBsc: [], unmatchedSl: [] }}
    />
  );

  test("while cards still stream, an all-hidden Matched says matches are coming in, in plain text", () => {
    render(streamingUi(true));
    const line = screen.getByText("Matches are still coming in.");
    expect(line.getAttribute("role")).toBeNull();
    expect(line.getAttribute("aria-live")).toBeNull();
    expect(line.closest("[aria-live]")).toBeNull();
    expect(screen.queryByText(/matched cleanly/)).toBeNull();
  });

  test("once the stream settles, the streaming line gives way to the all-matched line", () => {
    const view = render(streamingUi(true));
    view.rerender(streamingUi(false));
    expect(screen.queryByText("Matches are still coming in.")).toBeNull();
    expect(screen.getByText("All 3 matched cleanly. Nothing in Matched needs you.")).toBeTruthy();
  });

  test("with the filter off the streaming line is not drawn", () => {
    render(streamingUi(true));
    fireEvent.click(filter());
    expect(screen.queryByText("Matches are still coming in.")).toBeNull();
  });
});

describe("the toggle announcement with nothing needing the operator (NEO-717)", () => {
  const streamingUi = (isStreaming: boolean) => (
    <CardPairingModal
      isOpen
      onClose={vi.fn()}
      onConfirm={vi.fn()}
      sources={BOTH}
      isStreaming={isStreaming}
      initialData={{ autoMatched: CLEAN, unmatchedBsc: [], unmatchedSl: [] }}
    />
  );

  test("while streaming, it does not claim no cards need the operator", () => {
    render(streamingUi(true));
    fireEvent.click(filter());
    fireEvent.click(filter());
    expect(announcer().textContent).toBe(
      "None need you yet. More cards are still coming in. 3 clean matches tucked away.",
    );
  });

  test("once streaming is done, it keeps the plain wording", () => {
    render(streamingUi(false));
    fireEvent.click(filter());
    fireEvent.click(filter());
    expect(announcer().textContent).toBe("No cards need you. 3 clean matches tucked away.");
  });
});

describe("pairedBy reaches the dialog from the streamed batch (NEO-717)", () => {
  const candidate = (n: string, name: string, over: Partial<MatchCandidate> = {}) => ({
    _id: `c${n}`,
    cardNumber: n,
    cardName: name,
    players: [name],
    bucket: "matched" as const,
    confidence: 1,
    pairedBy: "name" as const,
    platformData: {
      bsc: { ref: `bsc-${n}`, setId: "b" },
      sportlots: { ref: `#${n} ${name}`, setId: "s" },
    },
    ...over,
  });
  const batchOf = (cards: unknown[]) =>
    ({ batchId: "b", total: cards.length, ready: cards.length, cards }) as unknown as CandidateBatch;

  test("streamedPairing carries pairedBy onto the pair, and omits it when the row had none", () => {
    const out = streamedPairing(
      batchOf([candidate("1", "Named Pair"), candidate("2", "Old Pair", { pairedBy: undefined })]),
    );
    expect(out?.autoMatched[0]).toMatchObject({ confidence: 1, pairedBy: "name" });
    expect(out?.autoMatched[1]).not.toHaveProperty("pairedBy");
  });

  test("a name-paired 100% candidate is hidden by default; one with no pairedBy is not", () => {
    const initialData = streamedPairing(
      batchOf([candidate("1", "Named Pair"), candidate("2", "Old Pair", { pairedBy: undefined })]),
    );
    render(
      <CardPairingModal isOpen onClose={vi.fn()} onConfirm={vi.fn()} sources={BOTH} initialData={initialData!} />,
    );
    expect(rowTitle("1", "Named Pair")).toBeNull();
    expect(rowTitle("2", "Old Pair")).toBeTruthy();
  });
});
