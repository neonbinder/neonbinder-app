import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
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
    expect(within(dialog).getByText(LINE)).toBeTruthy();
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
