import { useState } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { Theme } from "@radix-ui/themes";
import { demoCard } from "../data/demoStore";
import { setLabel } from "../data/labels";
import type { Card, Container, Copy } from "../data/types";
import { cardWalkKeys, variantName, variantRole } from "../walkOrder";
import { BigBoxDesk, ReadOnlyBigBoxDesk } from "./BigBoxDesk";
import type { BigBoxModel, BigBoxSections, BoxSection, PileKey, RowTotal, SectionLabel } from "./bigBoxTypes";

/**
 * NEO-815 — the big-box desk draws every state from its props: counting, piles, one spread pile at a time, Show
 * more, a found card, empty rows, the sorted variant, and the visitor's read-only copy of all of it.
 */

const BOX: Container = { id: "box1", kind: "box", name: "Big box", count: { copies: 2400, lines: 2400 } };
const pick = (id: string) => demoCard(id)!;
const base = [1, 2, 3, 4].map((n) => pick(`1996-playoff-contenders:base:${n}`));
const foil = pick("1996-playoff-contenders:blue-foil:1");
const hockey = pick("1996-97-upper-deck-hockey:base:1");
const cardsById = (cards: Card[]): ReadonlyMap<string, Card> => new Map(cards.map((c) => [c.id, c]));

const line = (id: string, card: Card, slot?: number): Copy => ({
  id,
  cardId: card.id,
  variantId: card.variant.id,
  setId: card.set.id,
  homeId: BOX.id,
  homeKind: "box",
  homeName: BOX.name,
  upForTrade: false,
  quantity: 1,
  acquiredAt: "2026-01-01",
  notes: "",
  ...(slot === undefined ? {} : { slot }),
});

const labelOf = (card: Card): SectionLabel => ({
  variantId: card.variant.id,
  setText: setLabel(card.set),
  variantText: variantName(card),
  role: variantRole(card),
  walk: cardWalkKeys(card),
});

/** Row totals as the box document holds them: Rows 1 to 5, then "in no row". */
const rowsOf = (sections: BoxSection[]): RowTotal[] => {
  const slotOf = (s: number | null) => (s !== null && s >= 0 && s < 5 ? s : null);
  const slots = [0, 1, 2, 3, 4, null];
  return slots.map((slot) => {
    const mine = sections.filter((s) => slotOf(s.slot) === slot);
    return { slot, lines: mine.reduce((n, s) => n + s.lines, 0), copies: mine.reduce((n, s) => n + s.copies, 0) };
  });
};
const built = (sections: BoxSection[] | null): BigBoxSections => ({ state: "built", rows: rowsOf(sections ?? []), sections, version: 1 });
const sec = (card: Card, slot: number | null, lines: number): BoxSection => ({
  slot,
  setId: card.set.id,
  variantId: card.variant.id,
  lines,
  copies: lines,
});

/** Row 1 holds 700 lines, Row 2 holds 1,000, Row 3 is empty, 60 sit in no row. */
const ROW_SECTIONS = [sec(base[0], 0, 700), sec(base[1], 1, 1000), sec(hockey, null, 40), sec(hockey, 9, 20)];

const pileKey = (p: PileKey) => (p.kind === "row" ? `row:${p.slot}` : `section:${p.setId}|${p.variantId}`);

interface Spies {
  spread: Mock<(pile: PileKey | null) => void>;
  showMore: Mock<() => void>;
  onOpen: Mock<(card: Card, copy: Copy) => void>;
  onPlace: Mock<(id: string, row: number | null) => void>;
}

/**
 * A store that behaves like the real one: `spread` opens a window on the pile with its first `PAGE` copies, `showMore`
 * adds a page, a move drops the copy from the window. `pool` is what each pile holds, by pile key.
 */
