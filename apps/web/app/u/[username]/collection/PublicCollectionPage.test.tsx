/**
 * NEO-360 — the public share pages: one not-found for every null, and
 * `noindex` while open. NEO-444 — a shared binder is the real binder, read-only,
 * and a card pops out into a top loader.
 */

import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";

const queries = vi.hoisted(() => ({
  binder: undefined as unknown,
  box: undefined as unknown,
  needs: undefined as unknown,
  shelf: undefined as unknown,
  profile: null as unknown,
  copies: [] as unknown[],
  status: "Exhausted",
  loadMore: (() => undefined) as (n: number) => void,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = String((ref as { _name?: string })?._name ?? ref);
    if (name.includes("getPublicProfile")) return queries.profile;
    if (name.includes("publicCollection:box")) return queries.box;
    if (name.includes("binderNeeds")) return queries.needs;
    if (name.includes("binder")) return queries.binder;
    if (name.includes("shelf")) return queries.shelf;
    return null;
  },
  usePaginatedQuery: () => ({ results: queries.copies, status: queries.status, loadMore: queries.loadMore }),
  // NEO-815: only a big box reads on demand or starts a sort; these boxes are small.
  useConvex: () => ({ query: async () => null }),
  useMutation: () => async () => null,
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    publicCollection: {
      binder: "publicCollection:binder",
      binderCopies: "publicCollection:binderCopies",
      binderNeeds: "publicCollection:binderNeeds",
      box: "publicCollection:box",
      boxCopies: "publicCollection:boxCopies",
      shelf: "publicCollection:shelf",
      wantList: "publicCollection:wantList",
      trade: "publicCollection:trade",
      forSale: "publicCollection:forSale",
    },
    publicProfile: { getPublicProfileByUsername: "publicProfile:getPublicProfileByUsername" },
  },
}));

import { ProfileOpenView, PublicBinderPage, PublicBoxPage, PublicTradePage, PublicWantListPage } from "./PublicCollectionPage";

/** Where the router is, and a way to press the browser's Back. */
const router: { search: string; state: unknown; back: () => void } = { search: "", state: null, back: () => undefined };
function RouterProbe() {
  const { search, state } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    router.search = search;
    router.state = state;
    router.back = () => void navigate(-1);
  });
  return null;
}

/** Returns a redraw: a live update from the server, after changing `queries`. */
function renderAt(path: string) {
  const ui = () => (
    <Theme>
      <MemoryRouter initialEntries={[path]}>
        <RouterProbe />
        <Routes>
          <Route path="/u/:username/binders/:path" element={<PublicBinderPage />} />
          <Route path="/u/:username/boxes/:path" element={<PublicBoxPage />} />
          <Route path="/u/:username/want-list" element={<PublicWantListPage />} />
          <Route path="/u/:username/up-for-trade" element={<PublicTradePage />} />
        </Routes>
      </MemoryRouter>
    </Theme>
  );
  const { rerender } = render(ui());
  return () => rerender(ui());
}

