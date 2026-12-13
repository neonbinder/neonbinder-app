import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DndContext, MouseSensor, useSensor, useSensors, type DragStartEvent } from "@dnd-kit/core";
import { Theme } from "@radix-ui/themes";
import { demoCard } from "../data/demoStore";
import type { Card, Container, Copy } from "../data/types";
import BoxDesk from "./BoxDesk";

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
}: {
  box?: Container;
  copies: Copy[];
  cards: Card[];
  sorted?: boolean;
  found?: string | null;
  handlers: Handlers;
  onDragStart?: (e: DragStartEvent) => void;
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
    const button = toggle("Spread out Row 1, 4 cards");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(row(1).querySelector("ul")!.id);
    const stacked = cardsIn(row(1));
    expect(stacked).toHaveLength(4);
    for (const el of stacked) {
      expect(el.getAttribute("tabindex")).toBe("-1");
      expect(el.getAttribute("aria-expanded")).toBe("false");
      expect(el.hasAttribute("aria-haspopup")).toBe(false);
    }
    expect(within(row(1)).queryByRole("combobox")).toBeNull();
    // Each is in the accessible tree under its own name.
    expect(within(row(1)).getAllByRole("button", { name: /Playoff Contenders/ })).toHaveLength(4);
  });

  it("a row that fits keeps its quiet column, its tab order and its pickers", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(screen.queryByRole("button", { name: /Spread out Row 2/ })).toBeNull();
    const [only] = cardsIn(row(2));
    expect(only.getAttribute("tabindex")).toBeNull();
    expect(only.getAttribute("aria-haspopup")).toBe("dialog");
    expect(within(row(2)).getByRole("combobox")).toBeTruthy();
  });

  it("when every row fits, or the width is not known, draws no buttons at all", () => {
    measured.width = 5000;
    const { unmount } = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(screen.queryByRole("button", { name: /^Spread out/ })).toBeNull();
    unmount();
    measured.width = 0;
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    expect(screen.queryByRole("button", { name: /^Spread out/ })).toBeNull();
    expect(within(row(1)).getAllByRole("combobox")).toHaveLength(4);
  });

  it("the first press on a card spreads the row and keeps the keyboard on it, without opening it; the second opens it", () => {
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    const [first] = cardsIn(row(1));
    fireEvent.click(first);
    expect(h.onOpen).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Row 1 is spread out.");
    // The row is what it always was: tab order, popup, pickers.
    expect(first.getAttribute("tabindex")).toBeNull();
    expect(first.getAttribute("aria-haspopup")).toBe("dialog");
    expect(within(row(1)).getAllByRole("combobox")).toHaveLength(4);
    fireEvent.click(first);
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    expect(h.onOpen).toHaveBeenCalledWith(base[0], expect.objectContaining({ id: "a0" }));
  });

  it("the row's button spreads it, and pressing it again stacks it", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    fireEvent.click(toggle("Spread out Row 1, 4 cards"));
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle("Spread out Row 1, 4 cards"));
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(cardsIn(row(1))[0].getAttribute("tabindex")).toBe("-1");
  });

  it("the kraft between a stacked row's cards spreads it too", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    fireEvent.click(row(1).querySelector("ul")!);
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("only one row is spread out at a time", () => {
    const copies = [...base.map((c, i) => line(`a${i}`, c, 0)), ...hockey.concat(pick("1996-97-upper-deck-hockey:base:4")).map((c, i) => line(`h${i}`, c, 1))];
    const cards = [...base, ...hockey, pick("1996-97-upper-deck-hockey:base:4")];
    render(<Desk copies={copies} cards={cards} handlers={handlers()} />);
    fireEvent.click(toggle("Spread out Row 1, 4 cards"));
    fireEvent.click(toggle("Spread out Row 2, 4 cards"));
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("Spread out Row 2, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("Escape stacks the open row again and puts the keyboard on its button", () => {
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={handlers()} />);
    const [first] = cardsIn(row(1));
    fireEvent.click(first);
    fireEvent.keyDown(first, { key: "Escape" });
    const button = toggle("Spread out Row 1, 4 cards");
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
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("a hunted card is focused without spreading its row", () => {
    const h = handlers();
    render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} found="a2" />);
    expect(document.activeElement?.getAttribute("data-box-copy")).toBe("a2");
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("the cards in the strip on the table never stack", () => {
    measured.width = 100;
    const copies = base.map((c, i) => line(`u${i}`, c));
    render(<Desk copies={copies} cards={base} handlers={handlers()} />);
    const strip = screen.getByRole("group", { name: "Not sorted into a row yet" });
    expect(within(strip).getAllByRole("combobox")).toHaveLength(4);
    expect(within(strip).queryByRole("button", { name: /^Spread out/ })).toBeNull();
  });

  it("stacks again when the box changes", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    fireEvent.click(toggle("Spread out Row 1, 4 cards"));
    const moved = unsortedCopies.map((c) => ({ ...c, homeId: OTHER.id, homeName: OTHER.name }));
    view.rerender(<Desk box={OTHER} copies={moved} cards={unsortedCards} handlers={h} />);
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    // And it does not come back when the first box does.
    view.rerender(<Desk copies={unsortedCopies} cards={unsortedCards} handlers={h} />);
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("stacks again when the box is sorted the other way", () => {
    const h = handlers();
    const view = render(<Desk copies={unsortedCopies.slice(0, 4)} cards={base} handlers={h} />);
    fireEvent.click(toggle("Spread out Row 1, 4 cards"));
    expect(toggle("Spread out Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    view.rerender(<Desk copies={unsortedCopies.slice(0, 4)} cards={base} handlers={h} sorted />);
    const rows = screen.getAllByRole("button", { name: /^Spread out Row \d/ });
    for (const r of rows) expect(r.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a stacked row in a box sorted by set", () => {
  // Tiles: [Set A, a1, a2, a3, a4, Blue Foil, f1, f2, Set B, b1, b2, b3] dealt three units to a row:
  //   Row 1: Set A, a1, a2      Row 2: a3, a4, Blue Foil, f1      Row 3: f2, Set B, b1      Row 4: b2, b3.
  const cards = [...base, ...foil, ...hockey];
  const copies = cards.map((c, i) => line(`s${i}`, c, 0));
  const SET_A = "1996 Playoff Contenders";

  it("draws its dividers as buttons that name what they spread, inside a list item that keeps its label", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const press = within(row(1)).getByRole("button", { name: `Spread out ${SET_A}` });
    expect(press.getAttribute("aria-expanded")).toBe("false");
    expect(press.closest("li")!.getAttribute("aria-label")).toBe(`Set divider: ${SET_A}`);
    expect(toggle("Spread out Row 1, 2 cards").getAttribute("aria-expanded")).toBe("false");
  });

  it("a divider spreads only the cards behind it, and says so", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(2)).getByRole("button", { name: "Spread out Blue Foil" }));
    const tiles = [...row(2).querySelectorAll("li")];
    expect(tiles.map((li) => (li.hasAttribute("data-spread") ? "spread" : li.hasAttribute("data-pile") ? "pile" : "?"))).toEqual([
      "pile",
      "pile",
      "spread",
      "spread",
    ]);
    expect(within(row(2)).getByRole("button", { name: "Spread out Blue Foil" }).getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Blue Foil is spread out.");
    // The cards in the pile are still stacked, and the other rows are untouched.
    expect(cardsIn(row(2))[0].getAttribute("tabindex")).toBe("-1");
    expect(cardsIn(row(2))[2].getAttribute("tabindex")).toBeNull();
    expect(toggle("Spread out Row 1, 2 cards").getAttribute("aria-expanded")).toBe("false");
    expect(row(1).querySelectorAll("li[data-spread]")).toHaveLength(0);
  });

  it("pressing an open section's divider stacks it again", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const press = () => within(row(2)).getByRole("button", { name: "Spread out Blue Foil" });
    fireEvent.click(press());
    fireEvent.click(press());
    expect(press().getAttribute("aria-expanded")).toBe("false");
    expect(row(2).querySelectorAll("li[data-spread]")).toHaveLength(0);
  });

  it("a section stops at the row's end: the cards of the next row stay put", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(1)).getByRole("button", { name: `Spread out ${SET_A}` }));
    // Row 1 is Set A, a1, a2: all three spread; Row 2 starts with a3 and a4 of the same set, still in the pile.
    expect(row(1).querySelectorAll("li[data-spread]")).toHaveLength(3);
    expect(row(2).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(row(2).querySelectorAll("li[data-pile]")).toHaveLength(4);
  });

  it("a divider in a stacked row spreads one section at a time", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(3)).getByRole("button", { name: `Spread out 1996-97 Upper Deck` }));
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(2);
    fireEvent.click(within(row(2)).getByRole("button", { name: "Spread out Blue Foil" }));
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(row(2).querySelectorAll("li[data-spread]")).toHaveLength(2);
  });

  it("a card pressed in a row whose section is open spreads the whole row", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    fireEvent.click(within(row(2)).getByRole("button", { name: "Spread out Blue Foil" }));
    fireEvent.click(cardsIn(row(2))[0]);
    expect(toggle("Spread out Row 2, 3 cards").getAttribute("aria-expanded")).toBe("true");
    expect(row(2).querySelectorAll("li[data-pile]")).toHaveLength(0);
    expect(said()).toBe("Row 2 is spread out.");
  });

  it("Escape stacks an open section and puts the keyboard on the row's button", () => {
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    const press = within(row(2)).getByRole("button", { name: "Spread out Blue Foil" });
    fireEvent.click(press);
    fireEvent.keyDown(press, { key: "Escape" });
    expect(row(2).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(document.activeElement).toBe(toggle("Spread out Row 2, 3 cards"));
  });

  it("dividers of a run: pressing the first spreads the cards after the run, the second leaves the first in the pile", () => {
    // Only parallels: Set A's divider and Blue Foil's travel together with the first card.
    const only = foil.map((c, i) => line(`p${i}`, c, 0));
    render(<Desk copies={only} cards={foil} handlers={handlers()} sorted />);
    // Tiles [Set A, Blue Foil, f1 | f2]: Row 1 holds the run and f1.
    const spreadCount = () => row(1).querySelectorAll("li[data-spread]").length;
    fireEvent.click(within(row(1)).getByRole("button", { name: `Spread out ${SET_A}` }));
    expect(spreadCount()).toBe(3);
    fireEvent.click(within(row(1)).getByRole("button", { name: "Spread out Blue Foil" }));
    expect(spreadCount()).toBe(2);
    expect(row(1).querySelectorAll("li[data-pile]")).toHaveLength(1);
  });

  it("a row that fits keeps plain dividers", () => {
    measured.width = 5000;
    render(<Desk copies={copies} cards={cards} handlers={handlers()} sorted />);
    expect(screen.queryByRole("button", { name: /^Spread out/ })).toBeNull();
    expect(screen.getByRole("listitem", { name: `Set divider: ${SET_A}` }).textContent).toBe(SET_A);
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
    // dnd-kit swallows the click that ends a drag, for a tick: let it go before the next test.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  });
});