const PAGE = 2;
function Desk({
  spies,
  sections,
  pool = {},
  sorted = false,
  labels = [],
  gone = [],
  found = null,
  visitor = false,
  fronts = [],
  cards = [...base, foil, hockey],
  start = null,
  loading = false,
}: {
  spies: Spies;
  sections: BigBoxSections;
  pool?: Record<string, Copy[]>;
  sorted?: boolean;
  labels?: Card[];
  gone?: Card[];
  found?: string | null;
  visitor?: boolean;
  fronts?: [string, Card][];
  cards?: Card[];
  start?: PileKey | null;
  loading?: boolean;
}) {
  const [win, setWin] = useState<{ pile: PileKey; shown: number; removed: string[] } | null>(start ? { pile: start, shown: PAGE, removed: [] } : null);
  const all = win ? (pool[pileKey(win.pile)] ?? []).filter((c) => !win.removed.includes(c.id)) : [];
  const model: BigBoxModel = {
    sections,
    labels: new Map(labels.map((c) => [c.variant.id, labelOf(c)])),
    goneLabels: new Set(gone.map((c) => c.variant.id)),
    fronts: new Map(fronts.map(([k, c]) => [k, { copy: line(`front-${k}`, c), card: c }])),
    window: win
      ? { pile: win.pile, fromSet: null, copies: all.slice(0, win.shown), cards: cardsById(cards), done: win.shown >= all.length, loading }
      : null,
    spread: (pile) => {
      spies.spread(pile);
      setWin(pile ? { pile, shown: PAGE, removed: [] } : null);
    },
    showMore: () => {
      spies.showMore();
      setWin((w) => (w ? { ...w, shown: w.shown + PAGE } : w));
    },
  };
  const box = { id: BOX.id, name: BOX.name, count: BOX.count };
  return (
    <Theme>
      <DndContext>
        {visitor ? (
          <ReadOnlyBigBoxDesk box={box} sorted={sorted} model={model} found={found} onOpen={spies.onOpen} />
        ) : (
          <BigBoxDesk
            box={box}
            sorted={sorted}
            model={model}
            found={found}
            onOpen={spies.onOpen}
            onPlace={async (copy, row) => {
              spies.onPlace(copy.id, row);
              setWin((w) => (w ? { ...w, removed: [...w.removed, copy.id] } : w));
              return copy.id;
            }}
          />
        )}
      </DndContext>
    </Theme>
  );
}

const spies = (): Spies => ({ spread: vi.fn(), showMore: vi.fn(), onOpen: vi.fn(), onPlace: vi.fn() });
afterEach(cleanup);

const status = () => document.querySelector("p[role=status]")!.textContent;
const toggle = (name: string) => screen.getByRole("button", { name });
const ROW2: PileKey = { kind: "row", slot: 1 };
const LOOSE: PileKey = { kind: "row", slot: null };
const row2Pool = (n: number) => Array.from({ length: n }, (_, i) => line(`r2-${i}`, base[i % 4], 1));

describe("a big box still being counted", () => {
  it("draws the five wells and how far the sort has got, with no piles", () => {
    render(<Desk spies={spies()} sections={{ state: "building", sortedLines: 4000, totalLines: 20000 }} />);
    expect(screen.getByText("Sorting… 4,000 of 20,000 cards")).toBeTruthy();
    for (let n = 1; n <= 5; n++) expect(screen.getByRole("group", { name: `Row ${n}` })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /cards?$/ })).toBeNull();
    expect(screen.getByRole("region", { name: "Big box, open" }).getAttribute("aria-busy")).toBe("true");
  });

  it("says so once, then says Sorted. when the counts land; the progress line is not the live region", () => {
    const s = spies();
    const { rerender } = render(<Desk spies={s} sections={{ state: "building", sortedLines: 1000, totalLines: null }} />);
    expect(status()).toBe("Sorting the box…");
    // No total from the build: the box's own stored count stands in.
    expect(screen.getByText("Sorting… 1,000 of 2,400 cards")).toBeTruthy();
    rerender(<Desk spies={s} sections={built(ROW_SECTIONS)} />);
    expect(status()).toBe("Sorted.");
    expect(screen.queryByText(/^Sorting…/)).toBeNull();
  });

  it("does not spread while counting", () => {
    const s = spies();
    render(<Desk spies={s} sections={{ state: "building", sortedLines: 10, totalLines: 100 }} />);
    expect(s.spread).not.toHaveBeenCalled();
  });
});

