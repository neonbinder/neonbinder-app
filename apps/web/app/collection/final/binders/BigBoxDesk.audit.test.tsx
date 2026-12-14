import { useEffect, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { Theme } from "@radix-ui/themes";
import { demoCard } from "../data/demoStore";
import type { Card, Copy } from "../data/types";
import { BigBoxDesk, ReadOnlyBigBoxDesk } from "./BigBoxDesk";
import type { BigBoxModel, BigBoxWindow, PileKey } from "./bigBoxTypes";

/**
 * NEO-815 audit — the desk's Show more speaks (loading, how many landed, a page that failed), its pending focus is let
 * go when nothing landed, the keyboard is brought into view clear of the hunt tray, the visitor's loose cards carry
 * the visitor's name, and the status line is on the page before it has anything to say.
 */

const BOX = { id: "box1", name: "Big box", count: { copies: 2400, lines: 2400 } };
const card = demoCard("1996-playoff-contenders:base:1")!;
const cardsById: ReadonlyMap<string, Card> = new Map([[card.id, card]]);
const line = (id: string): Copy => ({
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
  slot: 1,
});
const copies = (n: number): Copy[] => Array.from({ length: n }, (_, i) => line(`c${i}`));

const ROW2: PileKey = { kind: "row", slot: 1 };
const LOOSE: PileKey = { kind: "row", slot: null };
const totals = [
  { slot: 0, lines: 700, copies: 700 },
  { slot: 1, lines: 1000, copies: 1000 },
  { slot: 2, lines: 0, copies: 0 },
  { slot: 3, lines: 0, copies: 0 },
  { slot: 4, lines: 0, copies: 0 },
  { slot: null, lines: 60, copies: 60 },
];

type Win = Partial<BigBoxWindow> | null;

/** What a test does to the store the desk reads: the next state of the window, as the store would publish it. */
interface Drive {
  set(win: Win): void;
}
const drive: Drive = { set: () => undefined };

/**
 * A store that, like the real one, marks the window loading in the same update as the press, so the desk never sees
 * a press that did nothing. The test then publishes what the pages did.
 */
function Harness({ start, pile, visitor = false, spread, row2 }: { start: Win; pile: PileKey; visitor?: boolean; spread?: () => void; row2?: number }) {
  const [win, setWin] = useState<Win>(start);
  useEffect(() => {
    drive.set = (next) => act(() => setWin(next));
  }, []);
  const model: BigBoxModel = {
    sections: { state: "built", rows: row2 === undefined ? totals : totals.map((t) => (t.slot === 1 ? { ...t, lines: row2, copies: row2 } : t)), sections: null, version: 1 },
    labels: new Map(),
    fronts: new Map(),
    window: win ? { pile, fromSet: null, copies: [], cards: cardsById, done: false, loading: false, ...win } : null,
    spread: (p) => {
      spread?.();
      setWin(p ? { copies: [] } : null);
    },
    showMore: () => setWin((w) => (w ? { ...w, loading: true } : w)),
  };
  return (
    <Theme>
      <DndContext>
        {visitor ? (
          <ReadOnlyBigBoxDesk box={BOX} sorted={false} model={model} found={null} onOpen={() => undefined} />
        ) : (
          <BigBoxDesk box={BOX} sorted={false} model={model} found={null} onOpen={() => undefined} onPlace={async (c) => c.id} />
        )}
      </DndContext>
    </Theme>
  );
}

/** A desk whose store is no longer in the way: the building state, static. */
function Building({ visitor }: { visitor: boolean }) {
  const model: BigBoxModel = {
    sections: { state: "building", sortedLines: 10, totalLines: 100 },
    labels: new Map(),
    fronts: new Map(),
    window: null,
    spread: () => undefined,
    showMore: () => undefined,
  };
  return (
    <Theme>
      <DndContext>
        {visitor ? (
          <ReadOnlyBigBoxDesk box={BOX} sorted={false} model={model} found={null} onOpen={() => undefined} />
        ) : (
          <BigBoxDesk box={BOX} sorted={false} model={model} found={null} onOpen={() => undefined} onPlace={async (c) => c.id} />
        )}
      </DndContext>
    </Theme>
  );
}

const status = () => document.querySelector("p[role=status]")!.textContent;
const showMore = () => screen.getByRole("button", { name: "Show more of Row 2" });
const copyEl = (id: string) => document.querySelector<HTMLElement>(`[data-box-copy="${id}"]`);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Show more says what it is doing", () => {
  it("says it is loading, then how many cards landed, and puts the keyboard on the first of them", () => {
    render(<Harness start={{ copies: copies(2) }} pile={ROW2} />);
    fireEvent.click(showMore());
    expect(status()).toBe("Loading more of Row 2…");
    // A visible busy state that keeps the keyboard where it is: aria-disabled, never the native attribute.
    expect(showMore().getAttribute("aria-busy")).toBe("true");
    expect(showMore().getAttribute("aria-disabled")).toBe("true");
    expect((showMore() as HTMLButtonElement).disabled).toBe(false);
    drive.set({ copies: copies(2), loading: true });
    expect(status()).toBe("Loading more of Row 2…");
    drive.set({ copies: copies(5) });
    expect(status()).toBe("3 more cards.");
    expect(document.activeElement).toBe(copyEl("c2"));
    expect(showMore().getAttribute("aria-busy")).toBeNull();
    expect(showMore().getAttribute("aria-disabled")).toBeNull();
  });

  it("says one card in the singular", () => {
    render(<Harness start={{ copies: copies(2) }} pile={ROW2} />);
    fireEvent.click(showMore());
    drive.set({ copies: copies(3), done: true });
    expect(status()).toBe("1 more card.");
  });

  it("says so when the page failed, lets the pending focus go, and does not pull the keyboard later", () => {
    render(<Harness start={{ copies: copies(2) }} pile={ROW2} />);
    fireEvent.click(showMore());
    drive.set({ copies: copies(2), loading: false });
    expect(status()).toBe("Couldn't load more. Try again.");
    // Cards that arrive some other way (a re-read) are not a Show more landing: focus stays where the collector put it.
    showMore().focus();
    drive.set({ copies: copies(4), loading: false });
    expect(document.activeElement).toBe(showMore());
    expect(status()).toBe("Couldn't load more. Try again.");
  });

  it("does not say it failed when a re-read reset the window under the press, and does not pull the keyboard later", () => {
    render(<Harness start={{ copies: copies(2) }} pile={ROW2} />);
    fireEvent.click(showMore());
    expect(status()).toBe("Loading more of Row 2…");
    // The window was read again from the start (a line moved under it): it holds fewer lines than the press began with.
    drive.set({ copies: [], loading: false });
    expect(status()).toBe("");
    // The lines read back in are not the press landing: focus stays where the collector put it.
    screen.getByRole("button", { name: "Row 2, 1000 cards" }).focus();
    drive.set({ copies: copies(4), loading: false });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Row 2, 1000 cards" }));
    expect(status()).toBe("");
  });

  it("takes Show more away once the window holds every line the counts give the pile, before the read says it is done", () => {
    // Row 2 holds 250 lines: 200 loaded, then the last 50 land with the read not yet done.
    render(<Harness start={{ copies: copies(200) }} pile={ROW2} row2={250} />);
    fireEvent.click(showMore());
    drive.set({ copies: copies(250), done: false });
    expect(status()).toBe("50 more cards.");
    expect(screen.queryByRole("button", { name: /^Show more/ })).toBeNull();
  });

  it("still offers Show more one line short of the total the counts give the pile", () => {
    render(<Harness start={{ copies: copies(249) }} pile={ROW2} row2={250} />);
    expect(showMore()).toBeTruthy();
  });

  it("does not say it failed when the pile ended without a new card; the keyboard goes back to the row's button", () => {
    render(<Harness start={{ copies: copies(2) }} pile={ROW2} />);
    fireEvent.click(showMore());
    drive.set({ copies: copies(2), done: true });
    expect(status()).toBe("");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Row 2, 1000 cards" }));
  });
});

