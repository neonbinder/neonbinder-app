import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DndContext, MouseSensor, useSensor, useSensors, type DragStartEvent } from "@dnd-kit/core";
import { Theme } from "@radix-ui/themes";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { demoCard } from "../data/demoStore";
import type { Card, Container, Copy } from "../data/types";
import BoxDesk from "./BoxDesk";
import { SIDEWAYS_AT } from "./boxStack";

/**
 * NEO-805 — a box row with more tiles than fit in a line stacks, and a press
 * on its column, a card or a divider spreads it out. The measured width is
 * mocked: happy-dom has no layout.
 */

const measured = vi.hoisted(() => ({ width: 0 }));
vi.mock("./useRowWidth", () => ({ useRowWidth: () => measured.width }));

const BOX: Container = { id: "box1", kind: "box", name: "Show box", count: null };
const OTHER: Container = { id: "box2", kind: "box", name: "Other box", count: null };
const pick = (id: string) => demoCard(id)!;
const base = [1, 2, 3, 4].map((n) => pick(`1996-playoff-contenders:base:${n}`));
const foil = [1, 2].map((n) => pick(`1996-playoff-contenders:blue-foil:${n}`));
const hockey = [1, 2, 3].map((n) => pick(`1996-97-upper-deck-hockey:base:${n}`));
/** More Playoff Contenders parallels, one card each, so a box has more sections than rows (NEO-805). */
const extraFoils = ["Gold", "Green", "Red"].map((colour, i): Card => {
  const [first] = foil;
  const variant = { ...first.variant, id: `${first.variant.id}:${colour}`, name: `${colour} Foil` };
  return { ...first, id: `${first.id}:${colour}`, variant, cardNumber: String(10 + i) };
});
const byId = (cards: Card[]) => new Map(cards.map((c) => [c.id, c]));

const line = (id: string, card: Card, slot?: number, home: Container = BOX): Copy => ({
  id,
  cardId: card.id,
  variantId: card.variant.id,
  setId: card.set.id,
  homeId: home.id,
  homeKind: "box",
  homeName: home.name,
  upForTrade: false,
  quantity: 1,
  acquiredAt: "2026-01-01",
  notes: "",
  ...(slot === undefined ? {} : { slot }),
});

/** Narrow enough that two tiles do not fit (170px), wide enough that one does (92px). */
const NARROW = 150;
/** Three cards fit (248px), four do not (326px). */
const THREE = 300;

beforeEach(() => {
  measured.width = NARROW;
});
afterEach(cleanup);

interface Handlers {
  onOpen: ReturnType<typeof vi.fn>;
  onPlace: ReturnType<typeof vi.fn>;
}

function Desk({
  box = BOX,
  copies,
  cards,
  sorted = false,
  found = null,
  handlers,
  onDragStart,
  reading = false,
}: {
  box?: Container;
  copies: Copy[];
  cards: Card[];
  sorted?: boolean;
  found?: string | null;
  handlers: Handlers;
  onDragStart?: (e: DragStartEvent) => void;
  /** A page is still on its way (the read is not complete). */
  reading?: boolean;
}) {
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 4 } }));
  return (
    <Theme>
      <DndContext sensors={sensors} onDragStart={onDragStart}>
        <BoxDesk
          box={box}
          sorted={sorted}
          copies={copies}
          cards={byId(cards)}
          truncated={false}
          loadingMore={reading}
          found={found}
          draggingId={null}
          onPlace={handlers.onPlace as never}
          onOpen={handlers.onOpen as never}
          onMore={vi.fn()}
        />
      </DndContext>
    </Theme>
  );
}

const handlers = (): Handlers => ({ onOpen: vi.fn(), onPlace: vi.fn(async (c: Copy) => c.id) });
/** A row's own button, which names the row and what is in it. */
const TOGGLE = /^Row \d, \d+ cards?$/;
const row = (n: number) => screen.getByRole("group", { name: new RegExp(`^Row ${n},`) });
const toggle = (name: string) => screen.getByRole("button", { name });
const said = () => document.querySelector("p[role=status]")!.textContent;
const cardsIn = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[data-box-copy]")];

/** Row 1 holds four cards, Row 2 one. */
const unsortedCopies = [...base.map((c, i) => line(`a${i}`, c, 0)), line("solo", hockey[0], 1)];
const unsortedCards = [...base, hockey[0]];

