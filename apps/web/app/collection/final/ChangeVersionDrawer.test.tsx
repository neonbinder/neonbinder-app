import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { Theme } from "@radix-ui/themes";
import PublicCollectionDemo from "./PublicCollectionDemo";
import { demoOps, initialCollectionState, PUBLIC_STORAGE_KEY, type CollectionState } from "./store";

/**
 * NEO-946 — Change version from the card drawer, on the public demo (fixture
 * data; the Convex client module is mocked EMPTY, so reaching for it would
 * throw): the action on a line, the demo's versions and cards, and the drawer
 * landing on the copy under its new card with the keyboard on it.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({}));
/**
 * Draws the open card as the collector's own (a private card), or as one the
 * catalog no longer holds: the demo's store has neither.
 */
const own = vi.hoisted(() => ({ card: false, gone: false }));
vi.mock("./data/store", async (importOriginal) => {
  const real = await importOriginal<typeof import("./data/store")>();
  return {
    ...real,
    useCard: (id: string | null) => {
      const card = real.useCard(id);
      if (own.gone) return null;
      return own.card && card ? { ...card, own: { status: "waiting" as const, nbSet: true } } : card;
    },
  };
});

const DEMO = "/binder-tracking?demo=on";
const SHOW_BOX_COPY = initialCollectionState().copies.find((c) => c.quantity === 3)!;
/** Score Red #1 Mahomes: Lava has the same player at #1. */
const RED_MAHOMES = initialCollectionState().copies.find((c) => c.cardId === "2024-score-football:red:1")!;

let search = "";
let navigate: NavigateFunction;
const seen = (next: string, go: NavigateFunction) => {
  search = next;
  navigate = go;
};
function Where() {
  const at = useLocation().search;
  const go = useNavigate();
  useEffect(() => seen(at, go), [at, go]);
  return null;
}

function renderDrawer(cardId: string, state?: CollectionState) {
  if (state) window.sessionStorage.setItem(PUBLIC_STORAGE_KEY, JSON.stringify(state));
  render(
    <Theme>
      <MemoryRouter initialEntries={[`${DEMO}&tab=cards&detail=${cardId}`]}>
        <Where />
        <Routes>
          <Route path="/binder-tracking" element={<PublicCollectionDemo onExit={vi.fn()} keepParams={{ demo: "on" }} />} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
  return screen.getByRole("dialog");
}

const lineButtons = (drawer: HTMLElement) =>
  within(drawer).queryAllByRole("button", { name: /^Change version of / });
const buttonFor = (drawer: HTMLElement, copyId: string) =>
  lineButtons(drawer).find((b) => b.getAttribute("data-copy-version") === copyId)!;
const dialog = () => screen.getByRole("dialog", { name: "Change version" });
function pickVersion(name: RegExp) {
  act(() => within(dialog()).getByRole("combobox", { name: "Version" }).focus());
  fireEvent.mouseDown(within(screen.getByRole("listbox", { name: "Version suggestions" })).getByRole("option", { name }));
}
const said = (re: RegExp) => screen.getAllByRole("status").some((s) => re.test(s.textContent ?? ""));

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  own.card = false;
  own.gone = false;
  cleanup();
  window.sessionStorage.clear();
});