describe("piles in an unsorted box", () => {
  it("names each row's button with its count, leaves its pile out of the accessibility tree and offers the empty row as a target", () => {
    render(<Desk spies={spies()} sections={built(ROW_SECTIONS)} fronts={[["0", base[0]]]} />);
    expect(toggle("Row 1, 700 cards")).toBeTruthy();
    expect(toggle("Row 2, 1000 cards")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Row 3, 0 cards" })).toBeTruthy();
    expect(screen.getByText("Empty. Drag a card in, or pick Row 3 under one.")).toBeTruthy();
    expect(toggle("Not sorted into a row yet, 60 cards")).toBeTruthy();
    // The front card is drawn, and hidden from the tree (it is a picture of the pile).
    const front = document.querySelector(".nb-big-front");
    expect(front?.closest("[aria-hidden=true]")).toBeTruthy();
    expect(document.querySelectorAll("[data-box-copy]")).toHaveLength(0);
  });

  it("spreads a row when its button, or a pointer press on its pile, is pressed", () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(5) }} />);
    fireEvent.click(toggle("Row 2, 1000 cards"));
    expect(s.spread).toHaveBeenLastCalledWith(ROW2);
    expect(status()).toBe("Row 2 is spread out.");
    expect(toggle("Row 2, 1000 cards").getAttribute("aria-expanded")).toBe("true");
    cleanup();
    const t = spies();
    render(<Desk spies={t} sections={built(ROW_SECTIONS)} />);
    fireEvent.click(document.querySelectorAll(".nb-big-pile")[0]);
    expect(t.spread).toHaveBeenLastCalledWith({ kind: "row", slot: 0 });
  });

  it("draws the spread row's cards with row pickers, one pile at a time, and stacks it with the button", () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(5) }} start={ROW2} />);
    const group = screen.getByRole("group", { name: "Row 2, 1000 cards" });
    expect(group.querySelectorAll("[data-box-copy]")).toHaveLength(PAGE);
    expect(within(group).getAllByRole("combobox")).toHaveLength(PAGE);
    // Row 1 is still a pile.
    expect(screen.getByRole("group", { name: "Row 1, 700 cards" }).querySelectorAll("[data-box-copy]")).toHaveLength(0);
    fireEvent.click(toggle("Row 2, 1000 cards"));
    expect(s.spread).toHaveBeenLastCalledWith(null);
    expect(group.querySelectorAll("[data-box-copy]")).toHaveLength(0);
  });

  it("stacks the spread row with Escape and puts the keyboard on its button", () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(5) }} start={ROW2} />);
    const first = document.querySelector<HTMLElement>("[data-box-copy]")!;
    first.focus();
    fireEvent.keyDown(first, { key: "Escape" });
    expect(s.spread).toHaveBeenLastCalledWith(null);
    expect(document.activeElement).toBe(toggle("Row 2, 1000 cards"));
  });

  it("opens a card with a press", () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(5) }} start={ROW2} />);
    fireEvent.click(document.querySelector<HTMLElement>("[data-box-copy]")!);
    expect(s.onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("Show more", () => {
  it("offers Show more of the row until its last page, and puts the keyboard on the first card it added", () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(3) }} start={ROW2} />);
    const more = screen.getByRole("button", { name: "Show more of Row 2" });
    more.focus();
    fireEvent.click(more);
    expect(s.showMore).toHaveBeenCalledTimes(1);
    const copies = [...document.querySelectorAll<HTMLElement>("[data-box-copy]")];
    expect(copies).toHaveLength(3);
    expect(document.activeElement).toBe(copies[2]);
    // That was the last page: the button is gone.
    expect(screen.queryByRole("button", { name: /^Show more/ })).toBeNull();
  });

  it("offers no Show more when the first page was the whole pile", () => {
    render(<Desk spies={spies()} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(2) }} start={ROW2} />);
    expect(screen.queryByRole("button", { name: /^Show more/ })).toBeNull();
  });

  it("marks the button busy while a page is on its way and ignores a second press", () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(5) }} start={ROW2} loading />);
    const more = screen.getByRole("button", { name: "Show more of Row 2" });
    expect(more.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(more);
    expect(s.showMore).not.toHaveBeenCalled();
  });
});