describe("a stacked row in an unsorted box", () => {
  it("has a button for its column, and cards that are out of the tab order with no pickers", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const button = toggle("Row 1, 4 cards");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(row(1).querySelector("ul")!.id);
    const stacked = cardsIn(row(1));
    expect(stacked).toHaveLength(4);
    for (const el of stacked) {
      expect(el.getAttribute("tabindex")).toBe("-1");
      // The status line says when the row is spread, so a card in the pile carries no state of its own.
      expect(el.hasAttribute("aria-expanded")).toBe(false);
      expect(el.hasAttribute("aria-haspopup")).toBe(false);
    }
    expect(within(row(1)).queryByRole("combobox")).toBeNull();
    // Each is in the accessible tree under its own name.
    expect(within(row(1)).getAllByRole("button", { name: /Playoff Contenders/ })).toHaveLength(4);
  });

  it("a row that fits keeps its quiet column, its tab order and its pickers", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(screen.queryByRole("button", { name: /Row 2/ })).toBeNull();
    const [only] = cardsIn(row(2));
    expect(only.getAttribute("tabindex")).toBeNull();
    expect(only.getAttribute("aria-haspopup")).toBe("dialog");
    expect(within(row(2)).getByRole("combobox")).toBeTruthy();
    // Row 3 holds nothing, so it has no button to spread.
    expect(within(row(3)).queryByRole("button", { name: TOGGLE })).toBeNull();
  });

  it("when every row fits, or the width is not known, draws no buttons at all", () => {
    measured.width = 5000;
    const { unmount } = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    unmount();
    measured.width = 0;
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    expect(within(row(1)).getAllByRole("combobox")).toHaveLength(4);
  });

  it("the first press on a card spreads the row and keeps the keyboard on it, without opening it; the second opens it", () => {
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    const [first] = cardsIn(row(1));
    fireEvent.click(first);
    expect(h.onOpen).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Row 1 is spread out.");
    // The row is what it always was: tab order, popup, pickers.
    expect(first.getAttribute("tabindex")).toBeNull();
    expect(first.getAttribute("aria-haspopup")).toBe("dialog");
    expect(within(row(1)).getAllByRole("combobox")).toHaveLength(4);
    fireEvent.click(first);
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    expect(h.onOpen).toHaveBeenCalledWith(base[0], expect.objectContaining({ id: "a0" }));
  });

  it("scrolls the card pressed to spread its row into view once the row is spread, and rings it until focus leaves", () => {
    const scroll = vi.fn();
    const had = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
      const [, second] = cardsIn(row(1));
      expect(second.hasAttribute("data-pressed")).toBe(false);
      fireEvent.click(second);
      // The element that was pressed survives the spread and is the one scrolled, once.
      expect(cardsIn(row(1))[1]).toBe(second);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(second);
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      expect(second.getAttribute("data-pressed")).toBe("true");
      expect(cardsIn(row(1)).filter((el) => el.hasAttribute("data-pressed"))).toHaveLength(1);
      // The second press opens it and moves nothing.
      fireEvent.blur(second);
      expect(second.hasAttribute("data-pressed")).toBe(false);
      expect(scroll).toHaveBeenCalledTimes(1);
    } finally {
      if (had) Object.defineProperty(Element.prototype, "scrollIntoView", had);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("the row's button spreads it, and pressing it again stacks it", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(cardsIn(row(1))[0].getAttribute("tabindex")).toBe("-1");
  });

  it("the kraft between a stacked row's cards spreads it too", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    fireEvent.click(row(1).querySelector("ul")!);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("only one row is spread out at a time", () => {
    const copies = [...base.map((c, i) => line(`a${i}`, c, 0)), ...hockey.concat(pick("1996-97-upper-deck-hockey:base:4")).map((c, i) => line(`h${i}`, c, 1))];
    const cards = [...base, ...hockey, pick("1996-97-upper-deck-hockey:base:4")];
    render(<Desk copies={copies} cards={cards} handlers={handlers()} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    fireEvent.click(toggle("Row 2, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("Row 2, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("Escape stacks the open row again and puts the keyboard on its button", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const [first] = cardsIn(row(1));
    fireEvent.click(first);
    fireEvent.keyDown(first, { key: "Escape" });
    const button = toggle("Row 1, 4 cards");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });

  it("Escape in a row that is not spread out does nothing", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const [first] = cardsIn(row(1));
    first.focus();
    fireEvent.keyDown(first, { key: "Escape" });
    expect(document.activeElement).toBe(first);
  });

  it("Escape that only closes a tooltip leaves the row spread out", async () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const [first] = cardsIn(row(1));
    fireEvent.click(first);
    // The press closed its tooltip; the keyboard arriving on the card opens it again.
    act(() => {
      first.blur();
      first.focus();
    });
    await screen.findByRole("tooltip");
    fireEvent.keyDown(first, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(first);
    expect(said()).toBe("Row 1 is spread out.");
    // The next Escape, with no tooltip open, stacks it.
    fireEvent.keyDown(first, { key: "Escape" });
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("the row's button names the row and its count, a single card in the singular, whatever the state", () => {
    measured.width = 50;
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(toggle("Row 2, 1 card").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle("Row 2, 1 card"));
    expect(toggle("Row 2, 1 card").getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: /^Spread out/ })).toBeNull();
  });

  it("says when a row is spread out, and goes quiet when it is stacked again", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(said()).toBe("Row 1 is spread out.");
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(said()).toBe("");
  });

  it("keeps the row's button, and the keyboard on it, while the row is spread out and a resize makes it fit", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    toggle("Row 1, 4 cards").focus();
    expect(said()).toBe("Row 1 is spread out.");
    measured.width = 5000;
    view.rerender(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    const button = toggle("Row 1, 4 cards");
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    // The row is drawn as any row that fits, and what was said about it is gone.
    expect(within(row(1)).getAllByRole("combobox")).toHaveLength(4);
    expect(said()).toBe("");
    // Rows that fit and were never spread have no button.
    expect(screen.queryByRole("button", { name: "Row 2, 1 card" })).toBeNull();
    // Escape from a card stacks it again: nothing to see, now it fits, and the button goes with the spread.
    fireEvent.keyDown(cardsIn(row(1))[0], { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Row 1, 4 cards" })).toBeNull();
  });

  it("pressing the button of a spread row that has since refit stacks it and keeps the keyboard in the row, on its first card", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    toggle("Row 1, 4 cards").focus();
    measured.width = 5000;
    view.rerender(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    const button = toggle("Row 1, 4 cards");
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    // The button goes with the spread, and the keyboard is on the row's first card, not the body.
    expect(screen.queryByRole("button", { name: "Row 1, 4 cards" })).toBeNull();
    expect(document.activeElement).toBe(cardsIn(row(1))[0]);
    expect(row(1).contains(document.activeElement)).toBe(true);
  });

  it("Escape in a spread row that has since refit stacks it and leaves the keyboard on the row's first card", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    measured.width = 5000;
    view.rerender(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    const [first, second] = cardsIn(row(1));
    second.focus();
    fireEvent.keyDown(second, { key: "Escape" });
    // The button goes with the spread, so the keyboard is on the first card, not the body.
    expect(screen.queryByRole("button", { name: "Row 1, 4 cards" })).toBeNull();
    expect(document.activeElement).toBe(first);
  });

  it("Alt+Arrow on a stacked card still hops it a row", () => {
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    const [first] = cardsIn(row(1));
    fireEvent.keyDown(first, { key: "ArrowDown", altKey: true });
    expect(h.onPlace).toHaveBeenCalledWith(expect.objectContaining({ id: "a0" }), 1);
  });

  it("a card moved with its picker into a stacked row gets the keyboard, since that row has no pickers", async () => {
    let copies = [...base.slice(0, 3).map((c, i) => line(`a${i}`, c, 0)), line("mover", base[3], 1)];
    const cards = base;
    measured.width = THREE;
    const h = handlers();
    h.onPlace = vi.fn(async (copy: Copy, to: number | null) => {
      copies = copies.map((c) => (c.id === copy.id ? { ...c, ...(to === null ? { slot: undefined } : { slot: to }) } : c));
      view.rerender(<Desk copies={copies} cards={cards} handlers={h} />);
      return copy.id;
    });
    const view = render(<Desk copies={copies} cards={cards} handlers={h} />);
    // Three cards fit: Row 1 has its pickers until the fourth arrives.
    expect(within(row(1)).getAllByRole("combobox")).toHaveLength(3);
    const pickerOf = within(row(2)).getByRole("combobox");
    await act(async () => {
      fireEvent.change(pickerOf, { target: { value: "0" } });
    });
    await waitFor(() => expect(document.activeElement?.getAttribute("data-box-copy")).toBe("mover"));
    expect(row(1).contains(document.activeElement)).toBe(true);
    expect(within(row(1)).queryByRole("combobox")).toBeNull();
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("a hunted card is focused without spreading its row", () => {
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} found="a2" />);
    expect(document.activeElement?.getAttribute("data-box-copy")).toBe("a2");
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("the cards in the strip on the table never stack", () => {
    measured.width = 100;
    const copies = base.map((c, i) => line(`u${i}`, c));
    render(<Desk copies={copies} cards={base} handlers={handlers()} />);
    const strip = screen.getByRole("group", { name: "Not sorted into a row yet" });
    expect(within(strip).getAllByRole("combobox")).toHaveLength(4);
    expect(within(strip).queryByRole("button", { name: TOGGLE })).toBeNull();
  });

  it("stacks again when the box changes", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    const moved = unsortedCopies.map((c) => ({ ...c, homeId: OTHER.id, homeName: OTHER.name }));
    view.rerender(<Desk box={OTHER} copies={moved} cards={unsortedCards} handlers={h} />);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    // And it does not come back when the first box does.
    view.rerender(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("stacks again when the box is sorted the other way", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies.slice(0, 4)} cards={base} handlers={h} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    view.rerender(<Desk copies={unsortedCopies.slice(0, 4)} cards={base} handlers={h} sorted />);
    const rows = screen.getAllByRole("button", { name: /^Row \d, \d+ cards?$/ });
    for (const r of rows) expect(r.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a stacked row in a box sorted by set", () => {
  // Sections (a divider run and the cards behind it, never split across rows), 5 units to the most:
  //   Set A, a1-a4 (5) | Blue Foil, f1, f2 (3) | Gold Foil, g (2) | Green Foil, g (2) | Red Foil, r (2) | Set B, b1-b3 (4)
  // dealt into 5 rows with the fullest as small as it can be, then the most even rows, then the front first:
  //   Row 1: Set A, a1-a4    Row 2: Blue Foil, f1, f2    Row 3: Gold Foil, g, Green Foil, g
  //   Row 4: Red Foil, r     Row 5: Set B, b1-b3.
  const cards = [...base, ...foil, ...extraFoils, ...hockey];
  const copies = cards.map((c, i) => line(`s${i}`, c, 0));
  const SET_A = "1996 Playoff Contenders";

  it("draws its dividers as buttons that name what they spread, inside a list item that keeps its label", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const press = within(row(1)).getByRole("button", { name: SET_A });
    expect(press.getAttribute("aria-expanded")).toBe("false");
    expect(press.closest("li")!.getAttribute("aria-label")).toBe(`Set divider: ${SET_A}`);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("a divider spreads only the cards behind it, and says so", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    // A press on the button itself focuses it too (Safari and macOS Firefox don't), so Escape finds it.
    expect(document.activeElement).toBe(within(row(3)).getByRole("button", { name: "Green Foil" }));
    const tiles = [...row(3).querySelectorAll("li")];
    expect(tiles.map((li) => (li.hasAttribute("data-spread") ? "spread" : li.hasAttribute("data-pile") ? "pile" : "?"))).toEqual([
      "pile",
      "pile",
      "spread",
      "spread",
    ]);
    expect(within(row(3)).getByRole("button", { name: "Green Foil" }).getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("1996 Playoff Contenders Green Foil is spread out.");
    // The cards in the pile are still stacked, and the other rows are untouched.
    expect(cardsIn(row(3))[0].getAttribute("tabindex")).toBe("-1");
    expect(cardsIn(row(3))[1].getAttribute("tabindex")).toBeNull();
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(2);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(row(1).querySelectorAll("li[data-spread]")).toHaveLength(0);
  });

  it("pressing an open section's divider stacks it again", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const press = () => within(row(3)).getByRole("button", { name: "Green Foil" });
    fireEvent.click(press());
    fireEvent.click(press());
    expect(press().getAttribute("aria-expanded")).toBe("false");
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(0);
  });

  it("a section is whole in its row: its divider spreads all of it, and the next row stays put", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(1)).getByRole("button", { name: SET_A }));
    // Row 1 is Set A and a1-a4, the whole section: all five spread; Row 2 is untouched, still in the pile.
    expect(row(1).querySelectorAll("li[data-spread]")).toHaveLength(5);
    expect(row(1).querySelectorAll("li[data-pile]")).toHaveLength(0);
    expect(row(2).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(row(2).querySelectorAll("li[data-pile]")).toHaveLength(3);
  });

  it("a divider in a stacked row spreads one section at a time", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(4)).getByRole("button", { name: "Red Foil" }));
    expect(row(4).querySelectorAll("li[data-spread]")).toHaveLength(2);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(row(4).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(2);
  });

  it("every divider in a stacked row spreads only its own section, and leaves the rest of that row in the pile", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    for (const [n, names, spreadTiles, pileTiles] of [
      [1, [SET_A], 5, 0],
      [2, ["Blue Foil"], 3, 0],
      [3, ["Gold Foil", "Green Foil"], 2, 2],
      [4, ["Red Foil"], 2, 0],
      [5, ["1996-97 Upper Deck"], 4, 0],
    ] as const) {
      for (const name of names) {
        fireEvent.click(within(row(n)).getByRole("button", { name }));
        const open = [...row(n).querySelectorAll("ul button[aria-expanded=true]")].map((b) => b.getAttribute("aria-label"));
        expect(open).toEqual([name]);
        expect(row(n).querySelectorAll("li[data-spread]")).toHaveLength(spreadTiles);
        expect(row(n).querySelectorAll("li[data-pile]")).toHaveLength(pileTiles);
        // The row's own button is true only for the whole row.
        expect(row(n).querySelector("button[aria-controls]")!.getAttribute("aria-expanded")).toBe("false");
      }
    }
  });

  it("a press anywhere on a divider's card (its padding, its tab) spreads that section, never the whole row", () => {
    // The card's padding and its tab stand outside the button, so a press there lands on the list item: it used
    // to fall through to the row's own press, which spread the whole row instead of this divider's section.
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const card = () => within(row(3)).getByRole("button", { name: "Green Foil" }).closest("li")!;
    fireEvent.click(card());
    expect(row(3).querySelector("button[aria-controls]")!.getAttribute("aria-expanded")).toBe("false");
    expect(within(row(3)).getByRole("button", { name: "Green Foil" }).getAttribute("aria-expanded")).toBe("true");
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(2);
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(2);
    expect(said()).toBe("1996 Playoff Contenders Green Foil is spread out.");
    // The keyboard is on the divider's button (Escape works from there), and pressing the card again stacks it.
    expect(document.activeElement).toBe(within(row(3)).getByRole("button", { name: "Green Foil" }));
    fireEvent.click(card());
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(0);
  });

  it("the row's column spreads the whole row from stacked and from a spread section, and stacks it from spread", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const column = () => toggle("Row 3, 2 cards");
    const spreadTiles = () => row(3).querySelectorAll("li[data-spread]").length;
    // A row spread whole is drawn as a row that fits: no pile, no stacked list.
    const stacked = () => row(3).querySelector("ul")!.classList.contains("nb-box-cards--stacked");
    // Stacked -> the whole row, aria-expanded true.
    fireEvent.click(column());
    expect(column().getAttribute("aria-expanded")).toBe("true");
    expect(stacked()).toBe(false);
    expect(said()).toBe("Row 3 is spread out.");
    // The whole row -> stacked again.
    fireEvent.click(column());
    expect(column().getAttribute("aria-expanded")).toBe("false");
    expect(stacked()).toBe(true);
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(4);
    // A section open -> the whole row (aria-expanded was false: only the whole row is true).
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(column().getAttribute("aria-expanded")).toBe("false");
    expect(spreadTiles()).toBe(2);
    fireEvent.click(column());
    expect(column().getAttribute("aria-expanded")).toBe("true");
    expect(stacked()).toBe(false);
    expect(said()).toBe("Row 3 is spread out.");
    // And once more, stacked.
    fireEvent.click(column());
    expect(stacked()).toBe(true);
    expect(spreadTiles()).toBe(0);
    expect(said()).toBe("");
  });

  it("the kraft between a stacked row's tiles spreads the whole row, also while a section is open", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    fireEvent.click(row(3).querySelector("ul")!);
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("true");
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(0);
  });

  it("a piled card pressed spreads only its section, as its divider does, and the next press on it opens it", () => {
    const h = handlers();
    render(<Desk copies={copies} cards={cards} handlers={h} sorted />);
    // Row 3 is [Gold Foil, g, Green Foil, g]: the second card is in Green Foil's section.
    const green = cardsIn(row(3))[1];
    fireEvent.click(green);
    expect(h.onOpen).not.toHaveBeenCalled();
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("false");
    expect(within(row(3)).getByRole("button", { name: "Green Foil" }).getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("1996 Playoff Contenders Green Foil is spread out.");
    expect(document.activeElement).toBe(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(2);
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(2);
    // Now spread, the card opens its drawer.
    fireEvent.click(green);
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    expect(h.onOpen).toHaveBeenCalledWith(extraFoils[1], expect.objectContaining({ id: "s7" }));
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(2);
  });

  it("a piled card pressed while another section is open spreads its own section instead", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    // The first card is Gold Foil's, still in the pile.
    fireEvent.click(cardsIn(row(3))[0]);
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("false");
    expect(within(row(3)).getByRole("button", { name: "Gold Foil" }).getAttribute("aria-expanded")).toBe("true");
    expect(within(row(3)).getByRole("button", { name: "Green Foil" }).getAttribute("aria-expanded")).toBe("false");
    expect(said()).toBe("1996 Playoff Contenders Gold Foil is spread out.");
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(2);
  });

  it("Escape stacks an open section and puts the keyboard back on that divider's button", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const press = () => within(row(3)).getByRole("button", { name: "Green Foil" });
    fireEvent.click(press());
    // The keyboard is in the section, on one of its cards, not on the divider.
    const inside = cardsIn(row(3))[1];
    inside.focus();
    fireEvent.keyDown(inside, { key: "Escape" });
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(press().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(press());
    expect(said()).toBe("");
  });

  it("a section spread in a row that a resize then fits is stacked again: no button for it, the keyboard on the row's first card", () => {
    const h = handlers();
    const view = render(<Desk copies={copies} cards={cards} handlers={h} sorted />);
    const press = within(row(3)).getByRole("button", { name: "Green Foil" });
    fireEvent.click(press);
    press.focus();
    expect(said()).toBe("1996 Playoff Contenders Green Foil is spread out.");
    measured.width = 5000;
    view.rerender(<Desk copies={copies} cards={cards} handlers={h} sorted />);
    // Nothing is spread out: no row button that spreads with no visible change, no divider button, no stale status.
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    expect(within(row(3)).queryByRole("button", { name: "Green Foil" })).toBeNull();
    expect(said()).toBe("");
    expect(document.activeElement).toBe(cardsIn(row(3))[0]);
    // Narrow again: the row is stacked, with its section no longer spread.
    measured.width = NARROW;
    view.rerender(<Desk copies={copies} cards={cards} handlers={h} sorted />);
    expect(within(row(3)).getByRole("button", { name: "Green Foil" }).getAttribute("aria-expanded")).toBe("false");
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(0);
  });

  it("a section spread in a row that a resize fits, with the keyboard on the row's button, keeps it in the row", () => {
    const h = handlers();
    const view = render(<Desk copies={copies} cards={cards} handlers={h} sorted />);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    within(row(3)).getByRole("button", { name: TOGGLE }).focus();
    measured.width = 5000;
    view.rerender(<Desk copies={copies} cards={cards} handlers={h} sorted />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    expect(document.activeElement).toBe(cardsIn(row(3))[0]);
  });

  it("whenever a stacked row's dividers are narrower than 24px, the row's button is there", () => {
    const view = render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    let narrow = 0;
    for (let width = 20; width <= 400; width += 5) {
      measured.width = width;
      view.rerender(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
      for (let n = 1; n <= 5; n++) {
        const edge = parseFloat(row(n).querySelector("ul")?.style.getPropertyValue("--edge") ?? "");
        if (!(edge < 24)) continue;
        narrow += 1;
        expect(within(row(n)).getAllByRole("button", { name: TOGGLE }), `Row ${n} at ${width}px`).toHaveLength(1);
      }
    }
    expect(narrow).toBeGreaterThan(0);
  });

  it("an open section wraps and grows in place, and a stacked row's list carries the front cards' width", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const list = (n: number) => row(n).querySelector("ul")!;
    expect(list(3).classList.contains("nb-box-cards--wrap")).toBe(false);
    expect(list(3).style.getPropertyValue("--head")).toMatch(/^\d+(\.\d+)?px$/);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(list(3).classList.contains("nb-box-cards--wrap")).toBe(true);
    expect(list(3).classList.contains("nb-box-cards--stacked")).toBe(true);
    // Only the row with the open section wraps.
    expect(list(1).classList.contains("nb-box-cards--wrap")).toBe(false);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(list(3).classList.contains("nb-box-cards--wrap")).toBe(false);
  });

  it("dividers go sideways only once they are narrower than SIDEWAYS_AT", () => {
    // Row 3 is [Gold Foil, g, Green Foil, g]: each of the two dividers is half of what is left of the width after the padding and two 3px strips.
    const view = render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const list = () => row(3).querySelector("ul")!;
    const at = (edge: number) => {
      measured.width = 20 + 6 + 2 * edge;
      view.rerender(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    };
    at(SIDEWAYS_AT - 1);
    expect(list().classList.contains("nb-box-cards--edge")).toBe(true);
    expect(list().classList.contains("nb-box-cards--sideways")).toBe(true);
    // At SIDEWAYS_AT and above the name still wraps across the strip.
    at(SIDEWAYS_AT);
    expect(list().classList.contains("nb-box-cards--edge")).toBe(true);
    expect(list().classList.contains("nb-box-cards--sideways")).toBe(false);
    expect(list().style.getPropertyValue("--edge")).toBe(`${SIDEWAYS_AT}px`);
    // At 200px the dividers stay whole cards and the front cards give: edge-on, the name still read across.
    measured.width = 200;
    view.rerender(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    expect(list().classList.contains("nb-box-cards--edge")).toBe(true);
    expect(list().classList.contains("nb-box-cards--sideways")).toBe(false);
    expect(list().style.getPropertyValue("--edge")).toBe("72px");
  });

  it("dividers of a run: pressing the first spreads the cards after the run, the second leaves the first in the pile", () => {
    // Only parallels: Set A's divider and Blue Foil's travel together with the first card.
    const only = foil.map((c, i) => line(`p${i}`, c, 0));
    render(<Desk copies={only} cards={foil} handlers={handlers()} sorted />);
    // Tiles [Set A, Blue Foil, f1, f2]: one section, so Row 1 holds the run and both cards.
    const spreadCount = () => row(1).querySelectorAll("li[data-spread]").length;
    fireEvent.click(within(row(1)).getByRole("button", { name: SET_A }));
    expect(spreadCount()).toBe(4);
    fireEvent.click(within(row(1)).getByRole("button", { name: "Blue Foil" }));
    expect(spreadCount()).toBe(3);
    expect(row(1).querySelectorAll("li[data-pile]")).toHaveLength(1);
  });

  it("a card of which only a hairline shows is drawn as a plain edge, not a whole card, and stays a named, focusable-by-script tile (NEO-815)", () => {
    // Four cards in a row far narrower than they: each steps under the one in front by less than the least edge.
    measured.width = 90;
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const tiles = cardsIn(row(1));
    expect(tiles).toHaveLength(4);
    const edges = tiles.map((t) => t.querySelector(".nb-box-edge") !== null);
    // The front card stays whole; the three behind it are edges.
    expect(edges).toEqual([false, true, true, true]);
    for (const t of tiles) expect(t.getAttribute("aria-label")).toBeTruthy();
    // A card at the front of a row that fits is never an edge.
    measured.width = 5000;
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(document.querySelectorAll(".nb-box-edge").length).toBe(3);
  });

  it("a pile is drawn as edges from its first paint when the lines the box has yet to read could make it so (NEO-815)", () => {
    // Four cards step by 19px here, whole faces: nothing but these four lines in the box.
    measured.width = 150;
    const settled = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} box={{ ...BOX, count: { copies: 5, lines: 5 } }} />);
    expect(settled.container.querySelectorAll(".nb-box-edge")).toHaveLength(0);
    settled.unmount();
    // The box holds sixty more lines, any of which could land in this row: the pile would be hairlines by the last page,
    // so it is never drawn whole and then swapped.
    const loading = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} box={{ ...BOX, count: { copies: 65, lines: 65 } }} reading />);
    const edges = cardsIn(row(1)).map((t) => t.querySelector(".nb-box-edge") !== null);
    expect(edges).toEqual([false, true, true, true]);
    // The row is still drawn as it is now: the unread lines change what a card is drawn as, never where it stands.
    expect(row(1).querySelector("ul")!.style.getPropertyValue("--step")).toBe("19.33px");
    loading.unmount();
  });

  it("once the read is complete a stored count above the lines loaded plans nothing: a row that fits draws whole faces (NEO-815)", () => {
    measured.width = 150;
    // The count says sixty more lines, but the read has finished (no page on its way, no Dig deeper): they never come.
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} box={{ ...BOX, count: { copies: 65, lines: 65 } }} />);
    expect(row(1).querySelectorAll(".nb-box-edge")).toHaveLength(0);
    expect(cardsIn(row(1)).map((t) => t.querySelector(".nb-box-edge") !== null)).toEqual([false, false, false, false]);
  });

  it("a pile whose cards step by under two pixels is dense: one texture of seams on the list, not a seam per card (NEO-815)", () => {
    const dense = () => row(1).querySelector("ul")!.classList.contains("nb-box-cards--dense");
    // 19px a card: whole faces, no texture.
    measured.width = 150;
    const a = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(dense()).toBe(false);
    a.unmount();
    // 2.33px a card: edges with a seam of their own each.
    measured.width = 99;
    const b = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(row(1).querySelectorAll(".nb-box-edge")).toHaveLength(3);
    expect(dense()).toBe(false);
    b.unmount();
    // Under 2px a card: the texture, and the tiles stay the same tiles.
    measured.width = 94;
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(dense()).toBe(true);
    expect(row(1).querySelectorAll(".nb-box-edge")).toHaveLength(3);
    expect(cardsIn(row(1))).toHaveLength(4);
  });

  it("a focused card, and the card a hunt found, is drawn whole even when only its hairline shows (NEO-815)", () => {
    measured.width = 90;
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const tile = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`[data-box-copy="${id}"]`)!;
    const isEdge = (root: HTMLElement, id: string) => tile(root, id).querySelector(".nb-box-edge") !== null;
    const edgeIds = ["a0", "a1", "a2", "a3"].filter((id) => isEdge(view.container, id));
    expect(edgeIds).toHaveLength(3);
    const [first, second, third] = edgeIds;
    act(() => tile(view.container, first).focus());
    expect(isEdge(view.container, first)).toBe(false);
    expect(isEdge(view.container, second)).toBe(true);
    act(() => tile(view.container, first).blur());
    expect(isEdge(view.container, first)).toBe(true);
    view.unmount();
    // The found card is whole as soon as it is drawn; the cards beside it stay edges.
    const found = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} found={third} />);
    expect(isEdge(found.container, third)).toBe(false);
    expect(isEdge(found.container, first)).toBe(true);
  });

  it("a row that fits keeps plain dividers", () => {
    measured.width = 5000;
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    expect(screen.queryByRole("button", { name: SET_A })).toBeNull();
    expect(screen.getByRole("listitem", { name: `Set divider: ${SET_A}` }).textContent).toBe(SET_A);
  });
});

