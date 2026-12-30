import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import type { DragEndEvent } from "@dnd-kit/core";
import type { ReactNode } from "react";
import FinalCollectionPage from "./FinalCollectionPage";
import { DemoCollectionProvider, demoCard } from "./data/demoStore";
import { cardLabel } from "./data/labels";
import { CollectionStoreContext, useCollectionStore } from "./data/store";
import { initialCollectionState, MAIN_BINDER_ID, SHOW_BOX_ID, UNSORTED_BOX_ID } from "./store";
import { rowDropId } from "./binders/dnd";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));

// happy-dom cannot drive a pointer drag, so the page's DndContext hands its
// `onDragEnd` out and the test calls it with the event dnd-kit would send.
const drag = vi.hoisted(() => ({ end: null as null | ((e: DragEndEvent) => void) }));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      drag.end = props.onDragEnd as (e: DragEndEvent) => void;
      return <actual.DndContext {...props} />;
    },
  };
});

/**
 * NEO-844 — My Boxes' hunt tray files a new copy into a box only with the
 * common price for the card's variant. Slot in, Add another and a drop on a
 * row all come through one door; each is held with the note and the quick
 * choices by the tray, what was typed stays, and the add is the collector
 * pressing again. A binder is never held. Through the page (real demo store).
 */

/** The page's own default demo key (the visitor's, not the public one). */
const DEMO_KEY = "nb-collection-final";

/** A visitor who has set no common price on any checklist (the demo seeds 25¢ on each). */
function withNoPrices() {
  window.sessionStorage.setItem(DEMO_KEY, JSON.stringify({ ...initialCollectionState(), commonPrices: {} }));
}

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  drag.end = null;
});

const statusSays = (re: RegExp) => screen.getAllByRole("status").some((s) => re.test(s.textContent ?? ""));
const afterFrame = () => act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });

/** A card held in no box at all, so the box's hunt offers it under Not in stock. */
function unboxedCard() {
  const state = initialCollectionState();
  const boxes = new Set(state.containers.filter((c) => c.kind === "box").map((c) => c.id));
  const copy = state.copies.find(
    (c) => !boxes.has(c.homeId) && !state.copies.some((o) => boxes.has(o.homeId) && o.cardId === c.cardId),
  )!;
  return demoCard(copy.cardId)!;
}

const query = (card: ReturnType<typeof unboxedCard>) => `${card.set.name} ${card.players[0].name}`;

