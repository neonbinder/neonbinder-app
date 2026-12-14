import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import { cards as fixtureCards } from "../../prototypes/_shared/data";
import FinalCollectionPage from "../FinalCollectionPage";
import { demoCard, DemoCollectionProvider } from "../data/demoStore";
import { compareCards } from "../data/labels";
import { useCollectionActions, useContainers } from "../data/store";
import type { Card, Container, Copy } from "../data/types";
import BoxDesk, { ReadOnlyBoxDesk } from "./BoxDesk";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));

/**
 * NEO-359 — an open box: five rows and the "Not sorted into a row yet" strip,
 * every move done three ways (drag, the row picker, Alt+ArrowUp / Alt+ArrowDown)
 * through one `onPlace`. (The for-sale view is retired, NEO-364: the Inventory
 * list is its own tab, see InventoryListTab.test.tsx.)
 */

const BOX: Container = { id: "box1", kind: "box", name: "Show box", count: null };
const checklist: Card[] = fixtureCards
  .filter((c) => c.setId === "1996-playoff-contenders" && c.variantPath.type === "Base" && c.variation === null)
  .map((c) => demoCard(c.id)!)
  .sort(compareCards);
const byId = new Map(checklist.map((c) => [c.id, c]));
const [c0, c1, c2] = checklist;

const line = (id: string, card: Card, slot?: number, over: Partial<Copy> = {}): Copy => ({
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
  ...over,
});

afterEach(cleanup);

function renderBox(
  copies: Copy[],
  onPlace: Parameters<typeof BoxDesk>[0]["onPlace"] = vi.fn(async (c: Copy) => c.id),
  extra: Partial<Parameters<typeof BoxDesk>[0]> = {}) {
  const props = { onOpen: vi.fn(), onMore: vi.fn() };
  render(
    <Theme>
      <DndContext>
        <BoxDesk
          box={BOX}
          copies={copies}
          cards={byId}
          truncated={false}
          found={null}
          draggingId={null}
          onPlace={onPlace}
          {...props}
          {...extra}
        />
      </DndContext>
    </Theme>,
  );
  return { onPlace, ...props };
}

const cardButton = (re: RegExp) => screen.getByRole("button", { name: re });

describe("a box that draws behind its lines (NEO-815)", () => {
  const view = (copies: Copy[], found: string | null) => (
    <Theme>
      <DndContext>
        <BoxDesk box={BOX} copies={copies} cards={byId} truncated={false} found={found} draggingId={null} onPlace={vi.fn(async (c: Copy) => c.id)} onOpen={vi.fn()} onMore={vi.fn()} />
      </DndContext>
    </Theme>
  );

  it("focuses the card a hunt led to even when its line lands in the desk a render after the hunt does", async () => {
    const { rerender } = render(view([line("a", c0, 0)], null));
    // The hunt says "b" before the box has been told about its line.
    rerender(view([line("a", c0, 0)], "b"));
    expect(document.activeElement).toBe(document.body);
    rerender(view([line("a", c0, 0), line("b", c1, 0)], "b"));
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-box-copy="b"]')));
  });

  it("does not take focus back for a found card on every page that lands after it", async () => {
    const { rerender } = render(view([line("a", c0, 0), line("b", c1, 0)], "b"));
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-box-copy="b"]')));
    act(() => (document.activeElement as HTMLElement).blur());
    rerender(view([line("a", c0, 0), line("b", c1, 0), line("c", c2, 0)], "b"));
    await act(async () => {});
    expect(document.activeElement).toBe(document.body);
  });
});

