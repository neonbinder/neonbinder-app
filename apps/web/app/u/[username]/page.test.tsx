/**
 * NEO-360 — the profile's shelf: a tile per public binder, then the public
 * shelves that have something on them, and nothing at all when there is none.
 */

import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
// NEO-829: `ProfileShelf` became `ProfileSections` (tiles are buttons that open inline); every case below is stale and waits to be rewritten.
import { ProfileSections as ProfileShelf } from "./page";

const EMPTY = { binders: [], boxes: [], wantList: false, trade: false, forSale: false };

function renderShelf(shelves: Parameters<typeof ProfileShelf>[0]["shelves"]) {
  return render(
    <MemoryRouter>
      <ProfileShelf username="ace" shelves={shelves} />
    </MemoryRouter>,
  );
}

describe("ProfileShelf", () => {
  it("lists each public binder, then the public shelves, each linked", () => {
    renderShelf({
      binders: [{ name: "Ohtani rainbow", slug: "ohtani-rainbow", count: { copies: 3, lines: 2 } }],
      boxes: [],
      wantList: false,
      trade: true,
      forSale: true,
    });
    const shelf = within(screen.getByRole("region", { name: "Collection" }));
    const links = shelf.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/u/ace/binders/ohtani-rainbow",
      "/u/ace/up-for-trade",
      "/u/ace/for-sale",
    ]);
    expect(links[0].textContent).toBe("Ohtani rainbow3 cards");
    expect(shelf.queryByRole("link", { name: "Want List" })).toBeNull();
  });

  it("lists each public box beside the binders, linked to its box page", () => {
    renderShelf({
      ...EMPTY,
      binders: [{ name: "Ohtani rainbow", slug: "ohtani-rainbow", count: { copies: 3, lines: 2 } }],
      boxes: [
        { name: "Show box", slug: "show-box", count: { copies: 259, lines: 200 } },
        { name: "Dime box", slug: "dime-box", count: null },
      ],
      forSale: true,
    });
    const shelf = within(screen.getByRole("region", { name: "Collection" }));
    const links = shelf.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/u/ace/binders/ohtani-rainbow",
      "/u/ace/boxes/show-box",
      "/u/ace/boxes/dime-box",
    ]);
    expect(links[1].textContent).toBe("Show boxBox · 259 Cards for Sale");
    // A box never counted has no tally to show: just its kind.
    expect(links[2].textContent).toBe("Dime boxBox");
  });

  it("hides the For sale tile when a box is public, because the shared boxes are what is for sale (Jason, 2026-12-13)", () => {
    renderShelf({
      ...EMPTY,
      boxes: [{ name: "Show box", slug: "show-box", count: { copies: 3, lines: 2 } }],
      trade: true,
      wantList: true,
      forSale: true,
    });
    const shelf = within(screen.getByRole("region", { name: "Collection" }));
    expect(shelf.queryByRole("link", { name: "For sale" })).toBeNull();
    // The other shelves stay.
    expect(shelf.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/u/ace/boxes/show-box",
      "/u/ace/up-for-trade",
      "/u/ace/want-list",
    ]);
  });

  it("shows the For sale tile when no box is public", () => {
    renderShelf({ ...EMPTY, binders: [{ name: "One", slug: "one-binder", count: { copies: 1, lines: 1 } }], forSale: true });
    expect(within(screen.getByRole("region", { name: "Collection" })).getByRole("link", { name: "For sale" }).getAttribute("href")).toBe("/u/ace/for-sale");
  });

  it("a box tile says it is a box in plain text, so a box and a binder with one name read apart", () => {
    renderShelf({
      ...EMPTY,
      binders: [{ name: "Dupes", slug: "dupes", count: { copies: 2, lines: 2 } }],
      boxes: [{ name: "Dupes", slug: "dupes-box", count: { copies: 2, lines: 2 } }],
      trade: true,
    });
    const shelf = within(screen.getByRole("region", { name: "Collection" }));
    const box = shelf.getByRole("link", { name: "Dupes Box · 2 Cards for Sale" });
    expect(box.getAttribute("href")).toBe("/u/ace/boxes/dupes-box");
    // The kind is visible text now, not an sr-only aside.
    expect(shelf.getByText("Box · 2 Cards for Sale").className).not.toContain("sr-only");
    expect(box.querySelector(".sr-only")).toBeNull();
    // A binder tile is unchanged: its name and its card count.
    expect(shelf.getByRole("link", { name: "Dupes 2 cards" }).getAttribute("href")).toBe("/u/ace/binders/dupes");
    expect(shelf.getByRole("link", { name: "Up for Trade" })).toBeTruthy();
  });

  it("a collector with only a public box still gets a shelf", () => {
    renderShelf({ ...EMPTY, boxes: [{ name: "Show box", slug: "show-box", count: { copies: 1, lines: 1 } }] });
    expect(screen.getByRole("link", { name: /Show box/ }).getAttribute("href")).toBe("/u/ace/boxes/show-box");
    expect(screen.getByText("Box · 1 Card for Sale")).toBeTruthy();
  });

  it("a single card reads as one card", () => {
    renderShelf({ ...EMPTY, binders: [{ name: "One", slug: "one-binder", count: { copies: 1, lines: 1 } }] });
    expect(screen.getByText("1 card")).toBeTruthy();
  });

  it("renders nothing when nothing is public", () => {
    const { container } = renderShelf(EMPTY);
    expect(container.textContent).toBe("");
  });
});