// The stylesheet as text: ?raw on a .css comes back empty under the test CSS handling.
const boxCss = readFileSync(join(__dirname, "box.css"), "utf8");

describe("the edge of a buried card (NEO-815)", () => {
  const token = (name: string) => boxCss.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"))![1];
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it("draws its seams at 3:1 or more against the row's kraft, and the stock lighter than the kraft", () => {
    // The row's floor is --kraft-well, darkened by up to 8% black at its bottom.
    const well = token("--kraft-well");
    const darkest = `#${[1, 3, 5].map((i) => Math.round(parseInt(well.slice(i, i + 2), 16) * (1 - 0.08 * 0.3)).toString(16).padStart(2, "0")).join("")}`;
    expect(contrast(token("--kraft-seam"), darkest)).toBeGreaterThanOrEqual(3);
    expect(contrast(token("--kraft-stock"), token("--kraft-seam"))).toBeGreaterThanOrEqual(4.5);
  });

  it("is a seam down each strip, and one texture on the list once a card is under SEAM_AT wide", () => {
    expect(boxCss).toMatch(/\.nb-box-edge \{[^}]*box-shadow: inset -1px 0 0 var\(--kraft-seam\)/);
    const dense = boxCss.match(/\.nb-box-cards--dense:not\(\.nb-box-cards--wrap\) \{([^}]*)\}/)![1];
    expect(dense).toContain("repeating-linear-gradient");
    // An edge draws nothing of its own there: the list's texture shows through it.
    expect(boxCss).toMatch(/\.nb-box-cards--dense:not\(\.nb-box-cards--wrap\) \.nb-box-edge \{[^}]*background: none/);
  });
});