describe("Dig deeper leaving a desk that draws behind its lines (NEO-815)", () => {
  // The last page lands: Dig deeper leaves in the urgent render, with focus on it, while the desk still
  // draws the lines from before the press. The page parks focus on the first card the press added, so it
  // must be told only once that card is in the DOM.
  const press = (desk: "owner" | "visitor") => {
    const seen: (boolean | null)[] = [];
    const before = [line("a", c0, 0)];
    const after = [...before, line("b", c1, 0)];
    const onMoreGone = vi.fn(() => {
      seen.push(!!document.querySelector('[data-box-copy="b"]'));
    });
    const view = (copies: Copy[], truncated: boolean) => (
      <Theme>
        <DndContext>
          {desk === "owner" ? (
            <BoxDesk box={BOX} copies={copies} cards={byId} truncated={truncated} found={null} draggingId={null} onPlace={vi.fn(async (c: Copy) => c.id)} onOpen={vi.fn()} onMore={vi.fn()} onMoreGone={onMoreGone} />
          ) : (
            <ReadOnlyBoxDesk box={BOX} copies={copies} cards={byId} truncated={truncated} onOpen={vi.fn()} onMore={vi.fn()} onMoreGone={onMoreGone} />
          )}
        </DndContext>
      </Theme>
    );
    const { rerender } = render(view(before, true));
    screen.getByRole("button", { name: "Dig deeper into Show box" }).focus();
    rerender(view(after, false));
    return { onMoreGone, seen };
  };

  it.each(["owner", "visitor"] as const)("%s: tells the page only once the added card is drawn", async (desk) => {
    const { onMoreGone, seen } = press(desk);
    await act(async () => {});
    expect(onMoreGone).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([true]);
  });

  it.each(["owner", "visitor"] as const)("%s: tells the page when no card was added, once the desk has caught up", async (desk) => {
    const onMoreGone = vi.fn();
    const copies = [line("a", c0, 0)];
    const view = (truncated: boolean) => (
      <Theme>
        <DndContext>
          {desk === "owner" ? (
            <BoxDesk box={BOX} copies={copies} cards={byId} truncated={truncated} found={null} draggingId={null} onPlace={vi.fn(async (c: Copy) => c.id)} onOpen={vi.fn()} onMore={vi.fn()} onMoreGone={onMoreGone} />
          ) : (
            <ReadOnlyBoxDesk box={BOX} copies={copies} cards={byId} truncated={truncated} onOpen={vi.fn()} onMore={vi.fn()} onMoreGone={onMoreGone} />
          )}
        </DndContext>
      </Theme>
    );
    const { rerender } = render(view(true));
    screen.getByRole("button", { name: "Dig deeper into Show box" }).focus();
    rerender(view(false));
    await act(async () => {});
    expect(onMoreGone).toHaveBeenCalledTimes(1);
  });
});