function renderAt(start: string, surface?: "inventory", wrap?: (children: ReactNode) => ReactNode) {
  const page = <FinalCollectionPage surface={surface} />;
  return render(
    <Theme>
      <MemoryRouter initialEntries={[start]}>
        <Routes>
          <Route path="/inventory" element={wrap ? wrap(page) : page} />
          <Route path="/collection" element={wrap ? wrap(page) : page} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
}

const hunt = () => screen.getByRole("searchbox", { name: "Hunt for one of your cards" }) as HTMLInputElement;

async function huntFor(card: ReturnType<typeof unboxedCard>) {
  fireEvent.change(hunt(), { target: { value: query(card) } });
  const catalog = await screen.findByRole("list", { name: /^Not in (stock|your binders yet)$/ });
  return within(catalog).getByRole("button", { name: `Slot in ${cardLabel(card)}` });
}

const choices = () => screen.queryByRole("group", { name: /^Quick common prices for / });

describe("a box add held for want of a common price (NEO-844)", () => {
  it("Slot in is held with the note and the choices by the tray; a pick sets it, and pressing Slot in again adds", async () => {
    withNoPrices();
    const card = unboxedCard();
    renderAt(`/inventory?tab=boxes&b=${UNSORTED_BOX_ID}`, "inventory");
    const slot = await huntFor(card);
    fireEvent.click(slot);
    // More than one box to file into: the tray asks where, and the answer is held.
    fireEvent.click(await screen.findByRole("button", { name: "This box" }));

    const group = await screen.findByRole("group", { name: /^Quick common prices for / });
    expect(screen.getByText(/^Price tag first! .* has no common price yet\. Set one to put it in a box\.$/)).toBeTruthy();
    expect(statusSays(/^Set a common price for .* first\.$/)).toBe(true);
    expect(statusSays(/^Added /)).toBe(false);
    // The note is a named group, and the choices are read with its words.
    const note = screen.getByRole("group", { name: "Price tag first" });
    expect(note.contains(group)).toBe(true);
    const reason = document.getElementById(group.getAttribute("aria-describedby") ?? "");
    expect(reason?.textContent).toMatch(/^Price tag first! .* has no common price yet/);
    // A 320 x 256 screen scrolls the tray inside itself instead of losing the controls under it.
    const scroller = group.closest(".overflow-y-auto");
    expect(scroller?.className).toContain("max-h-[min(85dvh,calc(100dvh-7rem))]");
    expect(scroller?.closest("section")?.getAttribute("aria-label")).toBe("Card hunt");
    // The quick prices, Other, and the demo's suggested one (NEO-1098) outside the group; the keyboard on the first, and what was typed stays.
    const picks = within(group).getAllByRole("button");
    expect(picks.map((b) => b.textContent)).toEqual(["18¢", "25¢", "99¢", "$2", "$5", "$10"]);
    expect(screen.getByRole("button", { name: /^Other common price for / }).textContent).toBe("Other");
    const suggested = within(note).getByRole("button", { name: /^Set the common price for .* to 35¢, the suggested common price$/ });
    expect(group.contains(suggested)).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(picks[0]));
    expect(hunt().value).toBe(query(card));

    fireEvent.click(picks[1]);
    await waitFor(() => expect(choices()).toBeNull());
    expect(screen.queryByText(/^Price tag first!/)).toBeNull();
    // Nothing went in by itself; the keyboard is back on the press that was held.
    expect(statusSays(/^Added /)).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: `Slot in ${cardLabel(card)}` })));

    fireEvent.click(document.activeElement as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "This box" }));
    await waitFor(() => expect(statusSays(/^Added .* to Unsorted$/)).toBe(true));
  });

  it("a card whose checklist has a price goes straight in, no note", async () => {
    const card = unboxedCard();
    renderAt(`/inventory?tab=boxes&b=${UNSORTED_BOX_ID}`, "inventory");
    const slot = await huntFor(card);
    // Wait for the prices to land: the demo answers at once, the real store a beat later.
    await afterFrame();
    fireEvent.click(slot);
    fireEvent.click(await screen.findByRole("button", { name: "This box" }));
    await waitFor(() => expect(statusSays(/^Added .* to Unsorted$/)).toBe(true));
    expect(choices()).toBeNull();
    expect(screen.queryByText(/^Price tag first!/)).toBeNull();
  });

  it("a drop on a row is refused with the same note, and nothing is added", async () => {
    withNoPrices();
    const card = unboxedCard();
    renderAt(`/inventory?tab=boxes&b=${SHOW_BOX_ID}`, "inventory");
    await huntFor(card);
    const before = document.querySelectorAll("[data-box-copy]").length;
    act(() => {
      drag.end!({ active: { id: `card:${card.id}` }, over: { id: rowDropId(SHOW_BOX_ID, 2) } } as unknown as DragEndEvent);
    });
    await screen.findByRole("group", { name: /^Quick common prices for / });
    expect(screen.getByText(/^Price tag first! /)).toBeTruthy();
    expect(statusSays(/^Set a common price for .* first\.$/)).toBe(true);
    expect(document.querySelectorAll("[data-box-copy]").length).toBe(before);
    expect(hunt().value).toBe(query(card));

    // Set it, drop again: the drop is the person doing it again.
    fireEvent.click(within(screen.getByRole("group", { name: /^Quick common prices for / })).getByRole("button", { name: /^Set the common price for .* to 99¢$/ }));
    await waitFor(() => expect(choices()).toBeNull());
    act(() => {
      drag.end!({ active: { id: `card:${card.id}` }, over: { id: rowDropId(SHOW_BOX_ID, 2) } } as unknown as DragEndEvent);
    });
    await waitFor(() => expect(statusSays(/^Added .* to Show box/)).toBe(true));
  });

  it("Never mind puts the note away, keeps the hunt, and the keyboard goes back to Slot in", async () => {
    withNoPrices();
    const card = unboxedCard();
    renderAt(`/inventory?tab=boxes&b=${SHOW_BOX_ID}`, "inventory");
    const slot = await huntFor(card);
    fireEvent.click(slot);
    fireEvent.click(await screen.findByRole("button", { name: "This box" }));
    await screen.findByRole("group", { name: /^Quick common prices for / });
    fireEvent.click(screen.getByRole("button", { name: "Never mind" }));
    await waitFor(() => expect(choices()).toBeNull());
    expect(hunt().value).toBe(query(card));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: `Slot in ${cardLabel(card)}` })));
  });

  it("Escape on a choice puts the note away too", async () => {
    withNoPrices();
    const card = unboxedCard();
    renderAt(`/inventory?tab=boxes&b=${SHOW_BOX_ID}`, "inventory");
    fireEvent.click(await huntFor(card));
    fireEvent.click(await screen.findByRole("button", { name: "This box" }));
    const group = await screen.findByRole("group", { name: /^Quick common prices for / });
    fireEvent.keyDown(within(group).getAllByRole("button")[0], { key: "Escape" });
    await waitFor(() => expect(choices()).toBeNull());
  });

  it("a binder is never held: with no common price a card still slots into a binder", async () => {
    withNoPrices();
    // A card held in a binder: Add another files a second copy, with no price set anywhere.
    const held = demoCard(initialCollectionState().copies.find((c) => c.homeId === MAIN_BINDER_ID)!.cardId)!;
    renderAt(`/collection?tab=binders&b=${MAIN_BINDER_ID}`);
    fireEvent.change(hunt(), { target: { value: query(held) } });
    const mine = await screen.findByRole("list", { name: "In your binders" });
    fireEvent.click(within(mine).getAllByRole("button", { name: /^Add another / })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "This binder" }));
    await waitFor(() => expect(statusSays(/^Added /)).toBe(true));
    expect(choices()).toBeNull();
  });

  it("while the common price is still loading nothing is added, and the tray says to try again", async () => {
    const card = unboxedCard();
    function Loading({ children }: { children: ReactNode }) {
      const base = useCollectionStore();
      const data = { ...base.data, useCommonPrices: () => undefined };
      return <CollectionStoreContext.Provider value={{ ...base, data }}>{children}</CollectionStoreContext.Provider>;
    }
    renderAt(`/inventory?tab=boxes&b=${UNSORTED_BOX_ID}`, "inventory", (page) => (
      <DemoCollectionProvider>
        <Loading>{page}</Loading>
      </DemoCollectionProvider>
    ));
    fireEvent.click(await huntFor(card));
    fireEvent.click(await screen.findByRole("button", { name: "This box" }));
    await waitFor(() => expect(statusSays(/^Checking the common price\. Try again in a moment\.$/)).toBe(true));
    expect(statusSays(/^Added /)).toBe(false);
    expect(choices()).toBeNull();
  });
});