describe("a stacked row, what the first audit left open", () => {
  const sortedCards = [...base, ...foil, ...extraFoils, ...hockey];
  const sortedCopies = sortedCards.map((c, i) => line(`s${i}`, c, 0));

  it("refits when the measured width grows, with no stale button on a row that was never spread", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    expect(screen.getByRole("button", { name: "Row 1, 4 cards" })).toBeTruthy();
    measured.width = 5000;
    view.rerender(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    expect(within(row(1)).getAllByRole("combobox")).toHaveLength(4);
    expect(cardsIn(row(1))[0].getAttribute("tabindex")).toBeNull();
  });

  it("the row's aria-controls names a list that exists, and aria-expanded flips with each press", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const button = () => toggle("Row 1, 4 cards");
    const target = document.getElementById(button().getAttribute("aria-controls")!);
    expect(target).not.toBeNull();
    expect(target!.tagName).toBe("UL");
    expect(row(1).contains(target)).toBe(true);
    fireEvent.click(button());
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(button().getAttribute("aria-controls")!)).toBe(target);
    fireEvent.click(button());
    expect(button().getAttribute("aria-expanded")).toBe("false");
  });

  it("in a box sorted by set, the row button and the divider button each flip aria-expanded on their own", () => {
    render(<Desk copies={sortedCopies} cards={sortedCards} handlers={handlers()} sorted />);
    const rowButton = () => toggle("Row 3, 2 cards");
    expect(document.getElementById(rowButton().getAttribute("aria-controls")!)).not.toBeNull();
    const divider = () => within(row(3)).getByRole("button", { name: "Green Foil" });
    fireEvent.click(divider());
    expect(divider().getAttribute("aria-expanded")).toBe("true");
    expect(rowButton().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(rowButton());
    expect(rowButton().getAttribute("aria-expanded")).toBe("true");
    // A row spread whole is drawn open: its dividers are plain again, with nothing left to press.
    expect(within(row(3)).queryByRole("button", { name: "Green Foil" })).toBeNull();
    fireEvent.click(rowButton());
    expect(rowButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("says exactly 'Row 3 is spread out.' for a row, '<set> is spread out.' for a set's divider and '<set> <variant> is spread out.' for a variant's", () => {
    render(<Desk copies={sortedCopies} cards={sortedCards} handlers={handlers()} sorted />);
    fireEvent.click(toggle("Row 3, 2 cards"));
    expect(said()).toBe("Row 3 is spread out.");
    fireEvent.click(toggle("Row 3, 2 cards"));
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(said()).toBe("1996 Playoff Contenders Green Foil is spread out.");
    fireEvent.click(within(row(5)).getByRole("button", { name: "1996-97 Upper Deck" }));
    expect(said()).toBe("1996-97 Upper Deck is spread out.");
  });

  it("a card moved into a stacked row by Alt+Arrow leaves that row stacked", () => {
    // The drop onto a row is dnd-kit's pointer sensor (jsdom has no layout to hit-test), so the reachable
    // path into onPlace is the keyboard hop: it must not spread the destination.
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.keyDown(cardsIn(row(2))[0], { key: "ArrowUp", altKey: true });
    expect(h.onPlace).toHaveBeenCalled();
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(said()).toBe("");
  });

  it("the card the hunt landed on carries the hook the stylesheet lifts to the top of the pile", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} found="a1" />);
    const found = cardsIn(row(1)).find((el) => el.getAttribute("data-box-copy") === "a1")!;
    expect(found.querySelector('[data-found="true"]') ?? found.closest('[data-found="true"]') ?? found.matches('[data-found="true"]')).toBeTruthy();
    expect(cardsIn(row(1)).filter((el) => el.matches('[data-found="true"]') || el.querySelector('[data-found="true"]'))).toHaveLength(1);
    // The tiles carry their own --z, the front on top, and the rule that lifts the found or focused one above all of them.
    const zs = [...row(1).querySelectorAll<HTMLElement>("ul > li")].map((li) => Number(li.style.getPropertyValue("--z")));
    expect(zs).toEqual([4, 3, 2, 1]);
    expect(Math.max(...zs)).toBeLessThan(1000);
    expect(boxCss).toMatch(/\.nb-box-cards--stacked > li:focus-within,\s*\.nb-box-cards--stacked > li:has\(\[data-found="true"\]\)\s*\{\s*z-index: 1000;/);
  });

  it("stays spread out when the card drawer opens and closes: the parent re-renders around it", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(cardsIn(row(1))[0]);
    fireEvent.click(cardsIn(row(1))[0]);
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    // The drawer opens over the desk (the parent re-renders with fresh arrays), then closes.
    view.rerender(<Desk copies={[...unsortedCopies]} cards={[...unsortedCards]} handlers={h} />);
    view.rerender(<Desk copies={[...unsortedCopies]} cards={[...unsortedCards]} handlers={h} />);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Row 1 is spread out.");
  });
});

