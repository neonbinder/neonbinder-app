import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { demoCard } from "../data/demoStore";
import type { Card, Container, Copy } from "../data/types";
import { ReadOnlyBoxDesk } from "./BoxDesk";

/**
 * NEO-805 (on NEO-804's public box) — a visitor's box row stacks exactly as the
 * owner's does: a row that does not fit piles its cards, the row's column and a
 * press on the pile spread it, a divider (or a piled card in a box sorted by
 * set) spreads only its section, the second press on a card opens it, and
 * Escape stacks again. The measured width is mocked: happy-dom has no layout.
 * The owner's own behaviour is pinned in BoxDesk.stack.test.tsx.
 */

const measured = vi.hoisted(() => ({ width: 0 }));
vi.mock("./useRowWidth", () => ({ useRowWidth: () => measured.width }));

const BOX: Pick<Container, "name"> = { name: "Show box" };
const pick = (id: string) => demoCard(id)!;
const base = [1, 2, 3, 4].map((n) => pick(`1996-playoff-contenders:base:${n}`));
const foil = [1, 2].map((n) => pick(`1996-playoff-contenders:blue-foil:${n}`));
const hockey = [1, 2, 3].map((n) => pick(`1996-97-upper-deck-hockey:base:${n}`));
/** More Playoff Contenders parallels, one card each, so a box has more sections than rows. */
const extraFoils = ["Gold", "Green", "Red"].map((colour, i): Card => {
  const [first] = foil;
  const variant = { ...first.variant, id: `${first.variant.id}:${colour}`, name: `${colour} Foil` };
  return { ...first, id: `${first.id}:${colour}`, variant, cardNumber: String(10 + i) };
});
const byId = (cards: Card[]) => new Map(cards.map((c) => [c.id, c]));

const line = (id: string, card: Card, slot?: number): Copy => ({
  id,
  cardId: card.id,
  variantId: card.variant.id,
  setId: card.set.id,
  homeId: "box1",
  homeKind: "box",
  homeName: BOX.name,
  upForTrade: false,
  quantity: 1,
  acquiredAt: "2026-01-01",
  notes: "",
  ...(slot === undefined ? {} : { slot }),
});

/** Narrow enough that two tiles do not fit (170px), wide enough that one does (92px). */
const NARROW = 150;

beforeEach(() => {
  measured.width = NARROW;
});
afterEach(cleanup);

function Visitor({
  copies,
  cards,
  sorted = false,
  onOpen,
  count,
  reading = false,
}: {
  copies: Copy[];
  cards: Card[];
  sorted?: boolean;
  onOpen: (card: Card, copy: Copy) => void;
  count?: { copies: number; lines: number };
  /** A page is still on its way (the read is not complete). */
  reading?: boolean;
}) {
  return (
    <Theme>
      <ReadOnlyBoxDesk box={count ? { ...BOX, count } : BOX} copies={copies} cards={byId(cards)} truncated={false} loadingMore={reading} onMore={vi.fn()} onOpen={onOpen} sorted={sorted} />
    </Theme>
  );
}

const TOGGLE = /^Row \d, \d+ cards?$/;
const row = (n: number) => screen.getByRole("group", { name: new RegExp(`^Row ${n},`) });
const toggle = (name: string) => screen.getByRole("button", { name });
const said = () => document.querySelector("p[role=status]")!.textContent;
const cardsIn = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[data-box-copy]")];

/** Row 1 holds four cards, Row 2 one. */
const unsortedCopies = [...base.map((c, i) => line(`a${i}`, c, 0)), line("solo", hockey[0], 1)];
const unsortedCards = [...base, hockey[0]];

