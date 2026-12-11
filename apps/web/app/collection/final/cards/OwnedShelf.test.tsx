import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import type { ReactNode } from "react";
import FinalCollectionPage from "../FinalCollectionPage";
import { DemoCollectionProvider } from "../data/demoStore";
import { CollectionStoreContext, useCollectionStore } from "../data/store";
import { comparePlayerNames } from "../playerName";

/**
 * NEO-364 — My Cards' shelf ("Everything I own") sorts players the way a
 * collector files them: by last name, then first, on the demo store.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

/** NEO-794: the demo store with the catalog search answering an empty, cut-off page, whatever the text. */
function CappedCatalog({ children }: { children: ReactNode }) {
  const base = useCollectionStore();
  const data = { ...base.data, useSearch: () => ({ cards: [], truncated: true }) };
  return <CollectionStoreContext.Provider value={{ ...base, data }}>{children}</CollectionStoreContext.Provider>;
}

function renderCappedShelf() {
  render(
    <Theme>
      <MemoryRouter initialEntries={["/collection?tab=cards"]}>
        <Routes>
          <Route
            path="/collection"
            element={
              <DemoCollectionProvider>
                <CappedCatalog>
                  <FinalCollectionPage />
                </CappedCatalog>
              </DemoCollectionProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
}

function renderShelf() {
  render(
    <Theme>
      <MemoryRouter initialEntries={["/collection?tab=cards"]}>
        <Routes>
          <Route path="/collection" element={<FinalCollectionPage />} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
}

const shelf = () => screen.getByRole("navigation", { name: "Shelves and binders" }).parentElement!;
const cardNames = () =>
  within(within(shelf()).getByRole("list", { name: /, \d[\d,]* cards?/ }))
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label")!);

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("My Cards' shelf, sorted by player", () => {
  it("files the cards by the first player's last name, then first name", () => {
    renderShelf();
    fireEvent.change(within(shelf()).getByRole("combobox", { name: "Sort by" }), { target: { value: "player" } });
    const labels = cardNames();
    expect(labels.length).toBeGreaterThan(1);
    // The first player on each card, as its label reads ("… #12 Elly De La Cruz, have").
    const players = labels.map((l) => /#\S+ (.+?)(?:,| \/ )/.exec(l)?.[1] ?? "");
    expect(players).toEqual([...players].sort(comparePlayerNames));
    // Not first-name order: Josh Allen files before Jayden Daniels, and Elly De La Cruz under D.
    expect(players).toEqual(expect.arrayContaining(["Josh Allen", "Jayden Daniels", "Elly De La Cruz", "Brett Favre"]));
    expect(players.indexOf("Josh Allen")).toBeLessThan(players.indexOf("Jayden Daniels"));
    expect(players.indexOf("Jayden Daniels")).toBeLessThan(players.indexOf("Elly De La Cruz"));
    expect(players.indexOf("Elly De La Cruz")).toBeLessThan(players.indexOf("Brett Favre"));
  });
});

describe("My Cards' shelf, filtered (NEO-794)", () => {
  it("lists a card you hold that the capped catalog page dropped: the matches come from your copies", () => {
    renderCappedShelf();
    fireEvent.click(within(shelf()).getByRole("button", { name: /^Every card I own/ }));
    const everything = cardNames();
    expect(everything.length).toBeGreaterThan(1);
    // The first player's last name, as the label reads ("1993 Finest #1 Nolan Ryan, Rangers, ...").
    const last = /#\S+ (.+?)(?:,| \/ )/.exec(everything[0])?.[1]?.split(" ").pop() ?? "";
    expect(last).not.toBe("");
    fireEvent.change(within(shelf()).getByRole("textbox", { name: "Filter these cards" }), { target: { value: last } });
    const narrowed = cardNames();
    expect(narrowed.length).toBeGreaterThan(0);
    expect(narrowed.length).toBeLessThanOrEqual(everything.length);
    expect(narrowed).toContain(everything[0]);
  });
});