describe("the cards in no row", () => {
  it("is a pile with a button of its own, spreads with a chip left in its place, and Escape puts the keyboard back on the pile", () => {
    const s = spies();
    const pool = { "row:null": [line("u0", base[0]), line("u1", base[1]), line("u2", base[2])] };
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={pool} />);
    const pile = toggle("Not sorted into a row yet, 60 cards");
    expect(pile.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(pile);
    expect(s.spread).toHaveBeenLastCalledWith(LOOSE);
    const chip = toggle("Not sorted into a row yet, 60 cards");
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(chip);
    expect(screen.getByRole("button", { name: "Show more of Not sorted into a row yet" })).toBeTruthy();
    const first = screen.getAllByRole("button", { name: /Playoff Contenders|#/ }).find((b) => b.hasAttribute("data-box-copy"))!;
    first.focus();
    fireEvent.keyDown(first, { key: "Escape" });
    expect(s.spread).toHaveBeenLastCalledWith(null);
    const back = toggle("Not sorted into a row yet, 60 cards");
    expect(back.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(back);
  });

  it("says when every card is in a row", () => {
    render(<Desk spies={spies()} sections={built([sec(base[0], 0, 2500)])} />);
    expect(screen.getByText("All sorted. Drag a card here to pull it out of its row.")).toBeTruthy();
  });
});

describe("a card the hunt found", () => {
  it("is ringed and takes focus once it is in the spread window", () => {
    const pool = { "row:1": row2Pool(3) };
    render(<Desk spies={spies()} sections={built(ROW_SECTIONS)} pool={pool} start={ROW2} found="r2-1" />);
    const el = document.querySelector<HTMLElement>('[data-box-copy="r2-1"]')!;
    expect(el.getAttribute("data-found")).toBe("true");
    expect(document.activeElement).toBe(el);
  });

  it("waits for the window: a found copy not drawn yet is focused when its page lands", () => {
    const s = spies();
    const pool = { "row:1": row2Pool(4) };
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={pool} start={ROW2} found="r2-3" />);
    expect(document.querySelector('[data-box-copy="r2-3"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more of Row 2" }));
    const el = document.querySelector<HTMLElement>('[data-box-copy="r2-3"]')!;
    expect(el.getAttribute("data-found")).toBe("true");
  });
});

describe("a move out of a spread row", () => {
  it("drops the card from the pile and puts the keyboard on its neighbour's picker", async () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(4) }} start={ROW2} />);
    const pickers = screen.getAllByRole("combobox") as HTMLSelectElement[];
    expect(pickers).toHaveLength(PAGE);
    pickers[0].focus();
    await act(async () => {
      fireEvent.change(pickers[0], { target: { value: "3" } });
    });
    expect(s.onPlace).toHaveBeenCalledWith("r2-0", 3);
    expect(document.querySelector('[data-box-copy="r2-0"]')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-box-pick="r2-1"]'));
  });

  it("moves a card with Alt+arrow and keeps the keyboard in the pile", async () => {
    const s = spies();
    render(<Desk spies={s} sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(4) }} start={ROW2} />);
    const card = document.querySelector<HTMLElement>('[data-box-copy="r2-0"]')!;
    card.focus();
    await act(async () => {
      fireEvent.keyDown(card, { key: "ArrowUp", altKey: true });
    });
    expect(s.onPlace).toHaveBeenCalledWith("r2-0", 0);
    expect(document.activeElement).toBe(document.querySelector('[data-box-copy="r2-1"]'));
  });
});