describe("the keyboard is brought into view", () => {
  it("scrolls the nearest edge after a park: the loose pile's chip, the first card Show more added", () => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);
    render(<Harness start={null} pile={LOOSE} />);
    fireEvent.click(screen.getByRole("button", { name: "Not sorted into a row yet, 60 cards" }));
    const chip = screen.getByRole("button", { name: "Not sorted into a row yet, 60 cards" });
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(chip);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    drive.set({ copies: copies(2) });
    scroll.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Show more of Not sorted into a row yet" }));
    drive.set({ copies: copies(4) });
    expect(document.activeElement).toBe(copyEl("c2"));
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  });
});

describe("a visitor's loose cards", () => {
  it("are called Cards not in a row on the pile, the chip and the status, which reads in the plural", () => {
    render(<Harness start={null} pile={LOOSE} visitor />);
    expect(screen.getByRole("group", { name: "Cards not in a row" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cards not in a row, 60 cards" }));
    expect(status()).toBe("Cards not in a row are spread out.");
    drive.set({ copies: copies(2) });
    const chip = screen.getByRole("button", { name: "Cards not in a row, 60 cards" });
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Show more of Cards not in a row" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Not sorted into a row yet/ })).toBeNull();
  });

  it("keeps a row's status singular, and the owner's desk keeps its own name for the loose cards", () => {
    const visitor = render(<Harness start={null} pile={ROW2} visitor />);
    fireEvent.click(screen.getByRole("button", { name: "Row 2, 1000 cards" }));
    expect(status()).toBe("Row 2 is spread out.");
    visitor.unmount();
    render(<Harness start={null} pile={LOOSE} />);
    fireEvent.click(screen.getByRole("button", { name: "Not sorted into a row yet, 60 cards" }));
    expect(status()).toBe("Not sorted into a row yet is spread out.");
  });
});

describe("the live status is on the page before it has a line", () => {
  it("is drawn empty on the first render (no effects) and told Sorting the box… after, in both desks", () => {
    for (const visitor of [false, true]) {
      // Before any effect has run the region is there and says nothing, so a screen reader sees it change.
      expect(renderToStaticMarkup(<Building visitor={visitor} />)).toContain('<p role="status" class="sr-only"></p>');
      const r = render(<Building visitor={visitor} />);
      expect(status()).toBe("Sorting the box…");
      r.unmount();
    }
  });
});
