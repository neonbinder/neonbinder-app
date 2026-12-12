/**
 * NEO-360 — the profile's shelf: a tile per public binder, then the public
 * shelves that have something on them, and nothing at all when there is none.
 */

import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { ProfileShelf } from "./page";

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
      "/u/ace/for-sale",
    ]);
    expect(links[1].textContent).toBe("Show box, box259 cards");
    // A box never counted has no tally to show.
    expect(links[2].textContent).toBe("Dime box, box");
  });

  it("a box tile says it is a box to a screen reader, so a box and a binder with one name read apart", () => {
    renderShelf({
      ...EMPTY,
      binders: [{ name: "Dupes", slug: "dupes", count: { copies: 2, lines: 2 } }],
      boxes: [{ name: "Dupes", slug: "dupes-box", count: { copies: 2, lines: 2 } }],
      trade: true,
    });
    const shelf = within(screen.getByRole("region", { name: "Collection" }));
    expect(shelf.getByRole("link", { name: /^Dupes\s*, box/ }).getAttribute("href")).toBe("/u/ace/boxes/dupes-box");
    expect(shelf.getByRole("link", { name: /^Dupes(?!\s*, box)/ }).getAttribute("href")).toBe("/u/ace/binders/dupes");
    const hidden = shelf.getByText(", box");
    expect(hidden.className).toContain("sr-only");
    // Only a box says it: a shelf tile keeps its own name.
    expect(shelf.getByRole("link", { name: "Up for Trade" })).toBeTruthy();
  });

  it("a collector with only a public box still gets a shelf", () => {
    renderShelf({ ...EMPTY, boxes: [{ name: "Show box", slug: "show-box", count: { copies: 1, lines: 1 } }] });
    expect(screen.getByRole("link", { name: /Show box/ }).getAttribute("href")).toBe("/u/ace/boxes/show-box");
    expect(screen.getByText("1 card")).toBeTruthy();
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