describe("an open box", () => {
  it("draws five rows, each counting its cards, and the strip for cards in no row", () => {
    renderBox([line("a", c0, 0), line("b", c1, 0, { quantity: 3 }), line("c", c2, 4), line("d", c2)]);
    const region = screen.getByRole("region", { name: "Show box, open" });
    const rows = within(region).getAllByRole("group");
    expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual([
      "Row 1, 4 cards",
      "Row 2, 0 cards",
      "Row 3, 0 cards",
      "Row 4, 0 cards",
      "Row 5, 1 card",
    ]);
    const strip = screen.getByRole("group", { name: "Not sorted into a row yet" });
    expect(within(strip).getAllByRole("button", { name: /Playoff Contenders/ })).toHaveLength(1);
  });

  it("stands a row's cards in box order (set year, set name, natural number, variant) whatever order they came in", () => {
    const [a, b, c] = [c0, c1, c2];
    // Same set: the number decides, and a stack stays one line.
    const lines = [line("late", c, 0), line("early", a, 0, { quantity: 2 }), line("mid", b, 0)];
    renderBox(lines);
    const row = screen.getByRole("group", { name: /^Row 1,/ });
    const ids = [...row.querySelectorAll<HTMLElement>("[data-box-copy]")].map((el) => el.getAttribute("data-box-copy"));
    expect(ids).toEqual(["early", "mid", "late"]);
  });

  it("says an empty box is empty, and a sorted one is all sorted", () => {
    renderBox([]);
    expect(screen.getByText(/This box is empty/)).toBeTruthy();
    cleanup();
    renderBox([line("a", c0, 1)]);
    expect(screen.getByText(/All sorted/)).toBeTruthy();
  });

  it("names an empty row for what to do", () => {
    renderBox([line("a", c0, 1)]);
    expect(screen.getAllByText(/^Empty\. Drag a card in, or pick Row \d under one\.$/)).toHaveLength(4);
  });

  it("opens the card drawer on a card's line when pressed", () => {
    const { onOpen } = renderBox([line("a", c0, 1)]);
    fireEvent.click(cardButton(/Playoff Contenders/));
    expect(onOpen).toHaveBeenCalledWith(c0, expect.objectContaining({ id: "a" }));
  });

  it("offers Dig deeper only when the box holds more than is loaded", () => {
    const { onMore } = renderBox([line("a", c0, 1)], undefined, { truncated: true });
    fireEvent.click(screen.getByRole("button", { name: "Dig deeper into Show box" }));
    expect(onMore).toHaveBeenCalled();
    cleanup();
    renderBox([line("a", c0, 1)]);
    expect(screen.queryByRole("button", { name: /Dig deeper/ })).toBeNull();
  });

  it("Dig deeper says it is busy while its page loads, and only then (NEO-815)", () => {
    renderBox([line("a", c0, 1)], undefined, { truncated: true });
    expect(screen.getByRole("button", { name: "Dig deeper into Show box" }).hasAttribute("aria-busy")).toBe(false);
    cleanup();
    renderBox([line("a", c0, 1)], undefined, { truncated: true, loadingMore: true });
    expect(screen.getByRole("button", { name: "Dig deeper into Show box" }).getAttribute("aria-busy")).toBe("true");
  });

  it("tells the page when Dig deeper leaves while it held focus, and stays quiet when it did not (NEO-815)", () => {
    const onMoreGone = vi.fn();
    const copies = [line("a", c0, 1)];
    const open = (truncated: boolean) => (
      <Theme>
        <DndContext>
          <BoxDesk
            box={BOX}
            copies={copies}
            cards={byId}
            truncated={truncated}
            found={null}
            draggingId={null}
            onPlace={vi.fn(async (c: Copy) => c.id)}
            onOpen={vi.fn()}
            onMore={vi.fn()}
            onMoreGone={onMoreGone}
          />
        </DndContext>
      </Theme>
    );
    const { rerender } = render(open(true));
    // Dig deeper leaves with focus elsewhere: nothing to park.
    rerender(open(false));
    expect(onMoreGone).not.toHaveBeenCalled();
    rerender(open(true));
    screen.getByRole("button", { name: "Dig deeper into Show box" }).focus();
    rerender(open(false));
    expect(onMoreGone).toHaveBeenCalledTimes(1);
  });
});