/** The wide desk or the phone, touch or not; reduced motion always, so a card opens at once. */
function setScreen({ wide, touch = false }: { wide: boolean; touch?: boolean }) {
  window.matchMedia = ((query: string) => ({
    matches:
      query.includes("reduced-motion") || (wide && query.includes("min-width")) || (touch && query.includes("hover: none")),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

const CARD = {
  _id: "card1",
  cardNumber: "1",
  cardName: "Dwight Gooden",
  sortOrder: 0,
  variantId: "v1",
  features: [],
  listingTitle: "1985 Topps #1 Dwight Gooden",
  players: [{ _id: "p1", name: "Dwight Gooden" }],
  teams: [],
  set: { _id: "s1", name: "Topps", season: "1985", sport: null, year: null, manufacturer: null },
  variant: {
    _id: "v1",
    level: "variantType",
    name: "Base",
    kind: "base",
    variantType: null,
    insert: null,
    parallel: null,
    cardCount: 1,
    baseCardCount: 1,
  },
};

beforeEach(() => {
  queries.binder = undefined;
  queries.box = undefined;
  queries.needs = undefined;
  queries.shelf = undefined;
  queries.profile = null;
  queries.copies = [];
  queries.status = "Exhausted";
  queries.loadMore = () => undefined;
  setScreen({ wide: false });
});

const BINDER_URL = "/u/ace/binders/ohtani-rainbow-k7f3q2";
const LABEL = "1985 Topps #1 Dwight Gooden";
const FRONT = { imageUrl: "https://img.test/front.jpg", thumbUrl: "https://img.test/front-thumb.jpg" };
const BACK = { imageUrl: "https://img.test/back.jpg", thumbUrl: "https://img.test/back-thumb.jpg" };

function shareBinder(copies: unknown[], header: Record<string, unknown> = {}) {
  queries.binder = { name: "Ohtani rainbow", count: { copies: copies.length, lines: copies.length }, ...header };
  queries.copies = copies;
}

/** A filled pocket's button, by the start of its name. */
const pocket = (name: string | RegExp = LABEL) =>
  screen.getByRole("button", { name: typeof name === "string" ? new RegExp(`^${name}`) : name });

describe("public share pages", () => {
  it("a private, mistyped or missing binder all show the same not-found", () => {
    queries.binder = null;
    renderAt("/u/ace/binders/ohtani-rainbow-k7f3q2");
    expect(screen.getByRole("heading", { name: "Nothing to see here" })).toBeTruthy();
    expect(screen.getByText(/This page is private, or the link isn't quite right/)).toBeTruthy();
  });

  it("a bad username is not-found without asking the server", () => {
    queries.binder = { name: "Should not show", count: null };
    renderAt("/u/NOT%20OK/binders/ohtani-rainbow-k7f3q2");
    expect(screen.getByRole("heading", { name: "Nothing to see here" })).toBeTruthy();
    expect(screen.queryByText("Should not show")).toBeNull();
  });

  it("a private shelf is not-found; a public one lists its cards", () => {
    queries.shelf = null;
    renderAt("/u/ace/want-list");
    expect(screen.getByRole("heading", { name: "Nothing to see here" })).toBeTruthy();
    expect(document.title).toBe("Nothing to see here · NeonBinder");
  });

  it("a collector's own card shows in the trade binder, marked as not in the catalog (NEO-361)", () => {
    queries.shelf = { count: { copies: 1, lines: 1 } };
    queries.copies = [
      {
        key: "u1",
        quantity: 1,
        upForTrade: true,
        unlisted: {
          cardNumber: "77",
          player: "Rookie Nobody",
          set: null,
          variant: null,
          variantName: "Gold Foil",
          requestedSet: { sport: null, year: "1996", brand: "Playoff", name: "Contenders" },
        },
      },
    ];
    renderAt("/u/ace/up-for-trade");
    fireEvent.click(pocket(/Rookie Nobody/));
    expect(within(screen.getByRole("dialog")).getByText("Not in the NeonBinder catalog")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getAllByText(/Rookie Nobody/).length).toBeGreaterThan(0);
  });

  it("Up for Trade is a binder: a named pocket per copy, the page's own heading and no card grid", () => {
    queries.shelf = { count: { copies: 1, lines: 1 } };
    queries.copies = [{ key: "a", quantity: 1, upForTrade: true, card: CARD }];
    renderAt("/u/ace/up-for-trade");
    expect(screen.getByRole("heading", { level: 1, name: "Up for Trade" })).toBeTruthy();
    const page = screen.getByRole("group", { name: "Page 1" });
    expect(within(page).getByRole("button", { name: new RegExp(`^${LABEL}.*pocket 1 on page 1$`) })).toBeTruthy();
    expect(within(page).getAllByText("Empty pocket")).toHaveLength(8);
    expect(screen.getByText("Page 1 of 1")).toBeTruthy();
  });

  it("Up for Trade puts a For sale sticker on a box copy's pocket and Also for sale in its overlay, and neither on a binder copy", () => {
    queries.shelf = { count: { copies: 2, lines: 2 } };
    queries.copies = [
      { key: "a", quantity: 1, upForTrade: true, forSale: true, card: CARD },
      { key: "b", quantity: 1, upForTrade: true, card: { ...CARD, _id: "card2", cardNumber: "2", players: [{ _id: "p2", name: "Darryl Strawberry" }] } },
    ];
    renderAt("/u/ace/up-for-trade");
    const boxed = pocket();
    const binderCopy = pocket(/Darryl Strawberry/);
    expect(within(boxed).getByText("For sale")).toBeTruthy();
    expect(within(binderCopy).queryByText("For sale")).toBeNull();
    fireEvent.click(binderCopy);
    expect(within(screen.getByRole("dialog")).queryByText("Also for sale")).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(boxed);
    expect(within(screen.getByRole("dialog")).getByText("Also for sale")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByText("Trade")).toBeTruthy();
  });

  it("Up for Trade lays copies out in checklist order, nine to a page", () => {
    queries.shelf = { count: { copies: 10, lines: 10 } };
    const named = (n: number) => ({
      key: `k${n}`,
      quantity: 1,
      upForTrade: true,
      card: { ...CARD, _id: `card${n}`, cardNumber: String(n), sortOrder: n, players: [{ _id: `p${n}`, name: `Player${String.fromCharCode(64 + n)}` }] },
    });
    // Sent in reverse; the binder is in checklist order.
    queries.copies = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(named);
    renderAt("/u/ace/up-for-trade");
    const first = screen.getByRole("group", { name: "Page 1" });
    expect(within(first).getAllByRole("button").map((b) => b.getAttribute("aria-label")?.match(/Player\w/)?.[0])).toEqual(
      "ABCDEFGHI".split("").map((c) => `Player${c}`),
    );
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(within(first).queryByRole("button", { name: /PlayerJ/ })).toBeNull();
  });

  it("Up for Trade with nothing on it says so, and draws no binder", () => {
    queries.shelf = { count: { copies: 0, lines: 0 } };
    queries.copies = [];
    renderAt("/u/ace/up-for-trade");
    expect(screen.getByText("Nothing up for trade right now.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /open$/ })).toBeNull();
  });

  it("NEO-367: a pocket's top loader shows the catalog card's Notes, and nothing when it has none", () => {
    queries.shelf = { count: { copies: 2, lines: 2 } };
    queries.copies = [
      { key: "a", quantity: 1, upForTrade: true, card: { ...CARD, notes: "Short print, about 1:120 packs" } },
      { key: "b", quantity: 1, upForTrade: true, card: { ...CARD, _id: "card2", cardNumber: "2", players: [{ _id: "p2", name: "Darryl Strawberry" }] } },
    ];
    renderAt("/u/ace/up-for-trade");
    fireEvent.click(pocket(/Darryl Strawberry/));
    expect(within(screen.getByRole("dialog")).queryByText("Short print, about 1:120 packs")).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(pocket());
    expect(within(screen.getByRole("dialog")).getByText("Short print, about 1:120 packs")).toBeTruthy();
  });

  it("carries noindex while open", () => {
    queries.shelf = { count: null };
    renderAt("/u/ace/up-for-trade");
    expect(document.head.querySelector('meta[name="robots"][content="noindex"]')).not.toBeNull();
  });
});

describe("a shared binder is the real binder (NEO-444)", () => {
  it("draws a page of nine pockets: filled with the grade and Trade cue, the rest inert", () => {
    shareBinder([
      { key: "a", quantity: 2, condition: "Near Mint", grading: { grader: "PSA", grade: "10" }, slot: 4, upForTrade: true, card: CARD },
    ]);
    renderAt(BINDER_URL);
    expect(screen.getByRole("heading", { level: 1, name: "Ohtani rainbow" })).toBeTruthy();
    const page = screen.getByRole("group", { name: "Page 1" });
    expect(within(page).getAllByText("Empty pocket")).toHaveLength(8);
    // The one thing on the page to press is the one card, and the page's turn buttons.
    expect(within(page).getAllByRole("button")).toHaveLength(1);
    expect(pocket().getAttribute("aria-label")).toContain("PSA 10");
    expect(within(page).getByText("PSA 10")).toBeTruthy();
    expect(within(page).getByText("×2")).toBeTruthy();
    expect(within(page).getByText("Trade")).toBeTruthy();
    expect(screen.getByText("Page 1 of 1")).toBeTruthy();
  });

  it("shows no owner's action anywhere", () => {
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }], { layout: { emptySlots: false, smart: true } });
    renderAt(BINDER_URL);
    const text = document.body.textContent ?? "";
    for (const word of ["Fill", "Add it", "Outside the rule", "Rename or delete", "Binder settings", "Print label", "Share", "Alt plus"]) {
      expect(text).not.toContain(word);
    }
    expect(pocket().getAttribute("aria-keyshortcuts")).toBeNull();
    expect(pocket().getAttribute("aria-describedby")).toBeNull();
    expect(document.getElementById("nb-pocket-move-hint")).toBeNull();
  });

  it("keeps real page numbers, and a slotless copy goes after the last filled pocket", () => {
    shareBinder([
      { key: "loose", quantity: 1, card: { ...CARD, _id: "card2", cardNumber: "2", listingTitle: "x", players: [{ _id: "p2", name: "Loose Copy" }] } },
      { key: "a", quantity: 1, slot: 0, card: CARD },
      { key: "far", quantity: 1, slot: 19, card: { ...CARD, _id: "card3", cardNumber: "3", players: [{ _id: "p3", name: "Far Page" }] } },
    ]);
    renderAt(BINDER_URL);
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(router.search).toBe("?page=2");
    expect(within(screen.getByRole("group", { name: "Page 2" })).getAllByText("Empty pocket")).toHaveLength(9);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    const third = screen.getByRole("group", { name: "Page 3" });
    expect(within(third).getByRole("button", { name: /Far Page.*pocket 2 on page 3/ })).toBeTruthy();
    expect(within(third).getByRole("button", { name: /Loose Copy.*pocket 3 on page 3/ })).toBeTruthy();
  });

  it("never loses a copy whose pocket is already taken", () => {
    shareBinder([
      { key: "a", quantity: 1, slot: 0, card: CARD },
      { key: "b", quantity: 1, slot: 0, card: { ...CARD, _id: "card2", cardNumber: "2", players: [{ _id: "p2", name: "Second Copy" }] } },
    ]);
    renderAt(BINDER_URL);
    expect(screen.getByRole("button", { name: /Second Copy.*pocket 2 on page 1/ })).toBeTruthy();
  });

  it("reads every page before drawing the binder, with no Show more", () => {
    const loadMore = vi.fn();
    queries.status = "CanLoadMore";
    queries.loadMore = loadMore;
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderAt(BINDER_URL);
    expect(loadMore).toHaveBeenCalledWith(60);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /open$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  describe("while it reads", () => {
    const reading = (done: number, count: unknown) => {
      queries.status = "LoadingMore";
      shareBinder(
        Array.from({ length: done }, (_, i) => ({ key: `k${i}`, quantity: 1, slot: i, card: CARD })),
        { description: "Every Ohtani", count },
      );
    };

    it.each([false, true])("shows the count, the description and how far it has got (wide: %s)", (wide) => {
      setScreen({ wide });
      reading(120, { copies: 950, lines: 900 });
      renderAt(BINDER_URL);
      expect(screen.getByText("Every Ohtani")).toBeTruthy();
      expect(screen.getByText("950 cards")).toBeTruthy();
      expect(screen.getByText("Sleeving 120 of 900 cards…")).toBeTruthy();
      expect(screen.queryByRole("region", { name: /open$/ })).toBeNull();
    });

    it("the progress line is for the eye: only the spinner's status is announced", () => {
      reading(120, { copies: 900, lines: 900 });
      renderAt(BINDER_URL);
      expect(screen.getByRole("status").textContent).toBe("Loading…");
    });

    it("says something true with no count, and before the first page", () => {
      reading(60, null);
      renderAt(BINDER_URL);
      expect(screen.getByText("Sleeving 60 cards…")).toBeTruthy();
      cleanup();
      reading(0, { copies: 900, lines: 900 });
      renderAt(BINDER_URL);
      expect(screen.getByText("Sleeving the cards…")).toBeTruthy();
    });

    it("keeps saying so before the binder's own header has arrived", () => {
      queries.binder = undefined;
      renderAt(BINDER_URL);
      expect(screen.getByText("Sleeving the cards…")).toBeTruthy();
    });

    it("never counts past the total when the stored count is behind", () => {
      reading(70, { copies: 60, lines: 60 });
      renderAt(BINDER_URL);
      expect(screen.getByText("Sleeving 70 of 70 cards…")).toBeTruthy();
    });

    it("the name slot holds while the profile loads, then the collector's name, never ours in between", () => {
      queries.profile = undefined;
      reading(1, null);
      const redraw = renderAt(BINDER_URL);
      expect(document.querySelector("[data-name-slot]")).not.toBeNull();
      expect(screen.queryByRole("link", { name: "NeonBinder" })).toBeNull();
      queries.profile = { username: "ace", displayName: "Ace Collector" };
      redraw();
      expect(document.querySelector("[data-name-slot]")).toBeNull();
      expect(screen.getByRole("link", { name: /Ace Collector/ })).toBeTruthy();
    });

    it("an unknown collector, or a bad link, still falls back to NeonBinder", () => {
      queries.profile = null;
      reading(1, null);
      renderAt(BINDER_URL);
      expect(screen.getByRole("link", { name: "NeonBinder" })).toBeTruthy();
      cleanup();
      queries.profile = undefined;
      renderAt("/u/NOT%20OK/binders/ohtani-rainbow-k7f3q2");
      expect(screen.getByRole("link", { name: "NeonBinder" })).toBeTruthy();
    });
  });

  describe("says how to turn the pages on the screen in hand", () => {
    const FAR = { key: "far", quantity: 1, slot: 9, card: CARD };
    const NEAR = { key: "a", quantity: 1, slot: 0, card: CARD };

    it("a phone says swipe", () => {
      setScreen({ wide: false, touch: true });
      shareBinder([NEAR, FAR]);
      renderAt(BINDER_URL);
      expect(screen.getByText("Tap a card to pop it out. Swipe to turn.")).toBeTruthy();
    });

    it("a narrow window with a mouse doesn't", () => {
      shareBinder([NEAR, FAR]);
      renderAt(BINDER_URL);
      expect(screen.getByText("Tap a card to pop it out.")).toBeTruthy();
      expect(document.body.textContent).not.toContain("Swipe");
    });

    it("the cover on a touch tablet says swipe, and names no key it doesn't have", () => {
      setScreen({ wide: true, touch: true });
      shareBinder([NEAR, FAR]);
      renderAt(BINDER_URL);
      expect(screen.getByText("Swipe to turn the pages. Tap a card to pop it out.")).toBeTruthy();
      expect(document.body.textContent).not.toContain("PageUp");
    });

    it("the cover with a keyboard names the keys", () => {
      setScreen({ wide: true });
      shareBinder([NEAR, FAR]);
      renderAt(BINDER_URL);
      expect(screen.getByText(/PageUp and PageDown turn the pages/)).toBeTruthy();
      expect(document.body.textContent).not.toContain("Swipe");
    });
  });

  describe("photos", () => {
    const shot = (name: string) => ({ imageUrl: `https://img.test/${name}.jpg`, thumbUrl: `https://img.test/${name}-t.jpg` });
    const atSlot = (name: string, slot: number, photos: unknown = { front: shot(name) }) => ({
      key: name,
      quantity: 1,
      slot,
      card: { ...CARD, _id: `card-${name}`, players: [{ _id: name, name }] },
      photos,
    });
    const fetched: string[] = [];
    beforeEach(() => {
      fetched.length = 0;
      vi.stubGlobal(
        "Image",
        class {
          set src(url: string) {
            fetched.push(url);
          }
        },
      );
    });
    afterEach(() => vi.unstubAllGlobals());

    it("a phone fetches the pages either side, and not the one it is showing", () => {
      shareBinder([atSlot("one", 0), atSlot("two", 9), atSlot("three", 18), atSlot("four", 27)]);
      renderAt(`${BINDER_URL}?page=2`);
      expect(fetched.sort()).toEqual([shot("one").thumbUrl, shot("three").thumbUrl].sort());
      fetched.length = 0;
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(fetched.sort()).toEqual([shot("two").thumbUrl, shot("four").thumbUrl].sort());
    });

    it("a wide screen fetches both pages of the next spread", () => {
      setScreen({ wide: true });
      shareBinder([atSlot("one", 0), atSlot("two", 9), atSlot("three", 18), atSlot("four", 27)]);
      renderAt(BINDER_URL);
      expect(fetched.sort()).toEqual([shot("two").thumbUrl, shot("three").thumbUrl].sort());
    });

    it("takes the back when a pocket has only that", () => {
      shareBinder([atSlot("one", 0), atSlot("two", 9, { back: shot("two-back") })]);
      renderAt(BINDER_URL);
      expect(fetched).toEqual([shot("two-back").thumbUrl]);
    });

    it("a page turn paints no old card: the pocket and its focus stay, the picture is new", () => {
      shareBinder([atSlot("one", 0), atSlot("two", 9)]);
      renderAt(BINDER_URL);
      const button = pocket(/pocket 1 on page 1/);
      const picture = button.querySelector("img")!;
      expect(picture.getAttribute("src")).toBe(shot("one").thumbUrl);
      button.focus();
      fireEvent.keyDown(button, { key: "PageDown" });
      const after = pocket(/pocket 1 on page 2/);
      expect(after).toBe(button);
      expect(document.activeElement).toBe(button);
      const next = after.querySelector("img")!;
      expect(next).not.toBe(picture);
      expect(next.getAttribute("src")).toBe(shot("two").thumbUrl);
    });

    it("a photo on its way wears a tone, and sheds it once it arrives or fails", () => {
      shareBinder([atSlot("one", 0), atSlot("two", 1)]);
      renderAt(BINDER_URL);
      const first = pocket(/pocket 1 on page 1/);
      const second = pocket(/pocket 2 on page 1/);
      expect(first.querySelector(".nb-card-loading")).not.toBeNull();
      fireEvent.load(first.querySelector("img")!);
      expect(first.querySelector(".nb-card-loading")).toBeNull();
      fireEvent.error(second.querySelector("img")!);
      expect(second.querySelector(".nb-card-loading")).toBeNull();
    });

    it("an empty pocket and a drawn card never wear it", () => {
      shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
      renderAt(BINDER_URL);
      expect(document.querySelector(".nb-card-loading")).toBeNull();
    });

    it("opening a card with two sides fetches its back; a card with one side fetches nothing more", () => {
      shareBinder([atSlot("one", 0, { front: shot("f"), back: shot("b") }), atSlot("two", 1, { front: shot("only") })]);
      renderAt(BINDER_URL);
      fireEvent.click(pocket(/pocket 1 on page 1/));
      expect(fetched).toEqual(expect.arrayContaining([shot("b").thumbUrl, shot("b").imageUrl]));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      fetched.length = 0;
      fireEvent.click(pocket(/pocket 2 on page 1/));
      expect(fetched).toEqual([]);
    });

    it("a sorted binder with two copies of one card: only the copy with the photo shows it", () => {
      const withPhoto = { key: "shot", quantity: 1, card: CARD, photos: { front: shot("mine"), back: shot("mine-back") } };
      const plain = { key: "plain", quantity: 1, card: CARD };
      shareBinder([plain, withPhoto], { layout: { sort: "checklist", emptySlots: false, smart: false } });
      renderAt(BINDER_URL);
      const ofKey = (key: string) => document.querySelector<HTMLElement>(`[data-copy-key="${key}"]`)!;
      expect(ofKey("shot").querySelector("img")?.getAttribute("src")).toBe(shot("mine").thumbUrl);
      expect(ofKey("plain").querySelector("img")).toBeNull();

      fireEvent.click(ofKey("plain"));
      const plainDialog = screen.getByRole("dialog");
      expect(plainDialog.querySelector("img")).toBeNull();
      expect(within(plainDialog).queryByRole("link", { name: /full size/ })).toBeNull();
      fireEvent.keyDown(plainDialog, { key: "Escape" });

      fireEvent.click(ofKey("shot"));
      const shotDialog = screen.getByRole("dialog");
      expect(within(shotDialog).getByRole("img", { name: new RegExp(`^${LABEL}`) }).getAttribute("src")).toBe(shot("mine").imageUrl);
      expect(within(shotDialog).getByRole("button", { name: "See the back" })).toBeTruthy();
    });

    it("NEO-381: a stock photo wears a Stock photo chip on its corner, on the tile and in the top loader", () => {
      const stock = { key: "stock", quantity: 1, card: CARD, photos: { front: shot("stock"), source: "catalog" } };
      const own = { key: "own", quantity: 1, card: { ...CARD, _id: "card-own" }, photos: { front: shot("own") } };
      shareBinder([stock, own], { layout: { sort: "checklist", emptySlots: false, smart: false } });
      renderAt(BINDER_URL);
      const ofKey = (key: string) => document.querySelector<HTMLElement>(`[data-copy-key="${key}"]`)!;
      fireEvent.click(ofKey("stock"));
      const stockDialog = screen.getByRole("dialog");
      const chip = within(stockDialog).getAllByText("Stock photo").find((el) => el.getAttribute("aria-hidden") === "true");
      expect(chip).toBeTruthy();
      expect(within(stockDialog).getByRole("img", { name: /^Stock photo of / })).toBeTruthy();
      fireEvent.keyDown(stockDialog, { key: "Escape" });
      fireEvent.click(ofKey("own"));
      expect(within(screen.getByRole("dialog")).queryByText("Stock photo")).toBeNull();
    });

    it("NEO-381: on Up for Trade a stock photo's top loader wears the Stock photo chip and caption, as a binder's does", () => {
      queries.shelf = { count: { copies: 1, lines: 1 } };
      queries.copies = [{ key: "a", quantity: 1, upForTrade: true, card: CARD, photos: { front: shot("stock"), source: "catalog" } }];
      renderAt("/u/ace/up-for-trade");
      fireEvent.click(pocket());
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByRole("img", { name: /^Stock photo of / })).toBeTruthy();
      const labels = within(dialog).getAllByText("Stock photo");
      expect(labels.some((el) => el.getAttribute("aria-hidden") === "true")).toBe(true);
      expect(labels).toHaveLength(2);
    });
  });

  it("an empty binder says so, and draws no binder", () => {
    shareBinder([], { description: "Every Ohtani" });
    renderAt(BINDER_URL);
    expect(screen.getByText("This binder is empty for now.")).toBeTruthy();
    expect(screen.getByText("Every Ohtani")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /open$/ })).toBeNull();
  });

  it("a sorted binder with shared empty slots shows a need pocket that does nothing", () => {
    const need = { ...CARD, _id: "card9", cardNumber: "9", players: [{ _id: "p9", name: "Need Ninety" }] };
    shareBinder([{ key: "a", quantity: 1, card: CARD }], { layout: { sort: "checklist", emptySlots: true, smart: false } });
    queries.needs = { needs: [{ card: need }], supported: true, truncated: false };
    renderAt(BINDER_URL);
    expect(screen.getByText(/Need Ninety.*this binder still needs it/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Need Ninety/ })).toBeNull();
    expect(pocket()).toBeTruthy();
  });

  it("an unsorted binder keeps its Still needs section below the binder", () => {
    const need = { ...CARD, _id: "card9", cardNumber: "9", players: [{ _id: "p9", name: "Need Ninety" }] };
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }], { layout: { emptySlots: true, smart: true } });
    queries.needs = { needs: [{ card: need }], supported: true, truncated: false };
    renderAt(BINDER_URL);
    expect(screen.getByRole("heading", { level: 2, name: "Still needs" })).toBeTruthy();
    expect(screen.getAllByText(/Need Ninety/).length).toBeGreaterThan(0);
  });

  it("a pocket shows that copy's own photo, not another copy's of the same card", () => {
    shareBinder([
      { key: "a", quantity: 1, slot: 0, card: CARD, photos: { front: FRONT } },
      { key: "b", quantity: 1, slot: 1, card: CARD },
    ]);
    renderAt(BINDER_URL);
    expect(pocket(/pocket 1 on page 1/).querySelector("img")?.getAttribute("src")).toBe(FRONT.thumbUrl);
    expect(pocket(/pocket 2 on page 1/).querySelector("img")).toBeNull();
  });

  it.each([
    ["stored", {}],
    ["sorted", { layout: { sort: "checklist", emptySlots: false, smart: false } }],
  ])("a %s binder skips a copy with no card to draw", (_kind, header) => {
    shareBinder(
      [
        { key: "none", quantity: 1, slot: 0 },
        { key: "a", quantity: 1, slot: 1, card: CARD },
      ],
      header,
    );
    renderAt(BINDER_URL);
    expect(within(screen.getByRole("group", { name: "Page 1" })).getAllByRole("button")).toHaveLength(1);
    expect(document.body.textContent).not.toContain("No longer in the catalog");
  });

  it("on a wide screen: the spread, its inside cover with no owner's controls, and PageDown", () => {
    setScreen({ wide: true });
    shareBinder(
      [
        { key: "a", quantity: 1, slot: 0, card: CARD },
        { key: "far", quantity: 1, slot: 9, card: CARD },
      ],
      { description: "Every Ohtani" },
    );
    renderAt(BINDER_URL);
    expect(screen.getByText("Inside cover and page 1 of 2")).toBeTruthy();
    const binder = screen.getByRole("region", { name: "Ohtani rainbow, open" });
    expect(within(binder).getByText("Every Ohtani")).toBeTruthy();
    expect(within(binder).getByText("2 cards")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Rename|settings|label/i })).toBeNull();
    fireEvent.keyDown(document.body, { key: "PageDown" });
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
    expect(router.search).toBe("?page=2");
    fireEvent.keyDown(document.body, { key: "PageUp" });
    expect(screen.getByText("Inside cover and page 1 of 2")).toBeTruthy();
    expect(router.search).toBe("");
  });

  it("a pasted link opens on its page", () => {
    shareBinder([
      { key: "a", quantity: 1, slot: 0, card: CARD },
      { key: "far", quantity: 1, slot: 9, card: CARD },
    ]);
    renderAt(`${BINDER_URL}?page=2`);
    expect(screen.getByRole("group", { name: "Page 2" })).toBeTruthy();
  });
});

