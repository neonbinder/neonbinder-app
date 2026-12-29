import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import CardDetail from "./CardDetail";
import { DemoCollectionProvider, demoCard } from "./data/demoStore";
import type { Card } from "./data/types";
import { PageApiContext, type PageApi } from "./pageApi";
import PublicCollectionDemo from "./PublicCollectionDemo";
import { initialCollectionState } from "./store";

/**
 * NEO-1098 — the card drawer's price fields show what recent sales say (the
 * public demo's sample values), and the values never go into the field.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({}));

/** The seed's one stack of three: raw copies in the Show box (for sale). */
const STACK = initialCollectionState().copies.find((c) => c.quantity === 3)!;
const LINE = /^Last sold we've seen \$0\.46\s· Lowest listed we've seen \$0\.25$/;
const NOTE = "Doesn't cover every marketplace.";
/** The values' line: its two values are spans of their own, so it is matched by its whole text. */
const line = (element: Element | null) => element?.tagName === "P" && LINE.test(element.textContent ?? "");

function drawer() {
  render(
    <Theme>
      <MemoryRouter initialEntries={[`/binder-tracking?demo=on&tab=cards&detail=${STACK.cardId}`]}>
        <Routes>
          <Route path="/binder-tracking" element={<PublicCollectionDemo onExit={vi.fn()} keepParams={{ demo: "on" }} />} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
  return screen.getByRole("dialog");
}

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

/** The words a field is described by, one entry for each id it names. */
const described = (field: HTMLElement) =>
  field
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)!.textContent!);

describe("the card drawer's recent sales", () => {
  it("sit under the Price field of a copy for sale, which stays as it was", () => {
    const dialog = drawer();
    expect(within(dialog).queryByText(NOTE)).toBeNull();
    const edit = within(dialog)
      .getAllByRole("button", { name: /^Edit / })
      .find((b) => b.getAttribute("data-copy-edit") === STACK.id)!;
    fireEvent.click(edit);
    const price = within(dialog).getByRole("spinbutton", { name: "Price" }) as HTMLInputElement;
    expect(price.value).toBe(STACK.minPrice === undefined ? "" : String(STACK.minPrice));
    expect(within(dialog).getByText((_, element) => line(element))).toBeTruthy();
    expect(within(dialog).getByText(NOTE)).toBeTruthy();
    // Read with the field: its own help, then the values, never the note.
    const read = described(price);
    expect(read).toHaveLength(2);
    expect(read[1]).toMatch(LINE);
  });

  it("are read with the Price field of the Sell panel", async () => {
    const dialog = drawer();
    const stack = () =>
      within(dialog)
        .getAllByRole("button", { name: /^(Take off sale, #.+|Sell #.+)$/ })
        .find((b) => b.getAttribute("data-copy-sell") === STACK.id)!;
    fireEvent.click(stack());
    fireEvent.click(within(dialog).getByRole("button", { name: /^Take (\d+|it) off sale$/ }));
    await waitFor(() => expect(stack().textContent).toBe("Sell"));
    fireEvent.click(stack());
    const panel = within(dialog).getByRole("form", { name: /^Sell / });
    fireEvent.change(within(panel).getByRole("combobox", { name: "Into which box" }), { target: { value: "box-show" } });
    const read = described(within(panel).getByRole("textbox", { name: "Price" }));
    expect(read.at(-1)).toMatch(LINE);
    expect(read.join(" ")).not.toContain(NOTE);
  });
});

describe("the collector's own card", () => {
  const pageApi: PageApi = {
    openCard: () => {},
    goToChecklists: () => {},
    openSuggestion: () => {},
    notify: () => {},
    inform: () => {},
    undoLast: () => {},
    run: async (write) => write(),
  };

  /** The card panel with the for-sale stack's copy form open. */
  function editing(card: Card) {
    render(
      <Theme>
        <MemoryRouter>
          <DemoCollectionProvider storageKey="nb-test-card-sales">
            <PageApiContext.Provider value={pageApi}>
              <CardDetail card={card} onCancelAdd={() => {}} />
            </PageApiContext.Provider>
          </DemoCollectionProvider>
        </MemoryRouter>
      </Theme>,
    );
    fireEvent.click(
      screen.getAllByRole("button", { name: /^Edit / }).find((b) => b.getAttribute("data-copy-edit") === STACK.id)!,
    );
    expect(screen.getByRole("spinbutton", { name: "Price" })).toBeTruthy();
  }

  it("shows no price line and no note, where a catalog card shows both", () => {
    const card = demoCard(STACK.cardId)!;
    editing(card);
    expect(screen.getByText((_, element) => line(element))).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();

    cleanup();
    window.sessionStorage.clear();
    editing({ ...card, own: { nbSet: true, status: "waiting" } });
    expect(screen.queryByText((_, element) => line(element))).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
