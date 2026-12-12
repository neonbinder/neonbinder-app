import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import type { DragEndEvent } from "@dnd-kit/core";
import FinalCollectionPage from "./FinalCollectionPage";
import { demoCard } from "./data/demoStore";
import { initialCollectionState, SHOW_BOX_ID } from "./store";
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
 * NEO-765 — dropping a hunted card on a box sorted by set: the box has no
 * rows, so a card it already holds once is only shown (no write), and a drop
 * on nothing names the box. Through the page (real demo store).
 */

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  drag.end = null;
});

const statusSays = (re: RegExp) => screen.getAllByRole("status").some((s) => re.test(s.textContent ?? ""));
const afterFrame = () => act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });

/** A Show box card held exactly once in the box. */
function heldOnce() {
  const copies = initialCollectionState().copies;
  const copy = copies.find(
    (c) => c.homeId === SHOW_BOX_ID && copies.filter((o) => o.homeId === SHOW_BOX_ID && o.cardId === c.cardId).length === 1,
  )!;
  return { copy, card: demoCard(copy.cardId)! };
}

/** NEO-804: Sort by set lives in the box's settings dialog; flip it there and close the dialog. */
async function sortBoxBySet() {
  fireEvent.click(await screen.findByRole("button", { name: "Box settings" }));
  const dialog = screen.getByRole("dialog", { name: "Show box settings" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Sort by set" }));
  await waitFor(() => expect((within(dialog).getByRole("checkbox", { name: "Sort by set" }) as HTMLInputElement).checked).toBe(true));
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

async function openSortedBoxHunting(cardId: string) {
  const card = demoCard(cardId)!;
  render(
    <Theme>
      <MemoryRouter initialEntries={[`/inventory?tab=boxes&b=${SHOW_BOX_ID}`]}>
        <Routes>
          <Route path="/inventory" element={<FinalCollectionPage surface="inventory" />} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
  await sortBoxBySet();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: `${card.set.name} ${card.players[0].name}` } });
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^Find / }).length).toBeGreaterThan(0));
  return card;
}

describe("dropping a hunted card on a box sorted by set", () => {
  it("a card the box holds once writes nothing, and the box rings that card", async () => {
    const { copy, card } = heldOnce();
    await openSortedBoxHunting(card.id);
    const before = document.querySelectorAll("[data-box-copy]").length;
    act(() => {
      drag.end!({ active: { id: `card:${card.id}` }, over: { id: rowDropId(SHOW_BOX_ID, 2) } } as unknown as DragEndEvent);
    });
    await afterFrame();
    const ringed = document.querySelector<HTMLElement>('[data-found="true"]');
    expect(ringed?.getAttribute("data-box-copy")).toBe(copy.id);
    expect(document.querySelectorAll("[data-box-copy]").length).toBe(before);
    expect(statusSays(/Moved|Added|filed/i)).toBe(false);
  });

  it("a drop on nothing says Missed and names the box, not a row", async () => {
    const { card } = heldOnce();
    await openSortedBoxHunting(card.id);
    act(() => {
      drag.end!({ active: { id: `card:${card.id}` }, over: null } as unknown as DragEndEvent);
    });
    await waitFor(() =>
      expect(statusSays(new RegExp(`^Missed! Drop .+ on the box, or press Slot in\\.$`))).toBe(true),
    );
  });

  it("the hunt tray says to drag a card into the box, not a row, and the unsorted box keeps its wording", async () => {
    const copies = initialCollectionState().copies;
    const absent = copies.find((c) => c.homeId !== SHOW_BOX_ID && !copies.some((o) => o.homeId === SHOW_BOX_ID && o.cardId === c.cardId))!;
    const card = demoCard(absent.cardId)!;
    const query = `${card.set.name} ${card.players[0].name}`;
    render(
      <Theme>
        <MemoryRouter initialEntries={[`/inventory?tab=boxes&b=${SHOW_BOX_ID}`]}>
          <Routes>
            <Route path="/inventory" element={<FinalCollectionPage surface="inventory" />} />
          </Routes>
        </MemoryRouter>
      </Theme>,
    );
    const hunt = await screen.findByRole("searchbox");
    fireEvent.change(hunt, { target: { value: query } });
    await waitFor(() => expect(statusSays(/in the catalog: drag one into a row, or press Slot in\./)).toBe(true));
    await sortBoxBySet();
    await waitFor(() => expect(statusSays(/in the catalog: drag one into the box, or press Slot in\./)).toBe(true));
  });
});