describe("turning a shared binder's pages keeps focus (NEO-444)", () => {
  const NEAR = { key: "a", quantity: 1, slot: 0, card: CARD };
  const SECOND = { key: "b", quantity: 1, slot: 10, card: { ...CARD, _id: "card2", cardNumber: "2", players: [{ _id: "p2", name: "Second Page" }] } };

  it("PageDown from a pocket with nothing below it lands on the new page's first card", () => {
    shareBinder([NEAR, SECOND]);
    renderAt(BINDER_URL);
    const opener = pocket(/pocket 1 on page 1/);
    opener.focus();
    fireEvent.keyDown(opener, { key: "PageDown" });
    expect(screen.getByRole("group", { name: "Page 2" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Second Page/ }));
  });

  it("a new page with no card at all lands on the turn button that still goes somewhere", () => {
    shareBinder([NEAR, { ...SECOND, slot: 18 }]);
    renderAt(BINDER_URL);
    const opener = pocket(/pocket 1 on page 1/);
    opener.focus();
    fireEvent.keyDown(opener, { key: "PageDown" });
    expect(screen.getByRole("group", { name: "Page 2" })).toBeTruthy();
    expect(document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent).toMatch(/page/i);
    expect(document.activeElement?.tagName).toBe("BUTTON");
    expect(document.activeElement?.getAttribute("aria-disabled")).toBeNull();
  });

  it("PageDown from the page's body moves no focus", () => {
    shareBinder([NEAR, SECOND]);
    renderAt(BINDER_URL);
    fireEvent.keyDown(document.body, { key: "PageDown" });
    expect(screen.getByRole("group", { name: "Page 2" })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ["a phone", false, "Next page", "Previous page"],
    ["a wide screen", true, "Next pages", "Previous pages"],
  ])("on %s the press that reaches the end keeps focus on the turn button, which then does nothing", (_screen, wide, nextName, previousName) => {
    setScreen({ wide });
    shareBinder([NEAR, SECOND]);
    renderAt(BINDER_URL);
    const previous = screen.getByRole("button", { name: previousName });
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    const next = screen.getByRole("button", { name: nextName });
    expect(next.getAttribute("aria-disabled")).toBeNull();
    next.focus();
    fireEvent.click(next);
    expect(router.search).toBe("?page=2");
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect((next as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    expect(router.search).toBe("?page=2");
    expect(previous.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("the top loader (NEO-444)", () => {
  const COPY = {
    key: "a",
    quantity: 3,
    condition: "Near Mint",
    grading: { grader: "PSA", grade: "10" },
    slot: 0,
    upForTrade: true,
    card: { ...CARD, notes: "Short print, about 1:120 packs" },
    photos: { front: FRONT, back: BACK },
  };

  it("pops the card out with its title and everything the tile showed, in the URL", () => {
    shareBinder([COPY]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket());
    expect(router.search).toBe("?card=a");
    const dialog = screen.getByRole("dialog", { name: new RegExp(`^${LABEL}`) });
    expect(within(dialog).getByRole("heading", { level: 2, name: new RegExp(`^${LABEL}`) })).toBeTruthy();
    expect(within(dialog).getByText("PSA 10")).toBeTruthy();
    expect(within(dialog).getByText("×3")).toBeTruthy();
    expect(within(dialog).getByText("Trade")).toBeTruthy();
    expect(within(dialog).getByText("Short print, about 1:120 packs")).toBeTruthy();
    expect(within(dialog).getByRole("img", { name: new RegExp(`^${LABEL}`) }).getAttribute("src")).toBe(FRONT.imageUrl);
    expect(within(dialog).getByRole("link", { name: /See it full size/ }).getAttribute("href")).toBe(FRONT.imageUrl);
  });

  it("See the back shows the back photo, and See the front returns", () => {
    shareBinder([COPY]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket());
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "See the back" }));
    expect(within(dialog).getByRole("img", { name: /the back$/ }).getAttribute("src")).toBe(BACK.imageUrl);
    expect(within(dialog).getByRole("link", { name: /See it full size/ }).getAttribute("href")).toBe(BACK.imageUrl);
    fireEvent.click(within(dialog).getByRole("button", { name: "See the front" }));
    expect(within(dialog).getByRole("img", { name: new RegExp(`^${LABEL}`) }).getAttribute("src")).toBe(FRONT.imageUrl);
  });

  it("with no photo it draws the card; with only one side there is no flip", () => {
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("img", { name: new RegExp(`^${LABEL}`) }).tagName).toBe("DIV");
    expect(within(dialog).queryByRole("button", { name: "See the back" })).toBeNull();
    expect(within(dialog).queryByRole("link", { name: /full size/ })).toBeNull();
  });

  it("marks a collector's own card as not in the catalog, and never shows a copy's own notes", () => {
    shareBinder([
      {
        key: "u1",
        quantity: 1,
        slot: 0,
        notes: "Paid too much for this",
        unlisted: {
          cardNumber: "77",
          player: "Rookie Nobody",
          set: null,
          variant: null,
          requestedSet: { sport: null, year: "1996", brand: "Playoff", name: "Contenders" },
        },
      },
    ]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket(/Rookie Nobody/));
    expect(within(screen.getByRole("dialog")).getByText("Not in the NeonBinder catalog")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Paid too much");
  });

  it.each([
    ["Escape", () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })],
    ["the close button", () => fireEvent.click(screen.getByRole("button", { name: "Close the top loader" }))],
    ["the backdrop", () => fireEvent.click(screen.getByRole("dialog").previousElementSibling!)],
    ["Back", () => act(() => router.back())],
  ])("%s puts it down and hands focus back to the pocket", (_how, close) => {
    shareBinder([COPY]);
    renderAt(BINDER_URL);
    const opener = pocket();
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("dialog")).toBeTruthy();
    close();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("");
    expect(document.activeElement).toBe(pocket());
  });

  it("a shared link opens the card on its page; closing stays there", () => {
    shareBinder([
      { key: "a", quantity: 1, slot: 0, card: CARD },
      { key: "far", quantity: 1, slot: 9, card: { ...CARD, _id: "card3", cardNumber: "3", players: [{ _id: "p3", name: "Far Page" }] } },
    ]);
    renderAt(`${BINDER_URL}?card=far`);
    expect(screen.getByRole("dialog", { name: /Far Page/ })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("?page=2");
    expect(screen.getByRole("group", { name: "Page 2" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Far Page/ }));
  });

  it("a card key that isn't in this binder opens nothing", () => {
    shareBinder([COPY]);
    renderAt(`${BINDER_URL}?card=nope`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pocket()).toBeTruthy();
  });

  const FAR = { key: "far", quantity: 1, slot: 9, card: { ...CARD, _id: "card3", cardNumber: "3", players: [{ _id: "p3", name: "Far Page" }] } };
  const NEAR = { key: "a", quantity: 1, slot: 0, card: CARD };

  it("a link whose page doesn't hold its card opens on the card's page, and puts down there", () => {
    shareBinder([NEAR, FAR]);
    renderAt(`${BINDER_URL}?card=far&page=1`);
    expect(screen.getByRole("dialog", { name: /Far Page/ })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Page 2" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(router.search).toBe("?page=2");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Far Page/ }));
  });

  it("the same the other way: a card on page 1 with a link asking for page 2", () => {
    shareBinder([NEAR, FAR]);
    renderAt(`${BINDER_URL}?card=a&page=2`);
    expect(screen.getByRole("group", { name: "Page 1" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(router.search).toBe("");
    expect(document.activeElement).toBe(pocket(/pocket 1 on page 1/));
  });

  it("a card that isn't here leaves the URL, and the page it asked for stays", () => {
    shareBinder([NEAR, FAR]);
    renderAt(`${BINDER_URL}?card=nope&page=2`);
    expect(router.search).toBe("?page=2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the owner takes the open card out: it closes, and focus lands on the first card there", () => {
    const second = { ...NEAR, key: "b", slot: 1 };
    shareBinder([NEAR, second]);
    const redraw = renderAt(`${BINDER_URL}?card=a`);
    expect(screen.getByRole("dialog")).toBeTruthy();
    queries.copies = [second];
    redraw();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("");
    expect(document.activeElement).toBe(pocket(/pocket 2 on page 1/));
  });

  it("the owner takes out the last card: focus lands on the binder's heading", () => {
    shareBinder([NEAR]);
    const redraw = renderAt(`${BINDER_URL}?card=a`);
    queries.copies = [];
    redraw();
    expect(screen.getByText("This binder is empty for now.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Ohtani rainbow" }));
  });

  it.each(["LoadingMore", "CanLoadMore", "LoadingFirstPage"])(
    "a live update that moves the reader to %s keeps the binder and the open card",
    (status) => {
      shareBinder([NEAR]);
      const redraw = renderAt(BINDER_URL);
      fireEvent.click(pocket());
      const dialog = screen.getByRole("dialog");
      queries.status = status;
      if (status === "LoadingFirstPage") queries.copies = [];
      redraw();
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(screen.getByRole("region", { name: /open$/ })).toBeTruthy();
      expect(screen.queryByText("Loading…")).toBeNull();
    },
  );

  it("says which side is showing only after a flip, never on opening", () => {
    shareBinder([COPY]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket());
    const dialog = screen.getByRole("dialog");
    const status = within(dialog).getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.click(within(dialog).getByRole("button", { name: "See the back" }));
    expect(status.textContent).toBe("Showing the back");
    fireEvent.click(within(dialog).getByRole("button", { name: "See the front" }));
    expect(status.textContent).toBe("Showing the front");
  });

  it("reads how many in words, and a photo of the back alone says it is the back", () => {
    shareBinder([{ ...COPY, photos: { back: BACK } }]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("×3").getAttribute("aria-hidden")).toBe("true");
    expect(within(dialog).getByText("3 copies")).toBeTruthy();
    expect(within(dialog).getByRole("img", { name: /the back$/ }).getAttribute("src")).toBe(BACK.imageUrl);
  });

  it("the space around the card closes it; the card and its words don't", () => {
    shareBinder([COPY]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket());
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("heading", { level: 2 }));
    fireEvent.click(within(dialog).getByRole("group", { name: "About this card" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(dialog.querySelector(".nb-toploader-stage")!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("a scroller is a tab stop only when it has something to scroll", () => {
    const overflow = (taller: boolean) =>
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
        return taller ? this.clientHeight + 1 : this.clientHeight;
      });
    afterEach(() => vi.restoreAllMocks());

    it.each([
      [true, "0", "This card and its details"],
      [false, null, null],
    ])("the top loader's stage, content taller: %s", (taller, tabIndex, name) => {
      overflow(taller);
      shareBinder([COPY]);
      renderAt(BINDER_URL);
      fireEvent.click(pocket());
      const stage = screen.getByRole("dialog").querySelector(".nb-toploader-stage")!;
      expect(stage.getAttribute("tabindex")).toBe(tabIndex);
      expect(stage.getAttribute("aria-label")).toBe(name);
    });

    it.each([
      [true, "0", "About this binder"],
      [false, null, null],
    ])("the inside cover, content taller: %s", (taller, tabIndex, name) => {
      overflow(taller);
      setScreen({ wide: true });
      shareBinder([COPY], { description: "Every Ohtani" });
      renderAt(BINDER_URL);
      const cover = screen.getByText("Every Ohtani").parentElement!;
      expect(cover.getAttribute("tabindex")).toBe(tabIndex);
      expect(cover.getAttribute("aria-label")).toBe(name);
    });
  });

  it("holds the page behind it still while open", () => {
    shareBinder([COPY]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket());
    expect(document.documentElement.style.overflow).toBe("hidden");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("PageDown does not turn the binder behind an open card", () => {
    shareBinder([
      { key: "a", quantity: 1, slot: 0, card: CARD },
      { key: "far", quantity: 1, slot: 9, card: CARD },
    ]);
    renderAt(BINDER_URL);
    fireEvent.click(pocket(/pocket 1 on page 1/));
    fireEvent.keyDown(document.body, { key: "PageDown" });
    expect(router.search).toBe("?card=a");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// A shared box (NEO-804)
// ───────────────────────────────────────────────────────────────────────────

describe("a shared box is the open box, read-only (NEO-804)", () => {
  const BOX_URL = "/u/ace/boxes/show-box-k7f3q2";
  const SECOND = {
    key: "b",
    quantity: 3,
    slot: 4,
    card: { ...CARD, _id: "card2", cardNumber: "2", players: [{ _id: "p2", name: "Darryl Strawberry" }] },
  };

  function shareBox(copies: unknown[], header: Record<string, unknown> = {}) {
    queries.box = { name: "Show box", count: { copies: copies.length, lines: copies.length }, ...header };
    queries.copies = copies;
  }

  it("a private, mistyped or missing box shows the same not-found", () => {
    queries.box = null;
    renderAt(BOX_URL);
    expect(screen.getByRole("heading", { name: "Nothing to see here" })).toBeTruthy();
    expect(screen.getByText(/This page is private, or the link isn't quite right/)).toBeTruthy();
    expect(document.title).toBe("Nothing to see here · NeonBinder");
  });

  it("a bad username is not-found without asking the server", () => {
    queries.box = { name: "Should not show", count: null };
    renderAt("/u/NOT%20OK/boxes/show-box-k7f3q2");
    expect(screen.getByRole("heading", { name: "Nothing to see here" })).toBeTruthy();
    expect(screen.queryByText("Should not show")).toBeNull();
  });

  it("names the box, its description and its tally", () => {
    shareBox([{ key: "a", quantity: 2, slot: 0, card: CARD }], { description: "Dime-box finds", count: { copies: 259, lines: 40 } });
    renderAt(BOX_URL);
    expect(screen.getByRole("heading", { level: 1, name: "Show box" })).toBeTruthy();
    expect(screen.getByText("Dime-box finds")).toBeTruthy();
    expect(screen.getByText("259 Cards for Sale")).toBeTruthy();
    // The owner's tally style: a large bold line, not small grey text.
    expect(screen.getByText("259 Cards for Sale").className).toMatch(/text-lg.*font-bold|font-bold.*text-lg/);
    expect(document.head.querySelector('meta[name="robots"][content="noindex"]')).not.toBeNull();
  });

  it("reads one card as 1 Card for Sale, and says nothing for a box never counted", () => {
    shareBox([{ key: "a", quantity: 1, slot: 0, card: CARD }], { count: { copies: 1, lines: 1 } });
    renderAt(BOX_URL);
    expect(screen.getByText("1 Card for Sale")).toBeTruthy();
    cleanup();
    shareBox([{ key: "a", quantity: 1, slot: 0, card: CARD }], { count: null });
    renderAt(BOX_URL);
    expect(screen.queryByText(/for Sale/)).toBeNull();
  });

  it("draws only the rows that hold cards, each counting them, with the cards in the rows the owner filed them in", () => {
    shareBox([{ key: "a", quantity: 1, slot: 0, card: CARD }, SECOND]);
    renderAt(BOX_URL);
    const region = screen.getByRole("region", { name: "Show box, open" });
    const rows = within(region).getAllByRole("group");
    expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual(["Row 1, 1 card", "Row 5, 3 cards"]);
    expect(within(rows[0]).getByRole("button", { name: /Dwight Gooden/ })).toBeTruthy();
    expect(within(rows[1]).getByRole("button", { name: /Darryl Strawberry/ })).toBeTruthy();
    expect(within(rows[1]).getByText("×3")).toBeTruthy();
    // No tray for cards in no row when there are none.
    expect(screen.queryByRole("group", { name: "Cards not in a row" })).toBeNull();
  });

  it("a box whose cards are all in no row shows just the cards, with no rows and no heading", () => {
    shareBox([{ key: "loose", quantity: 1, card: CARD }]);
    renderAt(BOX_URL);
    // No rows, so the group carries no label.
    const cards = screen.getByRole("region", { name: "Show box, open" });
    expect(within(cards).getByRole("button", { name: /Dwight Gooden/ })).toBeTruthy();
    expect(screen.queryByRole("group", { name: /^Cards/ })).toBeNull();
    expect(screen.queryByRole("group", { name: /^Row / })).toBeNull();
    expect(document.body.textContent).not.toContain("Not sorted into a row yet");
  });

  it("has nothing for a visitor to do but press a card: no picker, no Alt+arrows, no owner's words", () => {
    shareBox([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderAt(BOX_URL);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringMatching(/Dwight Gooden, for sale$/)]);
    const card = screen.getByRole("button", { name: /Dwight Gooden/ });
    expect(card.getAttribute("aria-keyshortcuts")).toBeNull();
    const text = document.body.textContent ?? "";
    for (const word of ["Box settings", "Share", "Hunt for a card", "Drag a card", "Listed on", "Sort by set", "Edit label", "Print label", "Rename or delete"]) {
      expect(text).not.toContain(word);
    }
    // No price and no marketplace link, ever.
    expect(text).not.toMatch(/\$\d/);
    expect(document.querySelector("a[href*='ebay'], a[href*='buysportscards'], a[href*='sportlots']")).toBeNull();
  });

  it("a box sorted by set flows in set order with its set divider, and still only a card to press", () => {
    shareBox([{ key: "a", quantity: 1, slot: 3, card: CARD }], { sortBySet: true });
    renderAt(BOX_URL);
    expect(screen.getByRole("listitem", { name: /^Set divider: / })).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "Cards not in a row" })).toBeNull();
  });

  it("an empty box says so", () => {
    shareBox([]);
    renderAt(BOX_URL);
    expect(screen.getByText("This box is empty for now.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /open$/ })).toBeNull();
  });

  it("says it is digging before the first page is in", () => {
    queries.status = "LoadingFirstPage";
    shareBox([]);
    renderAt(BOX_URL);
    expect(screen.getByText("Digging through the box…")).toBeTruthy();
    cleanup();
    queries.box = undefined;
    renderAt(BOX_URL);
    expect(screen.getByText("Digging through the box…")).toBeTruthy();
  });

  // NEO-815: a box of 2,000 lines or fewer reads itself whole, a page of 200 at a time; there is no Dig deeper.
  const FIRST = { key: "a", quantity: 1, slot: 0, card: CARD };
  const statusTexts = () => screen.getAllByRole("status").map((el) => el.textContent);

  it("loads itself a page of 200 at a time, with no Dig deeper to press", () => {
    const loadMore = vi.fn();
    queries.status = "CanLoadMore";
    queries.loadMore = loadMore;
    shareBox([FIRST]);
    renderAt(BOX_URL);
    // The box draws what it has now, and asks for the next page by itself.
    expect(screen.getByRole("button", { name: /Dwight Gooden/ })).toBeTruthy();
    expect(loadMore).toHaveBeenCalledTimes(1);
    expect(loadMore).toHaveBeenCalledWith(200);
    expect(screen.queryByRole("button", { name: /Dig deeper/ })).toBeNull();
    expect(statusTexts()).toContain("Loading more cards…");
  });

  it("keeps the one loading line steady from the first page to the last, and says nothing once the read is whole", () => {
    queries.status = "CanLoadMore";
    shareBox([FIRST]);
    const redraw = renderAt(BOX_URL);
    expect(statusTexts()).toContain("Loading more cards…");
    // The page in flight, then the next one asked for: the line never blinks off between them.
    queries.status = "LoadingMore";
    redraw();
    expect(statusTexts()).toContain("Loading more cards…");
    queries.status = "CanLoadMore";
    shareBox([FIRST, SECOND]);
    redraw();
    expect(statusTexts()).toContain("Loading more cards…");
    queries.status = "Exhausted";
    redraw();
    expect(statusTexts()).not.toContain("Loading more cards…");
    expect(screen.queryByRole("button", { name: /Dig deeper/ })).toBeNull();
  });

  it("never offers Dig deeper, whatever the stored count says is still to come, or when it was never counted", () => {
    queries.status = "CanLoadMore";
    shareBox([FIRST, SECOND], { count: { copies: 40, lines: 10 } });
    renderAt(BOX_URL);
    expect(screen.queryByRole("button", { name: /Dig deeper/ })).toBeNull();
  });

  it("an exhausted box offers no Dig deeper and no loading line", () => {
    shareBox([FIRST, SECOND]);
    renderAt(BOX_URL);
    expect(screen.queryByRole("button", { name: /Dig deeper/ })).toBeNull();
    expect(statusTexts()).not.toContain("Loading more cards…");
  });

  describe("the top loader", () => {
    const COPY = {
      key: "a",
      quantity: 3,
      condition: "Near Mint",
      grading: { grader: "PSA", grade: "10" },
      slot: 0,
      card: { ...CARD, notes: "Short print, about 1:120 packs" },
      photos: { front: FRONT, back: BACK },
    };
    const open = () => screen.getByRole("button", { name: new RegExp(`^${LABEL}`) });

    it("pressing a card pushes ?card= and pops it out, with no price or owner's note", () => {
      shareBox([COPY]);
      renderAt(BOX_URL);
      fireEvent.click(open());
      expect(router.search).toBe("?card=a");
      const dialog = screen.getByRole("dialog", { name: new RegExp(`^${LABEL}`) });
      expect(within(dialog).getByText("PSA 10")).toBeTruthy();
      expect(within(dialog).getByText("Short print, about 1:120 packs")).toBeTruthy();
      expect(dialog.textContent).not.toMatch(/\$\d/);
    });

    it.each([
      ["Escape", () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })],
      ["the close button", () => fireEvent.click(screen.getByRole("button", { name: "Close the top loader" }))],
      ["Back", () => act(() => router.back())],
    ])("%s puts it down and hands focus back to the card", (_how, close) => {
      shareBox([COPY]);
      renderAt(BOX_URL);
      const opener = open();
      opener.focus();
      fireEvent.click(opener);
      expect(screen.getByRole("dialog")).toBeTruthy();
      close();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(router.search).toBe("");
      expect(document.activeElement).toBe(open());
    });

    it("a shared link opens the card, and closing stays on the box", () => {
      shareBox([COPY]);
      renderAt(`${BOX_URL}?card=a`);
      expect(screen.getByRole("dialog")).toBeTruthy();
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(router.search).toBe("");
      expect(screen.getByRole("heading", { level: 1, name: "Show box" })).toBeTruthy();
    });

    it("a card key that isn't in this box opens nothing and leaves the URL", () => {
      shareBox([COPY]);
      renderAt(`${BOX_URL}?card=nope`);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(router.search).toBe("");
    });
  });
});

describe("embedded on the profile (NEO-829)", () => {
  type Open = Parameters<typeof ProfileOpenView>[0]["open"];
  /** The profile's own entry: `open` in the URL and the marker its tile pushed, as `ProfileSections` leaves it. */
  function renderEmbedded(open: Open, search = "?open=x") {
    render(
      <Theme>
        <MemoryRouter initialEntries={[{ pathname: "/u/ace", search, state: { profileOpen: true } }]}>
          <RouterProbe />
          <ProfileOpenView username="ace" open={open} />
        </MemoryRouter>
      </Theme>,
    );
  }
  const second = { ...CARD, _id: "card2", cardNumber: "2", players: [{ _id: "p2", name: "Darryl Strawberry" }] };

  it("a binder's page turn replaces the URL and keeps the profileOpen marker", () => {
    shareBinder([
      { key: "a", quantity: 1, slot: 0, card: CARD },
      { key: "b", quantity: 1, slot: 9, card: second },
    ]);
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" }, "?open=binder.ohtani-rainbow-k7f3q2");
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(router.search).toBe("?open=binder.ohtani-rainbow-k7f3q2&page=2");
    expect(router.state).toEqual({ profileOpen: true });
  });

  it("a binder's card closed from a shared link keeps the marker too", () => {
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" }, "?open=binder.ohtani-rainbow-k7f3q2&card=a");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("?open=binder.ohtani-rainbow-k7f3q2");
    expect(router.state).toEqual({ profileOpen: true });
  });

  it("a stale card in the URL is dropped without losing the marker", () => {
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" }, "?open=binder.ohtani-rainbow-k7f3q2&card=gone");
    expect(router.search).toBe("?open=binder.ohtani-rainbow-k7f3q2");
    expect(router.state).toEqual({ profileOpen: true });
  });

  it("a box's dropped card (and its `of`) keeps the marker and the profile's `open`", () => {
    queries.box = { name: "Show box", count: { copies: 1, lines: 1 } };
    queries.copies = [{ key: "a", quantity: 1, slot: 0, card: CARD }];
    renderEmbedded({ kind: "box", slug: "show-box-k7f3q2" }, "?open=box.show-box-k7f3q2&card=a&of=card1");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("?open=box.show-box-k7f3q2");
    expect(router.state).toEqual({ profileOpen: true });
  });

  it("a card opened here pushes its own entry, and Back returns to the marked profile entry", () => {
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" }, "?open=binder.ohtani-rainbow-k7f3q2");
    fireEvent.click(pocket());
    expect(router.state).toEqual({ card: true });
    act(() => router.back());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("?open=binder.ohtani-rainbow-k7f3q2");
    expect(router.state).toEqual({ profileOpen: true });
  });

  it("a binder, a box, Up for Trade and the Want List name themselves as an h3 under the profile's h1; Up for Trade and the Want List leave it to the section's h2", () => {
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" });
    expect(screen.getByRole("heading", { level: 3, name: "Ohtani rainbow" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    cleanup();

    queries.box = { name: "Show box", count: { copies: 1, lines: 1 } };
    renderEmbedded({ kind: "box", slug: "show-box-k7f3q2" });
    expect(screen.getByRole("heading", { level: 3, name: "Show box" })).toBeTruthy();
    cleanup();

    queries.shelf = { count: { copies: 1, lines: 1 } };
    queries.copies = [{ key: "a", quantity: 1, upForTrade: true, card: CARD }];
    renderEmbedded({ kind: "up-for-trade" });
    // The profile's section h2 names it; a second heading here would read the same three times over.
    expect(screen.queryByRole("heading")).toBeNull();
    cleanup();

    renderEmbedded({ kind: "want-list" });
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText("1 card")).toBeTruthy();
  });

  it("an embedded Want List draws a tile per wanted card, under its count line and no heading", () => {
    queries.shelf = { count: { copies: 2, lines: 2 } };
    queries.copies = [
      { key: "w1", card: CARD },
      { key: "w2", card: second },
    ];
    renderEmbedded({ kind: "want-list" });
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText("2 cards")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("1985 Topps #1 Dwight Gooden")).toBeTruthy();
    expect(screen.getByText("1985 Topps #2 Darryl Strawberry")).toBeTruthy();
    expect(screen.queryByText("Nothing on the Want List right now.")).toBeNull();
  });

  it("an embedded box's count is a quiet line under the h3, not the owner's large bold tally", () => {
    queries.box = { name: "Show box", count: { copies: 259, lines: 40 } };
    renderEmbedded({ kind: "box", slug: "show-box-k7f3q2" });
    expect(screen.getByRole("heading", { level: 3, name: "Show box" })).toBeTruthy();
    const count = screen.getByText("259 Cards for Sale");
    expect(count.className).toMatch(/text-sm/);
    expect(count.className).not.toMatch(/font-bold|text-lg/);
  });

  it("an embedded empty Want List says so and draws no tiles", () => {
    queries.shelf = { count: { copies: 0, lines: 0 } };
    queries.copies = [];
    renderEmbedded({ kind: "want-list" });
    expect(screen.getByText("Nothing on the Want List right now.")).toBeTruthy();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("the embedded cover says the keys work with focus in the binder", () => {
    setScreen({ wide: true });
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }]);
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" });
    expect(screen.getByText("With focus in the binder, PageUp and PageDown turn the pages. Pick a card to pop it out.")).toBeTruthy();
  });

  it("an item the server answers null for draws nothing", () => {
    queries.binder = null;
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" });
    expect(document.body.textContent).toBe("");
  });

  it("an embedded unsorted binder's Still needs heading is an h4", () => {
    const need = { ...CARD, _id: "card9", cardNumber: "9", players: [{ _id: "p9", name: "Need Ninety" }] };
    shareBinder([{ key: "a", quantity: 1, slot: 0, card: CARD }], { layout: { emptySlots: true, smart: true } });
    queries.needs = { needs: [{ card: need }], supported: true, truncated: false };
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" });
    expect(screen.getByRole("heading", { level: 4, name: "Still needs" })).toBeTruthy();
  });

  it("PageDown from the page body does not turn an embedded binder, and from inside it does", () => {
    shareBinder([
      { key: "a", quantity: 1, slot: 0, card: CARD },
      { key: "b", quantity: 1, slot: 9, card: second },
    ]);
    renderEmbedded({ kind: "binder", slug: "ohtani-rainbow-k7f3q2" }, "?open=binder.ohtani-rainbow-k7f3q2");
    fireEvent.keyDown(document.body, { key: "PageDown" });
    expect(router.search).toBe("?open=binder.ohtani-rainbow-k7f3q2");
    fireEvent.keyDown(pocket(), { key: "PageDown" });
    expect(router.search).toBe("?open=binder.ohtani-rainbow-k7f3q2&page=2");
  });
});