describe("a visitor's stacked row in an unsorted box", () => {
  it("a row that does not fit stacks, with a button for its column; a row that fits is drawn as it was", () => {
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    const button = toggle("Row 1, 4 cards");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(row(1).querySelector("ul")!.id);
    for (const el of cardsIn(row(1))) {
      expect(el.getAttribute("tabindex")).toBe("-1");
      expect(el.hasAttribute("aria-haspopup")).toBe(false);
    }
    expect(row(1).querySelector("ul")!.classList.contains("nb-box-cards--stacked")).toBe(true);
    // Row 2 holds one card and fits: no button, the card is in the tab order and opens as it did.
    expect(screen.queryByRole("button", { name: /Row 2/ })).toBeNull();
    const [only] = cardsIn(row(2));
    expect(only.getAttribute("tabindex")).toBeNull();
    expect(only.getAttribute("aria-haspopup")).toBe("dialog");
    expect(row(2).querySelector("ul")!.classList.contains("nb-box-cards--stacked")).toBe(false);
    // An empty row is still left out.
    expect(screen.queryByRole("group", { name: /^Row 3/ })).toBeNull();
  });

  it("draws no buttons when every row fits, or the width is not known", () => {
    measured.width = 5000;
    const { unmount } = render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    unmount();
    measured.width = 0;
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
  });

  it("the row's button spreads it and says so, and pressing it again stacks it", () => {
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Row 1 is spread out.");
    expect(cardsIn(row(1))[0].getAttribute("tabindex")).toBeNull();
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(said()).toBe("");
    expect(cardsIn(row(1))[0].getAttribute("tabindex")).toBe("-1");
  });

  it("the first press on a piled card spreads the whole row without opening it; the second opens it", () => {
    const onOpen = vi.fn();
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={onOpen} />);
    const [first] = cardsIn(row(1));
    fireEvent.click(first);
    expect(onOpen).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute("data-pressed")).toBe("true");
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("Row 1 is spread out.");
    expect(first.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(first);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(base[0], expect.objectContaining({ id: "a0" }));
  });

  it("the kraft between a stacked row's cards spreads it too", () => {
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    fireEvent.click(row(1).querySelector("ul")!);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("only one row is spread out at a time", () => {
    const h = [...hockey, pick("1996-97-upper-deck-hockey:base:4")];
    const copies = [...base.map((c, i) => line(`a${i}`, c, 0)), ...h.map((c, i) => line(`h${i}`, c, 1))];
    render(<Visitor copies={copies} cards={[...base, ...h]} onOpen={vi.fn()} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    fireEvent.click(toggle("Row 2, 4 cards"));
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("Row 2, 4 cards").getAttribute("aria-expanded")).toBe("true");
  });

  it("Escape stacks the open row again and puts the keyboard on its button; in a row not spread it does nothing", () => {
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    const [first] = cardsIn(row(1));
    first.focus();
    fireEvent.keyDown(first, { key: "Escape" });
    expect(document.activeElement).toBe(first);
    fireEvent.click(first);
    fireEvent.keyDown(first, { key: "Escape" });
    const button = toggle("Row 1, 4 cards");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
    expect(said()).toBe("");
  });

  it("stays read only: no picker, no Alt+arrows, no drag, whatever the row is doing", () => {
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(screen.queryByRole("combobox")).toBeNull();
    for (const el of cardsIn(row(1))) expect(el.hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("a focused card is drawn whole even when only its hairline shows (NEO-815)", () => {
    measured.width = 90;
    const view = render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    const tile = (id: string) => view.container.querySelector<HTMLElement>(`[data-box-copy="${id}"]`)!;
    const isEdge = (id: string) => tile(id).querySelector(".nb-box-edge") !== null;
    const edgeIds = ["a0", "a1", "a2", "a3"].filter(isEdge);
    expect(edgeIds).toHaveLength(3);
    const [first, second] = edgeIds;
    act(() => tile(first).focus());
    expect(isEdge(first)).toBe(false);
    expect(isEdge(second)).toBe(true);
    act(() => tile(first).blur());
    expect(isEdge(first)).toBe(true);
  });

  it("a pile is drawn as edges from its first paint when the lines the box has yet to read could make it so (NEO-815)", () => {
    measured.width = 150;
    const settled = render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} count={{ copies: 5, lines: 5 }} />);
    expect(settled.container.querySelectorAll(".nb-box-edge")).toHaveLength(0);
    settled.unmount();
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} count={{ copies: 65, lines: 65 }} reading />);
    const edges = cardsIn(row(1)).map((t) => t.querySelector(".nb-box-edge") !== null);
    expect(edges).toEqual([false, true, true, true]);
  });

  it("once the read is complete a stored count above the lines loaded plans nothing: a row that fits draws whole faces (NEO-815)", () => {
    measured.width = 150;
    // The count says sixty more lines, but the read has finished (no page on its way, no Dig deeper): they never come.
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} count={{ copies: 65, lines: 65 }} />);
    expect(row(1).querySelectorAll(".nb-box-edge")).toHaveLength(0);
  });

  it("a pile whose cards step by under two pixels is dense (NEO-815)", () => {
    measured.width = 94;
    render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={vi.fn()} />);
    expect(row(1).querySelector("ul")!.classList.contains("nb-box-cards--dense")).toBe(true);
    expect(row(1).querySelectorAll(".nb-box-edge")).toHaveLength(3);
  });

  it("loose cards never stack, and wrap as they did", () => {
    measured.width = 100;
    render(<Visitor copies={base.map((c, i) => line(`u${i}`, c))} cards={base} onOpen={vi.fn()} />);
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    const loose = screen.getByRole("region", { name: "Show box, open" });
    expect(cardsIn(loose)).toHaveLength(4);
    for (const el of cardsIn(loose)) expect(el.getAttribute("tabindex")).toBeNull();
    expect(loose.querySelector("ul")!.classList.contains("nb-box-cards--stacked")).toBe(false);
  });

  it("a spread row that a resize fits keeps its button until it is stacked, then the keyboard stays in the row", () => {
    const onOpen = vi.fn();
    const view = render(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={onOpen} />);
    fireEvent.click(toggle("Row 1, 4 cards"));
    measured.width = 5000;
    view.rerender(<Visitor copies={unsortedCopies} cards={unsortedCards} onOpen={onOpen} />);
    expect(toggle("Row 1, 4 cards").getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("");
    fireEvent.click(toggle("Row 1, 4 cards"));
    expect(screen.queryByRole("button", { name: TOGGLE })).toBeNull();
    expect(document.activeElement).toBe(cardsIn(row(1))[0]);
  });
});