describe("dragging a card", () => {
  it("a stacked card is not dragged, and a spread one is", async () => {
    const onDragStart = vi.fn();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} onDragStart={onDragStart} />);
    const drag = (el: HTMLElement) => {
      fireEvent.mouseDown(el, { button: 0, clientX: 10, clientY: 10 });
      fireEvent.mouseMove(document, { clientX: 40, clientY: 40 });
      fireEvent.mouseUp(document);
    };
    const [first] = cardsIn(row(1));
    drag(first);
    expect(onDragStart).not.toHaveBeenCalled();
    // The press that did not start a drag may have spread the row; either way a spread card drags.
    drag(cardsIn(row(2))[0]);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    // dnd-kit swallows the click that ends a drag (a capture listener it removes on a timer), so
    // a click in a later test would lose its first press. Wait for the actual release, not a guess:
    // a click that reaches a bubble listener on the body has not been swallowed.
    let reached = false;
    const probe = () => {
      reached = true;
    };
    document.body.addEventListener("click", probe);
    try {
      await waitFor(
        () => {
          fireEvent.click(document.body);
          expect(reached).toBe(true);
        },
        { timeout: 2000, interval: 10 },
      );
    } finally {
      document.body.removeEventListener("click", probe);
    }
  });
});

describe("the kraft of a row spread whole", () => {
  const list = (n: number) => row(n).querySelector("ul")!;
  const sortedCopies = base.map((c, i) => line(`s${i}`, c, 0));
  const sortedCards = base;

  it("a press on it leaves an unsorted row spread", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(list(1));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Row 1 is spread out.");
    expect(list(1).classList.contains("nb-box-cards--press")).toBe(false);
  });

  it("a press on it stacks a row of a box sorted by set and puts the keyboard on the row's button, as Escape does", () => {
    render(<Desk copies={sortedCopies} cards={sortedCards} handlers={handlers()} sorted />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(list(1).classList.contains("nb-box-cards--press")).toBe(true);
    fireEvent.click(list(1));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle("Row 1, 4 cards"));
  });

  it("a press on a card there opens its drawer and leaves the row spread", () => {
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    const [first] = cardsIn(row(1));
    fireEvent.click(first);
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Row 1 is spread out.");
  });

  it("a press on a divider there leaves the row spread", () => {
    render(<Desk copies={sortedCopies} cards={sortedCards} handlers={handlers()} sorted />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    fireEvent.click(row(1).querySelector("li[aria-label^='Set divider']")!);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("a press on a row picker in an unsorted spread row does not stack it", () => {
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    const [picker] = within(row(1)).getAllByRole("combobox");
    fireEvent.click(picker);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    fireEvent.change(picker, { target: { value: "2" } });
    expect(h.onPlace).toHaveBeenCalledTimes(1);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("the click that ends a drag in an unsorted spread row does not stack it", async () => {
    const onDragStart = vi.fn();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} onDragStart={onDragStart} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    const [first] = cardsIn(row(1));
    fireEvent.mouseDown(first, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 40, clientY: 40 });
    fireEvent.mouseUp(document);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    // The click a browser sends when a drag ends over the list itself: dnd-kit swallows it.
    fireEvent.click(list(1));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    // Wait for dnd-kit to let go of clicks, so a later test's first press is not lost.
    let reached = false;
    const probe = () => {
      reached = true;
    };
    document.body.addEventListener("click", probe);
    try {
      await waitFor(
        () => {
          fireEvent.click(document.body);
          expect(reached).toBe(true);
        },
        { timeout: 2000, interval: 10 },
      );
    } finally {
      document.body.removeEventListener("click", probe);
    }
  });
});