describe("the drawer's Change version", () => {
  it("moves the copy to the matching card and lands the keyboard on it there", async () => {
    const drawer = renderDrawer(RED_MAHOMES.cardId);
    fireEvent.click(buttonFor(drawer, RED_MAHOMES.id));
    expect(within(dialog()).getByRole("group", { name: "Filed as" }).textContent).toContain("2024 Score Red");
    pickVersion(/^Lava/);
    const next = within(dialog()).getByRole("group", { name: "Will be filed as" });
    expect(next.textContent).toContain("#1 Patrick Mahomes");
    expect(next.textContent).toContain("2024 Score Lava");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Change to Lava #1" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Change version" })).toBeNull());
    await waitFor(() => expect(search).toContain("detail=2024-score-football%3Alava%3A1"));
    await waitFor(() =>
      expect(document.activeElement).toBe(buttonFor(screen.getByRole("dialog"), RED_MAHOMES.id)),
    );
    await waitFor(() => expect(said(/^Moved from 2024 Score Red #1 to 2024 Score Lava #1\.$/)).toBe(true));
  });

  it("moves to the merged line when the card already has an identical one", async () => {
    const start = initialCollectionState();
    const source = start.copies.find((c) => c.id === RED_MAHOMES.id)!;
    // The same line in every detail, already on the Lava card.
    const { id: _id, cardId: _cardId, hasPhotos: _photos, slot: _slot, ...details } = source;
    const twin = demoOps.addLine(start, "2024-score-football:lava:1", { ...details, homeId: "binder-slab-case" }, false);
    const mine = demoOps.moveCopy(twin.state, RED_MAHOMES.id, "binder-slab-case");
    const drawer = renderDrawer(RED_MAHOMES.cardId, mine.state);
    fireEvent.click(buttonFor(drawer, RED_MAHOMES.id));
    pickVersion(/^Lava/);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Change to Lava #1" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(buttonFor(screen.getByRole("dialog"), twin.result.copyId)),
    );
    expect(screen.getByRole("dialog").textContent).toContain("×2");
    expect(said(/It joined your matching line\./)).toBe(true);
  });

  it("asks for the common price first on a boxed copy, and keeps the copy's own price", () => {
    const state = demoOps.setCommonPrice(initialCollectionState(), "1996-97-upper-deck-hockey|Inserts|Legends", null).state;
    const drawer = renderDrawer(SHOW_BOX_COPY.cardId, state);
    fireEvent.click(buttonFor(drawer, SHOW_BOX_COPY.id));
    expect(dialog().textContent).toContain("All 3 copies on this line move together.");
    expect(dialog().textContent).toContain("Your price of $2.00 stays on these copies.");
    pickVersion(/^Legends/);
    const next = within(dialog()).getByRole("group", { name: "Will be filed as" });
    expect(within(dialog()).getByText("Different name! Yours is Steve Yzerman, this card is Gordie Howe.")).toBeTruthy();
    const confirm = within(dialog()).getByRole("button", { name: "Change to Legends #1" });
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(dialog()).getByRole("button", { name: /^Set the common price for .+ to 25¢$/ }));
    return waitFor(() => expect(confirm.getAttribute("aria-disabled")).toBeNull());
  });

  it("searches the demo's checklist when no card has the number", () => {
    const chrome = initialCollectionState().copies.find((c) => c.cardId === "2024-topps-chrome-baseball:base:2")!;
    const drawer = renderDrawer(chrome.cardId);
    fireEvent.click(buttonFor(drawer, chrome.id));
    pickVersion(/^Refractor\b/);
    const picker = within(dialog()).getByRole("group", { name: "Which card is yours?" });
    expect(picker.textContent).toContain("No #2 on that checklist. Find your card.");
    const before = within(picker).getAllByRole("radio").length;
    fireEvent.change(within(picker).getByRole("searchbox", { name: "Search for your card" }), { target: { value: "skenes" } });
    const hits = within(picker).getAllByRole("radio");
    expect(hits.length).toBeLessThan(before);
    expect(within(picker).getByRole("radio", { name: /^#25 Paul Skenes/ })).toBeTruthy();
  });

  it("refuses the current card in the current checklist", () => {
    const drawer = renderDrawer(RED_MAHOMES.cardId);
    fireEvent.click(buttonFor(drawer, RED_MAHOMES.id));
    pickVersion(/^Red/);
    const picker = within(dialog()).getByRole("group", { name: "Which card is yours?" });
    expect(picker.textContent).toContain("Already in Red. Pick a different card if yours is a variation.");
    const own = within(picker).getByRole("radio", { name: /^#1 Patrick Mahomes/ }) as HTMLInputElement;
    expect(own.disabled).toBe(true);
    expect(within(picker).getByText(/Filed here/)).toBeTruthy();
  });

  it("is on every saved line, in a binder or a box, and never on a private card's", () => {
    const drawer = renderDrawer(SHOW_BOX_COPY.cardId);
    const lines = within(within(drawer).getByRole("region", { name: /^Your copies of / })).getAllByRole("listitem");
    expect(lines.length).toBeGreaterThan(1);
    expect(lineButtons(drawer)).toHaveLength(lines.length);
    cleanup();
    own.card = true;
    const mine = renderDrawer(SHOW_BOX_COPY.cardId);
    expect(within(mine).getAllByRole("button", { name: /^Remove / }).length).toBeGreaterThan(0);
    expect(lineButtons(mine)).toHaveLength(0);
  });

  it("drops the dialog when the drawer steps to another card, and never brings it back", async () => {
    const drawer = renderDrawer(RED_MAHOMES.cardId);
    fireEvent.click(buttonFor(drawer, RED_MAHOMES.id));
    pickVersion(/^Lava/);
    // Forward and back as the browser does it, under the open dialog.
    act(() => {
      void navigate(`${DEMO}&tab=cards&detail=2024-score-football:lava:1`);
    });
    await waitFor(() => expect(search).toMatch(/lava(%3A|:)1/));
    expect(screen.queryByRole("dialog", { name: "Change version" })).toBeNull();
    act(() => {
      void navigate(`${DEMO}&tab=cards&detail=${RED_MAHOMES.cardId}`);
    });
    await waitFor(() => expect(search).toMatch(/red(%3A|:)1/));
    expect(screen.queryByRole("dialog", { name: "Change version" })).toBeNull();
    // Opened again, it starts over.
    fireEvent.click(buttonFor(screen.getByRole("dialog"), RED_MAHOMES.id));
    expect(within(dialog()).getByRole("combobox", { name: "Version" })).toHaveProperty("value", "");
    expect(within(dialog()).queryByRole("group", { name: "Will be filed as" })).toBeNull();
  });

  it("offers no version change on a copy whose card has left the catalog", () => {
    own.gone = true;
    const drawer = renderDrawer(SHOW_BOX_COPY.cardId);
    expect(drawer.textContent).toContain("This card is no longer in the catalog.");
    expect(within(drawer).getAllByRole("button", { name: /^Remove / }).length).toBeGreaterThan(0);
    expect(lineButtons(drawer)).toHaveLength(0);
  });

  it("leaves the card as it was on Escape, the keyboard back on the action", async () => {
    const drawer = renderDrawer(RED_MAHOMES.cardId);
    const action = buttonFor(drawer, RED_MAHOMES.id);
    action.focus();
    fireEvent.click(action);
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Change version" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(action));
  });
});
