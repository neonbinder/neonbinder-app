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

/** The side of every owned search the shelf asked for, in order. */
const ownedSides: string[] = [];

type Override = {
  /** The catalog search answers an empty, cut-off page, whatever the text. */
  capped?: boolean;
  /** The owned search never answers: the typed text is still waiting for its matches. */
  pending?: boolean;
  /** The owned search answers that it stopped at its ceiling. */
  incomplete?: boolean;
};

/** NEO-794: the demo store with the catalog search and the owned search answering as `Override` says. */
function Overridden({ capped, pending, incomplete, children }: Override & { children: ReactNode }) {
  const base = useCollectionStore();
  const data = {
    ...base.data,
    ...(capped ? { useSearch: () => ({ cards: [], truncated: true }) } : {}),
    useOwnedSearch: (text: string, o: Parameters<typeof base.data.useOwnedSearch>[1]) => {
      ownedSides.push(o.side);
      const found = base.data.useOwnedSearch(text, o);
      if (pending) return undefined;
      return incomplete && found ? { ...found, complete: false } : found;
    },
  };
  return <CollectionStoreContext.Provider value={{ ...base, data }}>{children}</CollectionStoreContext.Provider>;
}

function renderOverridden(override: Override) {
  render(
    <Theme>
      <MemoryRouter initialEntries={["/collection?tab=cards"]}>
        <Routes>
          <Route
            path="/collection"
            element={
              <DemoCollectionProvider>
                <Overridden {...override}>
                  <FinalCollectionPage />
                </Overridden>
              </DemoCollectionProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
}

const renderCappedShelf = () => renderOverridden({ capped: true });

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

  const filterBox = () => within(shelf()).getByRole("textbox", { name: "Filter these cards" });
  const type = (text: string) => fireEvent.change(filterBox(), { target: { value: text } });
  /** The shelf's own count line (the one live region in it). */
  const tally = () => within(shelf()).getByRole("status").textContent;
  const lastNameOf = (label: string) => /#\S+ (.+?)(?:,| \/ )/.exec(label)?.[1]?.split(" ").pop() ?? "";

  it("text still waiting for its matches leaves the grid whole, says it is searching, and marks the grid busy", () => {
    renderOverridden({ pending: true });
    const before = cardNames();
    const countBefore = tally();
    type(lastNameOf(before[0]));
    expect(cardNames()).toEqual(before);
    expect(tally()).toBe("Searching…");
    expect(countBefore).not.toBe("Searching…");
    expect(within(shelf()).getByRole("list", { name: /, \d[\d,]* cards?/ }).getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("Nothing here matches. Loosen a filter.")).toBeNull();
  });

  it("a filter that matches nothing says so in the empty state and in the tally, and a match clears both", () => {
    renderShelf();
    const first = lastNameOf(cardNames()[0]);
    type("zzzzzz nothing");
    expect(within(shelf()).getByText("Nothing here matches. Loosen a filter.")).toBeTruthy();
    expect(tally()).toBe("No matches. Loosen a filter.");
    type(first);
    expect(tally()).toMatch(/^\d+ cards?$/);
    expect(within(shelf()).getByRole("list", { name: /, \d[\d,]* cards?/ }).getAttribute("aria-busy")).toBeNull();
  });

  it("the owned search stopping at its ceiling shows as a count that may be short, never an empty promise", () => {
    renderOverridden({ incomplete: true });
    const first = lastNameOf(cardNames()[0]);
    type(first);
    expect(tally()).toMatch(/^\d+\+ cards$/);
    type("zzzzzz nothing");
    // Older matches may be missing: not "no matches", and no Show more that could not show more.
    expect(within(shelf()).getByText("Nothing here matches. Loosen a filter.")).toBeTruthy();
    expect(within(shelf()).queryByRole("button", { name: /^Show / })).toBeNull();
  });

  it("the Up for Trade pile asks the owned search across both sides; every other shelf, the collection's", () => {
    renderOverridden({ capped: true });
    ownedSides.length = 0;
    type("contenders");
    expect(new Set(ownedSides)).toEqual(new Set(["collection"]));
    type("");
    fireEvent.click(within(shelf()).getByRole("button", { name: /^Up for Trade/ }));
    const pile = cardNames();
    // The seed's flagged copies without the public demo's sample: Main's Trade bait dupe and one in the '96 Contenders binder.
    expect(pile).toHaveLength(2);
    ownedSides.length = 0;
    type(lastNameOf(pile[0]));
    expect(new Set(ownedSides)).toEqual(new Set(["any"]));
    expect(cardNames()).toContain(pile[0]);
    type("zzzzzz nothing");
    expect(within(shelf()).getByText("Nothing here matches. Loosen a filter.")).toBeTruthy();
    expect(tally()).toBe("No matches. Loosen a filter.");
  });
});

describe("My Cards' shelf, filtered: your own unlisted cards (NEO-794)", () => {
  /** The demo store, but the owned list leads with one unlisted card and the owned search answers the first four others. */
  function WithUnlisted({ children }: { children: ReactNode }) {
    const base = useCollectionStore();
    const data = {
      ...base.data,
      useOwnedCards: (o: Parameters<typeof base.data.useOwnedCards>[0]) => {
        const real = base.data.useOwnedCards(o);
        if (!real) return real;
        const source = real.cards[0];
        const unlisted = {
          ...source,
          id: "own-zzqx",
          own: true,
          players: [{ ...source.players[0], name: "Zzqx Rookie" }],
        };
        return { ...real, cards: [unlisted, ...real.cards] };
      },
      useOwnedSearch: (text: string, o: Parameters<typeof base.data.useOwnedSearch>[1]) => {
        const real = base.data.useOwnedCards({ limit: 1000 });
        const found = base.data.useOwnedSearch(text, o);
        if (!text.trim()) return found;
        return real ? { cardIds: real.cards.slice(0, 4).map((c) => c.id), complete: true } : undefined;
      },
    };
    return <CollectionStoreContext.Provider value={{ ...base, data }}>{children}</CollectionStoreContext.Provider>;
  }

  it("lists an unlisted card among the matches by its place in the owned list, not pinned after every catalog match", () => {
    render(
      <Theme>
        <MemoryRouter initialEntries={["/collection?tab=cards"]}>
          <Routes>
            <Route
              path="/collection"
              element={
                <DemoCollectionProvider>
                  <WithUnlisted>
                    <FinalCollectionPage />
                  </WithUnlisted>
                </DemoCollectionProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </Theme>,
    );
    fireEvent.click(within(shelf()).getByRole("button", { name: /^Every card I own/ }));
    fireEvent.change(within(shelf()).getByRole("combobox", { name: "Sort by" }), { target: { value: "added" } });
    fireEvent.change(within(shelf()).getByRole("textbox", { name: "Filter these cards" }), { target: { value: "zzqx" } });
    const labels = cardNames();
    expect(labels).toHaveLength(5);
    const at = labels.findIndex((l) => l.includes(", unlisted"));
    // The newest in the owned list: with the newest matches, never last.
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(labels.length - 1);
  });
});