describe("a box sorted by set", () => {
  const sections = built([sec(base[0], 0, 120), sec(foil, 0, 30), sec(hockey, 1, 50)]);
  const labels = [base[0], foil, hockey];

  it("draws each section as its divider card(s) and a pile, in the rows, named by the divider", () => {
    render(<Desk spies={spies()} sections={sections} labels={labels} sorted />);
    expect(screen.getByRole("listitem", { name: `Set divider: ${setLabel(base[0].set)}` })).toBeTruthy();
    expect(screen.getByRole("listitem", { name: `Set divider: ${setLabel(hockey.set)}` })).toBeTruthy();
    expect(screen.getByRole("listitem", { name: new RegExp(`^Parallel divider: ${variantName(foil)}`) })).toBeTruthy();
    expect(toggle(`${setLabel(base[0].set)}, 120 cards`)).toBeTruthy();
    expect(toggle(`${variantName(foil)}, 30 cards`)).toBeTruthy();
    expect(toggle(`${setLabel(hockey.set)}, 50 cards`)).toBeTruthy();
    // Nothing is moved by hand here: no pickers, no per-row drop wording.
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getAllByRole("group").length).toBeGreaterThanOrEqual(5);
  });

  it("spreads a section on its button, with its own divider card as the way back and Show more of the section, and Escape puts the keyboard back on the pile", () => {
    const s = spies();
    const key = `section:${base[0].set.id}|${base[0].variant.id}`;
    const pool = { [key]: [line("s0", base[0]), line("s1", base[1]), line("s2", base[2])] };
    render(<Desk spies={s} sections={sections} labels={labels} sorted pool={pool} />);
    const name = `${setLabel(base[0].set)}, 120 cards`;
    fireEvent.click(toggle(name));
    expect(s.spread).toHaveBeenLastCalledWith({ kind: "section", setId: base[0].set.id, variantId: base[0].variant.id });
    expect(toggle(name).getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle(name));
    expect(document.querySelectorAll("[data-box-copy]")).toHaveLength(PAGE);
    expect(screen.getByRole("button", { name: `Show more of ${setLabel(base[0].set)}` })).toBeTruthy();
    // No chip of its own: the section's divider card is the button, with the caret on it.
    expect(document.querySelector(".nb-big-chip")).toBeNull();
    expect(screen.getAllByRole("button", { name })).toHaveLength(1);
    const divider = toggle(name).closest("li")!;
    expect(divider.getAttribute("aria-label")).toBe(`Set divider: ${setLabel(base[0].set)}`);
    expect(divider.querySelector(".nb-big-divcard-caret")).toBeTruthy();
    const card = document.querySelector<HTMLElement>("[data-box-copy]")!;
    card.focus();
    fireEvent.keyDown(card, { key: "Escape" });
    expect(s.spread).toHaveBeenLastCalledWith(null);
    expect(document.activeElement).toBe(toggle(name));
    expect(toggle(name).getAttribute("aria-expanded")).toBe("false");
    expect(toggle(name).closest("li")!.querySelector(".nb-big-divcard-caret")).toBeNull();
  });

  it("stacks a spread section again when its divider card is pressed, anywhere on the card, and keeps the keyboard on it", () => {
    const s = spies();
    const pool = { [`section:${base[0].set.id}|${base[0].variant.id}`]: [line("s0", base[0])] };
    render(<Desk spies={s} sections={sections} labels={labels} sorted pool={pool} />);
    const name = `${setLabel(base[0].set)}, 120 cards`;
    fireEvent.click(toggle(name));
    const divider = toggle(name).closest("li")!;
    // The card's padding, outside its button, presses it too.
    fireEvent.click(divider);
    expect(s.spread).toHaveBeenLastCalledWith(null);
    expect(toggle(name).getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle(name));
    fireEvent.click(toggle(name));
    fireEvent.click(toggle(name));
    expect(s.spread).toHaveBeenLastCalledWith(null);
  });

  it("puts the way back on a parallel's own divider card, and leaves its set's divider a label", () => {
    const s = spies();
    const pool = { [`section:${foil.set.id}|${foil.variant.id}`]: [line("f0", foil)] };
    render(<Desk spies={s} sections={sections} labels={labels} sorted pool={pool} />);
    const name = `${variantName(foil)}, 30 cards`;
    fireEvent.click(toggle(name));
    expect(toggle(name).getAttribute("aria-expanded")).toBe("true");
    expect(toggle(name).closest("li")!.getAttribute("aria-label")).toMatch(/^Parallel divider: /);
    expect(document.querySelector(".nb-big-chip")).toBeNull();
    expect(document.querySelectorAll(".nb-big-divcard-caret")).toHaveLength(1);
    const setDivider = screen.getByRole("listitem", { name: `Set divider: ${setLabel(foil.set)}` });
    expect(setDivider.querySelector("button")).toBeNull();
  });

  it("falls back to the chip for a section that has no divider card, so the section can still be stacked again", () => {
    const s = spies();
    // A second Base-role section in the same set stands under that set's divider, so it has no divider card of its own.
    const second: Card = { ...base[1], variant: { ...base[1].variant, id: "second-base-variant" } };
    const name = `${setLabel(second.set)}, 8 cards`;
    const pool = { [`section:${second.set.id}|${second.variant.id}`]: [line("n0", second)] };
    render(<Desk spies={s} sections={built([sec(base[0], 0, 20), sec(second, 0, 8)])} labels={[base[0], second]} sorted pool={pool} cards={[...base, second]} />);
    fireEvent.click(toggle(name));
    expect(s.spread).toHaveBeenLastCalledWith({ kind: "section", setId: second.set.id, variantId: second.variant.id });
    const chip = toggle(name);
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(chip.classList.contains("nb-big-chip")).toBe(true);
    expect(chip.closest("li")!.getAttribute("aria-label")).toBeNull();
    expect(document.querySelectorAll(".nb-big-divcard-caret")).toHaveLength(0);
    expect(document.activeElement).toBe(chip);
    fireEvent.click(chip);
    expect(s.spread).toHaveBeenLastCalledWith(null);
    expect(toggle(name).getAttribute("aria-expanded")).toBe("false");
  });

  it("opens only one section at a time", () => {
    const s = spies();
    const pool = {
      [`section:${base[0].set.id}|${base[0].variant.id}`]: [line("s0", base[0])],
      [`section:${hockey.set.id}|${hockey.variant.id}`]: [line("h0", hockey)],
    };
    render(<Desk spies={s} sections={sections} labels={labels} sorted pool={pool} />);
    fireEvent.click(toggle(`${setLabel(base[0].set)}, 120 cards`));
    fireEvent.click(toggle(`${setLabel(hockey.set)}, 50 cards`));
    expect(toggle(`${setLabel(base[0].set)}, 120 cards`).getAttribute("aria-expanded")).toBe("false");
    expect(toggle(`${setLabel(hockey.set)}, 50 cards`).getAttribute("aria-expanded")).toBe("true");
  });

  it("holds the wells, busy, until every section's name has arrived", () => {
    render(<Desk spies={spies()} sections={sections} labels={[base[0]]} sorted />);
    expect(screen.getByRole("region", { name: "Big box, open" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("button", { name: /cards$/ })).toBeNull();
  });

  it("draws a section whose variant is gone under Unlisted cards, after every set, instead of waiting for its name", () => {
    render(<Desk spies={spies()} sections={built([sec(hockey, 0, 5), sec(foil, 1, 3)])} labels={[hockey]} gone={[foil]} sorted />);
    expect(screen.getByRole("region", { name: "Big box, open" }).getAttribute("aria-busy")).not.toBe("true");
    const buttons = screen.getAllByRole("button", { name: /cards$/ }).map((b) => b.getAttribute("aria-label"));
    expect(buttons).toEqual([`${setLabel(hockey.set)}, 5 cards`, "Unlisted cards, 3 cards"]);
  });

  it("puts private cards in one section after every set", () => {
    const priv: BoxSection = { slot: 2, setId: null, variantId: null, lines: 7, copies: 7 };
    render(<Desk spies={spies()} sections={built([sec(hockey, 0, 5), priv])} labels={[hockey]} sorted />);
    const buttons = screen.getAllByRole("button", { name: /cards$/ }).map((b) => b.getAttribute("aria-label"));
    expect(buttons).toEqual([`${setLabel(hockey.set)}, 5 cards`, "Unlisted cards, 7 cards"]);
  });

  it("holds the wells until the section list has loaded", () => {
    render(<Desk spies={spies()} sections={built(null)} sorted />);
    expect(screen.getByRole("region", { name: "Big box, open" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("button", { name: /cards$/ })).toBeNull();
  });

  it("says when the box is empty", () => {
    render(<Desk spies={spies()} sections={built([])} sorted />);
    expect(screen.getByText("This box is empty. Hunt for a card below and drop it in the box.")).toBeTruthy();
  });
});

describe("a visitor's big box", () => {
  it("has the same piles with no pickers, leaves empty rows out, and draws the loose cards under no heading of their own", () => {
    const s = spies();
    render(<Desk spies={s} visitor sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(5) }} start={ROW2} />);
    expect(screen.queryByRole("group", { name: /^Row 3,/ })).toBeNull();
    expect(screen.queryByText(/^Empty\./)).toBeNull();
    expect(screen.getByRole("group", { name: "Cards not in a row" })).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.querySelectorAll("[data-box-copy]")).toHaveLength(PAGE);
    fireEvent.click(document.querySelector<HTMLElement>("[data-box-copy]")!);
    expect(s.onOpen).toHaveBeenCalledTimes(1);
  });

  it("pages, and stacks with Escape", () => {
    const s = spies();
    render(<Desk spies={s} visitor sections={built(ROW_SECTIONS)} pool={{ "row:1": row2Pool(3) }} start={ROW2} />);
    fireEvent.click(screen.getByRole("button", { name: "Show more of Row 2" }));
    expect(s.showMore).toHaveBeenCalledTimes(1);
    const card = document.querySelector<HTMLElement>("[data-box-copy]")!;
    card.focus();
    fireEvent.keyDown(card, { key: "Escape" });
    expect(s.spread).toHaveBeenLastCalledWith(null);
    expect(document.activeElement).toBe(toggle("Row 2, 1000 cards"));
  });

  it("counts and then shows piles, and does not draw the owner's drop wording", () => {
    const { rerender } = render(<Desk spies={spies()} visitor sections={{ state: "building", sortedLines: 5, totalLines: 2500 }} />);
    expect(screen.getByText("Sorting… 5 of 2,500 cards")).toBeTruthy();
    rerender(<Desk spies={spies()} visitor sections={built(ROW_SECTIONS)} />);
    expect(toggle("Row 1, 700 cards")).toBeTruthy();
  });

  it("sorted: a spread section stacks again from its own divider card, with no chip beside it", () => {
    const s = spies();
    const pool = { [`section:${base[0].set.id}|${base[0].variant.id}`]: [line("v0", base[0])] };
    render(<Desk spies={s} visitor sorted sections={built([sec(base[0], 0, 9), sec(hockey, 1, 4)])} labels={[base[0], hockey]} pool={pool} />);
    const name = `${setLabel(base[0].set)}, 9 cards`;
    fireEvent.click(toggle(name));
    expect(document.querySelector(".nb-big-chip")).toBeNull();
    expect(toggle(name).getAttribute("aria-expanded")).toBe("true");
    expect(toggle(name).closest("li")!.querySelector(".nb-big-divcard-caret")).toBeTruthy();
    expect(document.activeElement).toBe(toggle(name));
    fireEvent.click(toggle(name));
    expect(s.spread).toHaveBeenLastCalledWith(null);
    expect(toggle(name).getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle(name));
  });

  it("sorted: draws only the rows that hold a section, each named by its divider", () => {
    const labels = [base[0], hockey];
    render(<Desk spies={spies()} visitor sorted sections={built([sec(base[0], 0, 9), sec(hockey, 1, 4)])} labels={labels} />);
    expect(toggle(`${setLabel(base[0].set)}, 9 cards`)).toBeTruthy();
    expect(toggle(`${setLabel(hockey.set)}, 4 cards`)).toBeTruthy();
    expect(screen.getAllByRole("group").filter((g) => /^Row \d,/.test(g.getAttribute("aria-label") ?? ""))).toHaveLength(2);
  });
});
