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
 * NEO-1098 — the card drawer's price fields offer what recent sales say (the
 * public demo's sample values) as two captioned buttons. A press fills the
 * field and saves nothing; until then the field keeps what it had.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({}));

/** The seed's one stack of three: raw copies in the Show box (for sale). */
const STACK = initialCollectionState().copies.find((c) => c.quantity === 3)!;
const NOTE = "Doesn't cover every marketplace.";
const seen = (scope: HTMLElement | Document = document.body) =>
  within(scope as HTMLElement).queryAllByRole("button", { name: /\$0\.\d\d (last sold|lowest listed), fills / });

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
  it("are two buttons under the Price field of a copy for sale, and a press fills it without saving", () => {
    const dialog = drawer();
    expect(within(dialog).queryByText(NOTE)).toBeNull();
    const edit = () =>
      within(dialog)
        .getAllByRole("button", { name: /^Edit / })
        .find((b) => b.getAttribute("data-copy-edit") === STACK.id)!;
    fireEvent.click(edit());
    const price = within(dialog).getByRole("spinbutton", { name: "Price" }) as HTMLInputElement;
    const before = STACK.minPrice === undefined ? "" : String(STACK.minPrice);
    expect(price.value).toBe(before);
    expect(seen(dialog).map((b) => b.textContent)).toEqual(["$0.46", "$0.25"]);
    expect(within(dialog).getAllByText(NOTE)).toHaveLength(1);
    // The field is described by its own help alone.
    expect(described(price)).toHaveLength(1);
    fireEvent.click(seen(dialog)[0]);
    expect(price.value).toBe("0.46");
    expect(document.activeElement).toBe(price);
    // Nothing is saved: the form is still open, and cancelling leaves the copy's price as it was.
    expect(within(dialog).getByRole("button", { name: "Save copy" })).toBeTruthy();
    fireEvent.keyDown(price, { key: "Escape" });
    fireEvent.click(edit());
    expect((within(dialog).getByRole("spinbutton", { name: "Price" }) as HTMLInputElement).value).toBe(before);
  });

  it("are under the Sell panel's Price field too, and a press fills it without moving the cards", async () => {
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
    const price = within(panel).getByRole("textbox", { name: "Price" }) as HTMLInputElement;
    expect(seen(panel).map((b) => b.textContent)).toEqual(["$0.46", "$0.25"]);
    expect(within(panel).getAllByText(NOTE)).toHaveLength(1);
    expect(described(price).join(" ")).not.toContain("$0.46");
    fireEvent.click(seen(panel)[1]);
    expect(price.value).toBe("0.25");
    expect(document.activeElement).toBe(price);
    // Still open, still asking: the cards have not moved.
    expect(within(dialog).getByRole("form", { name: /^Sell / })).toBeTruthy();
    expect(stack().textContent).toBe("Sell");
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

  it("shows no seen price and no note, where a catalog card shows both", () => {
    const card = demoCard(STACK.cardId)!;
    editing(card);
    expect(seen()).toHaveLength(2);
    expect(screen.getByText(NOTE)).toBeTruthy();

    cleanup();
    window.sessionStorage.clear();
    editing({ ...card, own: { nbSet: true, status: "waiting" } });
    expect(seen()).toHaveLength(0);
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
