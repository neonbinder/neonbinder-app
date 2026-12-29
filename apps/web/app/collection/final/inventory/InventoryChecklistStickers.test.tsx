import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import type { PrintPriceStickersProps } from "../stickers/PrintPriceStickers";

/**
 * NEO-831 — what the inventory checklist hands "Print price stickers": the box
 * copies of the cards shown (the Show filter and the search), in every box.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));
vi.mock("../stickers/PrintPriceStickers", () => ({
  default: ({ copies, applyMinimum }: PrintPriceStickersProps) => (
    <output aria-label="Stickers asked for" data-minimum={String(applyMinimum === true)}>
      {JSON.stringify(copies.map((c) => [c.caption, c.quantity, c.cardNumber]))}
    </output>
  ),
}));

import FinalCollectionPage from "../FinalCollectionPage";

const asked = () => JSON.parse(screen.getByRole("status", { name: "Stickers asked for" }).textContent ?? "") as [string, number, string][];
const shortNames = () =>
  screen
    .getAllByRole("textbox", { name: /^Quantity of / })
    .map((el) => /^Quantity of (.+)$/.exec(el.getAttribute("aria-label") ?? "")![1]);
const numberOf = (short: string) => /^(#\S+)/.exec(short)![1];
const addOne = async (short: string, box: string) => {
  fireEvent.click(screen.getByRole("button", { name: `Add one ${short} to ${box}` }));
  await act(async () => {});
};

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("the checklist's price stickers", () => {
  it("are of the cards shown, in every box, whatever box is being added to", async () => {
    render(
      <Theme>
        <MemoryRouter initialEntries={["/inventory?tab=checklists&set=2024-topps-chrome-baseball&type=Base"]}>
          <Routes>
            <Route path="/inventory" element={<FinalCollectionPage surface="inventory" />} />
          </Routes>
        </MemoryRouter>
      </Theme>,
    );
    expect(asked()).toEqual([]);
    const [one, two] = shortNames();
    await addOne(one, "Unsorted");
    await addOne(two, "Unsorted");
    const adding = screen.getByRole("combobox", { name: "Adding to" }) as HTMLSelectElement;
    fireEvent.change(adding, { target: { value: [...adding.options].find((o) => o.textContent === "Show box")!.value } });
    await addOne(one, "Show box");

    const mine = (short: string) => asked().filter(([caption]) => caption.split(" ")[0] === numberOf(short));
    // Card one's two lines, one a box; card two's one, though "Adding to" is the other box.
    await waitFor(() => expect(mine(one).map(([, n]) => n)).toEqual([1, 1]));
    expect(mine(two).map(([, n]) => n)).toEqual([1]);
    // Each carries its card's number, which the print is ordered by (NEO-1074).
    for (const [caption, , cardNumber] of asked()) expect(caption.split(" ")[0]).toBe(`#${cardNumber}`);
    expect(screen.getByRole("status", { name: "Stickers asked for" }).getAttribute("data-minimum")).toBe("true");

    // The Show filter narrows it.
    fireEvent.click(screen.getByRole("radio", { name: "In stock" }));
    expect(asked()).toHaveLength(3);
    fireEvent.click(screen.getByRole("radio", { name: "Not in stock" }));
    expect(asked()).toEqual([]);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(asked()).toHaveLength(3);

    // So does the search.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search this checklist" }), {
      target: { value: two.replace(/^#\S+ /, "").split(",")[0] },
    });
    expect(mine(two)).toHaveLength(1);
    expect(mine(one)).toEqual([]);
  });
});