describe("moving a card between rows", () => {
  const sortedCard = (re = /Playoff Contenders/) => cardButton(re);

  it("the row picker puts the card in that row, or out of every row", () => {
    const { onPlace } = renderBox([line("a", c0, 1)]);
    const pick = screen.getByRole("combobox", { name: /^Row for / }) as HTMLSelectElement;
    expect(pick.value).toBe("1");
    fireEvent.change(pick, { target: { value: "3" } });
    expect(onPlace).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), 3);
    fireEvent.change(pick, { target: { value: "" } });
    expect(onPlace).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), null);
  });

  it("a card in no row reads 'Not in a row' in its picker", () => {
    renderBox([line("a", c0)]);
    expect((screen.getByRole("combobox", { name: /^Row for / }) as HTMLSelectElement).value).toBe("");
  });

  it("Alt+ArrowDown hops one row toward the back", () => {
    const { onPlace } = renderBox([line("a", c0, 1)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowDown", altKey: true });
    expect(onPlace).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), 2);
  });

  it("Alt+ArrowUp hops one row toward the front", () => {
    const { onPlace } = renderBox([line("a", c0, 3)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowUp", altKey: true });
    expect(onPlace).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), 2);
  });

  it("hopping past Row 5 puts the card on the table (out of every row)", () => {
    const { onPlace } = renderBox([line("a", c0, 4)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowDown", altKey: true });
    expect(onPlace).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), null);
  });

  it("hopping up from the table lands in Row 5", () => {
    const { onPlace } = renderBox([line("a", c0)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowUp", altKey: true });
    expect(onPlace).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), 4);
  });

  it("does nothing at the front (up from Row 1) or on the table (down from it)", () => {
    const { onPlace } = renderBox([line("a", c0, 0)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowUp", altKey: true });
    expect(onPlace).not.toHaveBeenCalled();
    cleanup();
    const second = renderBox([line("a", c0)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowDown", altKey: true });
    expect(second.onPlace).not.toHaveBeenCalled();
  });

  it("plain arrows (no Alt) do not hop", () => {
    const { onPlace } = renderBox([line("a", c0, 1)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowDown" });
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("a slot past the box's rows counts as the table when hopping", () => {
    const { onPlace } = renderBox([line("a", c0, 9)]);
    fireEvent.keyDown(sortedCard(), { key: "ArrowUp", altKey: true });
    expect(onPlace).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), 4);
  });

  it("puts the keyboard on the card in its new row (the line it became)", async () => {
    let copies = [line("a", c0, 1)];
    const onPlace = vi.fn(async (copy: Copy, row: number | null) => {
      copies = [{ ...copy, ...(row === null ? { slot: undefined } : { slot: row }) }];
      rerender();
      return copy.id;
    });
    const view = (cs: Copy[]) => (
      <Theme>
        <DndContext>
          <BoxDesk box={BOX} copies={cs} cards={byId} truncated={false} found={null} draggingId={null} onPlace={onPlace} onOpen={vi.fn()} onMore={vi.fn()} />
        </DndContext>
      </Theme>
    );
    const { rerender: rr } = render(view(copies));
    function rerender() {
      rr(view(copies));
    }
    const before = sortedCard();
    before.focus();
    await act(async () => {
      fireEvent.keyDown(before, { key: "ArrowDown", altKey: true });
    });
    await waitFor(() => expect(document.activeElement).toBe(sortedCard()));
    expect(within(screen.getByRole("group", { name: /^Row 3,/ })).getByRole("button", { name: /Playoff Contenders/ })).toBe(
      document.activeElement,
    );
  });

  describe("a pick that resolves later (NEO-804)", () => {
    // A header button beside the desk stands for Share / Box settings.
    function renderSlow() {
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const view = (cs: Copy[]) => (
        <Theme>
          <button type="button">Share</button>
          <DndContext>
            <BoxDesk
              box={BOX}
              copies={cs}
              cards={byId}
              truncated={false}
              found={null}
              draggingId={null}
              onPlace={onPlace}
              onOpen={vi.fn()}
              onMore={vi.fn()}
            />
          </DndContext>
        </Theme>
      );
      const onPlace = vi.fn(async (copy: Copy, row: number | null) => {
        await gate;
        rr(view([{ ...copy, slot: row ?? undefined }]));
        return copy.id;
      });
      const { rerender: rr } = render(view([line("a", c0, 1)]));
      return { release, share: screen.getByRole("button", { name: "Share" }) };
    }
    const pick = () => screen.getByRole("combobox", { name: /^Row for / });

    it("puts the keyboard on the card's picker when focus stayed in the desk", async () => {
      const { release } = renderSlow();
      pick().focus();
      fireEvent.change(pick(), { target: { value: "3" } });
      await act(async () => release());
      await waitFor(() => expect(document.activeElement).toBe(pick()));
      expect(within(screen.getByRole("group", { name: /^Row 4,/ })).getByRole("combobox")).toBe(document.activeElement);
    });

    it("leaves focus alone when it moved out of the desk before the move resolved", async () => {
      const { release, share } = renderSlow();
      pick().focus();
      fireEvent.change(pick(), { target: { value: "3" } });
      share.focus();
      await act(async () => release());
      await waitFor(() =>
        expect(within(screen.getByRole("group", { name: /^Row 4,/ })).getByRole("combobox")).toBeTruthy(),
      );
      expect(document.activeElement).toBe(share);
    });
  });

  it("does not move focus when the write is refused", async () => {
    const onPlace = vi.fn(async (_c: Copy, _row: number | null) => null);
    renderBox([line("a", c0, 1)], onPlace);
    const el = sortedCard();
    el.focus();
    await act(async () => {
      fireEvent.keyDown(el, { key: "ArrowDown", altKey: true });
    });
    expect(document.activeElement).toBe(el);
  });
});

describe("the box on the page (demo store)", () => {
  beforeEach(() => window.sessionStorage.clear());
  afterEach(() => window.sessionStorage.clear());

  function renderPage(start: string) {
    return render(
      <Theme>
        <MemoryRouter initialEntries={[start]}>
          <Routes>
            <Route path="/inventory" element={<FinalCollectionPage surface="inventory" />} />
          </Routes>
        </MemoryRouter>
      </Theme>,
    );
  }

  it("opens the Show box with its unsorted strip, and Alt+ArrowUp from the table lands the card in Row 5 and keeps the keyboard on it", async () => {
    renderPage("/inventory?tab=boxes&b=box-show");
    const region = await screen.findByRole("region", { name: "Show box, open" });
    const strip = screen.getByRole("group", { name: "Not sorted into a row yet" });
    const unsorted = [...strip.querySelectorAll<HTMLElement>("[data-box-copy]")];
    expect(unsorted.length).toBeGreaterThan(0);

    const target = unsorted[0];
    const id = target.getAttribute("data-box-copy")!;
    target.focus();
    await act(async () => {
      fireEvent.keyDown(target, { key: "ArrowUp", altKey: true });
    });
    await waitFor(() => {
      const moved = region.querySelector<HTMLElement>(`[data-box-copy="${CSS.escape(id)}"]`);
      expect(moved?.closest('[role="group"]')?.getAttribute("aria-label")).toMatch(/^Row 5,/);
    });
    await waitFor(() => expect(document.activeElement?.getAttribute("data-box-copy")).toBe(id));
  });
});

describe("an open box sorted by set (NEO-765)", () => {
  const pick = (id: string) => demoCard(id)!;
  const sortedCards = [
    pick("1996-playoff-contenders:base:1"),
    pick("1996-97-upper-deck-hockey:base:1"),
    pick("1996-playoff-contenders:pennant-flyers:1"),
    pick("1996-playoff-contenders:blue-foil:1"),
  ];
  const sortedById = new Map(sortedCards.map((c) => [c.id, c]));
  const sortedLines = sortedCards.map((c, i) => line(`s${i}`, c, i % 2));

  function renderSorted(copies: Copy[], cardsById = sortedById) {
    const onPlace = vi.fn(async (c: Copy) => c.id);
    render(
      <Theme>
        <DndContext>
          <BoxDesk box={{ ...BOX, sortBySet: true }} sorted copies={copies} cards={cardsById} truncated={false} found={null} draggingId={null} onPlace={onPlace} onOpen={vi.fn()} onMore={vi.fn()} />
        </DndContext>
      </Theme>,
    );
    return { onPlace };
  }

  it("flows the set, insert and parallel dividers in walking order between the cards", () => {
    renderSorted(sortedLines);
    // The cards are list items too; only a divider carries a label.
    expect(screen.getAllByRole("listitem").map((li) => li.getAttribute("aria-label")).filter(Boolean)).toEqual([
      "Set divider: 1996 Playoff Contenders",
      "Parallel divider: Blue Foil",
      "Insert divider: Pennant Flyers",
      "Set divider: 1996-97 Upper Deck",
    ]);
  });

  it("draws five rows that count cards only, with no row picker, no unsorted strip and no Alt+Arrow hint", () => {
    renderSorted(sortedLines);
    const rows = screen.getAllByRole("group").map((r) => r.getAttribute("aria-label")!);
    expect(rows).toHaveLength(5);
    rows.forEach((label, i) => expect(label).toMatch(new RegExp(`^Row ${i + 1}, \\d+ cards?$`)));
    const counted = rows.reduce((n, label) => n + Number(/, (\d+) card/.exec(label)![1]), 0);
    expect(counted).toBe(4);
    expect(screen.queryByRole("combobox", { name: /^Row for / })).toBeNull();
    expect(screen.queryByText("Not sorted into a row yet")).toBeNull();
    expect(screen.queryByRole("group", { name: "Not sorted into a row yet" })).toBeNull();
    expect(document.querySelector("[aria-keyshortcuts]")).toBeNull();
  });

  it("Alt+ArrowDown on a card does not move it", () => {
    const { onPlace } = renderSorted(sortedLines);
    fireEvent.keyDown(screen.getAllByRole("button", { name: /Playoff Contenders/ })[0], { key: "ArrowDown", altKey: true });
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("an empty box says so in Row 1 only, and still draws five rows", () => {
    renderSorted([]);
    const note = "This box is empty. Hunt for a card below and drop it in the box.";
    expect(screen.getAllByText(note)).toHaveLength(1);
    const rows = screen.getAllByRole("group");
    expect(rows).toHaveLength(5);
    expect(within(rows[0]).getByText(note)).toBeTruthy();
    expect(screen.queryByRole("listitem")).toBeNull();
  });
});

describe("a box for a visitor (NEO-804)", () => {
  /** Outside any DndContext: a visitor's box owns no drag or drop. */
  function renderVisitor(copies: Copy[], extra: Partial<Parameters<typeof ReadOnlyBoxDesk>[0]> = {}) {
    const props = { onOpen: vi.fn(), onMore: vi.fn() };
    render(
      <Theme>
        <ReadOnlyBoxDesk box={BOX} copies={copies} cards={byId} truncated={false} {...props} {...extra} />
      </Theme>,
    );
    return props;
  }

  it("draws only the rows that hold something, each with its count, and a card press opens that copy", () => {
    const { onOpen } = renderVisitor([line("a", c0, 0), line("b", c1, 0, { quantity: 3 }), line("c", c2, 4)]);
    const region = screen.getByRole("region", { name: "Show box, open" });
    // Rows 2 to 4 are empty: a visitor never sees them, or their "0".
    expect(within(region).getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Row 1, 4 cards", "Row 5, 1 card"]);
    expect(region.textContent).not.toContain("Row 2");
    expect(region.textContent).not.toMatch(/(^|\D)0(\D|$)/);
    fireEvent.click(cardButton(new RegExp(c2.players[0].name)));
    expect(onOpen).toHaveBeenCalledWith(c2, expect.objectContaining({ id: "c" }));
  });

  it("gives a visitor no row picker, no Alt+arrows, no drop wording and no empty-row coaching", () => {
    renderVisitor([line("a", c0, 0), line("b", c1)]);
    expect(screen.queryByRole("combobox")).toBeNull();
    const card = cardButton(new RegExp(c0.players[0].name));
    expect(card.getAttribute("aria-keyshortcuts")).toBeNull();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/Drag a card|Hunt for a card|pick Row/);
  });

  it("shows cards in no row as plain cards under the rows, with no heading, only when there are some", () => {
    renderVisitor([line("a", c0, 0)]);
    expect(screen.queryByRole("group", { name: "Cards not in a row" })).toBeNull();
    cleanup();
    renderVisitor([line("a", c0, 0), line("b", c1)]);
    expect(within(screen.getByRole("group", { name: "Cards not in a row" })).getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Row 1, 1 card" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("Not sorted into a row yet");
    expect(screen.queryByRole("group", { name: "Not sorted into a row yet" })).toBeNull();
  });

  it("when every card is in no row the visitor sees just the cards: no rows, no heading, no kraft box", () => {
    renderVisitor([line("a", c0), line("b", c1)]);
    expect(screen.queryByRole("group", { name: /^Row / })).toBeNull();
    // No rows, so nothing for the group to be "not in": it carries no label.
    expect(screen.queryByRole("group", { name: "Cards not in a row" })).toBeNull();
    expect(screen.queryByRole("group", { name: /^Cards/ })).toBeNull();
    expect(document.querySelector("[role='group'][aria-label]")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Show box, open" })).getAllByRole("button")).toHaveLength(2);
    expect(document.body.textContent).not.toContain("Not sorted into a row yet");
    expect(document.querySelector(".nb-box")).toBeNull();
    expect(document.querySelector(".nb-box-unsorted")).toBeNull();
  });

  it("a box sorted by set drops its empty rows too, and keeps its set dividers", () => {
    renderVisitor([line("a", c0, 1), line("b", c1, 3)], { sorted: true });
    const rows = screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => !/, 0 cards$/.test(r ?? ""))).toBe(true);
    expect(screen.getAllByRole("listitem", { name: /^Set divider: / }).length).toBeGreaterThan(0);
  });

  it("Dig deeper only while there is more", () => {
    renderVisitor([line("a", c0, 0)]);
    expect(screen.queryByRole("button", { name: /Dig deeper/ })).toBeNull();
    cleanup();
    const { onMore } = renderVisitor([line("a", c0, 0)], { truncated: true });
    fireEvent.click(screen.getByRole("button", { name: "Dig deeper into Show box" }));
    expect(onMore).toHaveBeenCalledTimes(1);
  });
});