describe("a visitor's stacked row in a box sorted by set", () => {
  // As the owner's: Row 1 Set A, a1-a4 | Row 2 Blue Foil, f1, f2 | Row 3 Gold Foil, g, Green Foil, g | Row 4 Red Foil, r | Row 5 Set B, b1-b3.
  const cards = [...base, ...foil, ...extraFoils, ...hockey];
  const copies = cards.map((c, i) => line(`s${i}`, c, 0));
  const SET_A = "1996 Playoff Contenders";

  it("draws its dividers as buttons that name what they spread; a row that fits keeps plain dividers", () => {
    const view = render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    const press = within(row(1)).getByRole("button", { name: SET_A });
    expect(press.getAttribute("aria-expanded")).toBe("false");
    expect(press.closest("li")!.getAttribute("aria-label")).toBe(`Set divider: ${SET_A}`);
    measured.width = 5000;
    view.rerender(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    expect(screen.queryByRole("button", { name: SET_A })).toBeNull();
    expect(screen.getByRole("listitem", { name: `Set divider: ${SET_A}` }).textContent).toBe(SET_A);
  });

  it("a divider spreads only the cards behind it, says so, and pressing it again stacks it", () => {
    render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    const green = () => within(row(3)).getByRole("button", { name: "Green Foil" });
    fireEvent.click(green());
    expect(document.activeElement).toBe(green());
    const tiles = [...row(3).querySelectorAll("li")];
    expect(tiles.map((li) => (li.hasAttribute("data-spread") ? "spread" : li.hasAttribute("data-pile") ? "pile" : "?"))).toEqual([
      "pile",
      "pile",
      "spread",
      "spread",
    ]);
    expect(green().getAttribute("aria-expanded")).toBe("true");
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("false");
    expect(said()).toBe("1996 Playoff Contenders Green Foil is spread out.");
    expect(row(1).querySelectorAll("li[data-spread]")).toHaveLength(0);
    fireEvent.click(green());
    expect(green().getAttribute("aria-expanded")).toBe("false");
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(said()).toBe("");
  });

  it("a divider in another row takes the open section's place: one at a time", () => {
    render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    fireEvent.click(within(row(4)).getByRole("button", { name: "Red Foil" }));
    expect(row(4).querySelectorAll("li[data-spread]")).toHaveLength(2);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(row(4).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(2);
  });

  it("a piled card pressed spreads only its own section, as its divider does; the second press opens it", () => {
    const onOpen = vi.fn();
    render(<Visitor copies={copies} cards={cards} sorted onOpen={onOpen} />);
    // Row 3 is [Gold Foil, g, Green Foil, g]: the second card is in Green Foil's section.
    const green = cardsIn(row(3))[1];
    fireEvent.click(green);
    expect(onOpen).not.toHaveBeenCalled();
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("false");
    expect(within(row(3)).getByRole("button", { name: "Green Foil" }).getAttribute("aria-expanded")).toBe("true");
    expect(said()).toBe("1996 Playoff Contenders Green Foil is spread out.");
    expect(document.activeElement).toBe(within(row(3)).getByRole("button", { name: "Green Foil" }));
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(2);
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(2);
    fireEvent.click(green);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(extraFoils[1], expect.objectContaining({ id: "s7" }));
  });

  it("a piled card pressed while another section is open spreads its own section instead", () => {
    render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    fireEvent.click(cardsIn(row(3))[0]);
    expect(within(row(3)).getByRole("button", { name: "Gold Foil" }).getAttribute("aria-expanded")).toBe("true");
    expect(within(row(3)).getByRole("button", { name: "Green Foil" }).getAttribute("aria-expanded")).toBe("false");
    expect(said()).toBe("1996 Playoff Contenders Gold Foil is spread out.");
  });

  it("the row's column spreads the whole row from stacked or from a spread section, and stacks it from spread", () => {
    render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    const column = () => toggle("Row 3, 2 cards");
    const stacked = () => row(3).querySelector("ul")!.classList.contains("nb-box-cards--stacked");
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    fireEvent.click(column());
    expect(column().getAttribute("aria-expanded")).toBe("true");
    expect(stacked()).toBe(false);
    expect(said()).toBe("Row 3 is spread out.");
    fireEvent.click(column());
    expect(stacked()).toBe(true);
    expect(said()).toBe("");
  });

  it("the kraft spreads a stacked row, also while a section is open, and stacks a row spread whole (never a card in it)", () => {
    render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    fireEvent.click(within(row(3)).getByRole("button", { name: "Green Foil" }));
    fireEvent.click(row(3).querySelector("ul")!);
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("true");
    expect(row(3).querySelectorAll("li[data-pile]")).toHaveLength(0);
    // A card in a row spread whole opens it and leaves the row spread.
    const onOpen = vi.fn();
    cleanup();
    render(<Visitor copies={copies} cards={cards} sorted onOpen={onOpen} />);
    fireEvent.click(toggle("Row 3, 2 cards"));
    fireEvent.click(cardsIn(row(3))[0]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("true");
    // The kraft itself stacks it, and the keyboard goes to the row's button.
    fireEvent.click(row(3).querySelector("ul")!);
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle("Row 3, 2 cards"));
  });

  it("Escape stacks an open section and puts the keyboard back on that divider's button", () => {
    render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    const press = () => within(row(3)).getByRole("button", { name: "Green Foil" });
    fireEvent.click(press());
    const inside = cardsIn(row(3))[1];
    inside.focus();
    fireEvent.keyDown(inside, { key: "Escape" });
    expect(row(3).querySelectorAll("li[data-spread]")).toHaveLength(0);
    expect(press().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(press());
    expect(said()).toBe("");
  });

  it("Escape stacks a row spread whole and puts the keyboard on its button", () => {
    render(<Visitor copies={copies} cards={cards} sorted onOpen={vi.fn()} />);
    fireEvent.click(toggle("Row 3, 2 cards"));
    const [first] = cardsIn(row(3));
    first.focus();
    fireEvent.keyDown(first, { key: "Escape" });
    expect(toggle("Row 3, 2 cards").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle("Row 3, 2 cards"));
  });

  it("an empty row is left out, and the box stays read only", () => {
    render(<Visitor copies={[line("a", base[0], 1)]} cards={[base[0]]} sorted onOpen={vi.fn()} />);
    expect(screen.getAllByRole("group").every((g) => !/, 0 cards$/.test(g.getAttribute("aria-label") ?? ""))).toBe(true);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
