/**
 * NEO-815 — a shared box over BIG_BOX_LINES lines (`usePublicBigBox`): the page
 * asks the server to sort it when it is not sorted, opens a `card=` plus `of=`
 * link through `publicCollection.boxCopy` (the line need not be loaded), and
 * drops the link when the server does not know the key. Convex is mocked at
 * the module boundary; nothing reaches a server.
 */

import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";

const server = vi.hoisted(() => ({
  header: undefined as unknown,
  state: undefined as unknown,
  boxCopy: undefined as unknown,
  boxCopyArgs: [] as unknown[],
  startSort: vi.fn(async (_args: unknown) => null),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    switch (String(ref)) {
      case "publicCollection:box":
        return server.header;
      case "publicCollection:boxSectionsState":
        return server.state;
      case "publicCollection:boxCopy":
        server.boxCopyArgs.push(args);
        return server.boxCopy;
      default:
        return null;
    }
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
  useConvex: () => ({ query: async () => ({ copies: [], cards: [], cursor: null, done: true, sections: [], version: 1 }) }),
  useMutation: (ref: unknown) => (String(ref) === "publicCollection:startBoxSort" ? server.startSort : async () => null),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    publicCollection: {
      box: "publicCollection:box",
      boxCopies: "publicCollection:boxCopies",
      boxCopy: "publicCollection:boxCopy",
      boxSectionsState: "publicCollection:boxSectionsState",
      boxSectionPage: "publicCollection:boxSectionPage",
      boxSectionList: "publicCollection:boxSectionList",
      boxSectionLabels: "publicCollection:boxSectionLabels",
      startBoxSort: "publicCollection:startBoxSort",
    },
    publicProfile: { getPublicProfileByUsername: "publicProfile:getPublicProfileByUsername" },
  },
}));

import { PublicBoxPage } from "./PublicCollectionPage";

const router = { search: "", go: (_search: string) => {} };
function RouterProbe() {
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    router.search = search;
    router.go = (next) => void navigate({ search: next });
  });
  return null;
}

function renderAt(path: string) {
  const ui = () => (
    <Theme>
      <MemoryRouter initialEntries={[path]}>
        <RouterProbe />
        <Routes>
          <Route path="/u/:username/boxes/:path" element={<PublicBoxPage />} />
        </Routes>
      </MemoryRouter>
    </Theme>
  );
  const { rerender } = render(ui());
  return () => rerender(ui());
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

const BOX_URL = "/u/ace/boxes/show-box-k7f3q2";
const BUILT = { state: "built", rows: [{ slot: null, lines: 2001, copies: 2001 }], version: 1 };

beforeEach(() => {
  server.header = { name: "Show box", count: { copies: 2001, lines: 2001 } };
  server.state = BUILT;
  server.boxCopy = undefined;
  server.boxCopyArgs = [];
  server.startSort.mockClear();
  router.search = "";
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduced-motion"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

describe("a shared big box", () => {
  it("asks the server to sort a box that is not sorted yet, once, however often the counts change", () => {
    server.state = { state: "absent" };
    const redraw = renderAt(BOX_URL);
    expect(server.startSort).toHaveBeenCalledTimes(1);
    expect(server.startSort).toHaveBeenCalledWith({ username: "ace", path: "show-box-k7f3q2" });
    server.state = { state: "building", sortedLines: 100, totalLines: 2001 };
    redraw();
    redraw();
    expect(server.startSort).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing to be sorted once the counts are built", () => {
    renderAt(BOX_URL);
    expect(server.startSort).not.toHaveBeenCalled();
  });

  it("opens a card= plus of= link through boxCopy, with the card's catalog id and the key", () => {
    server.boxCopy = { key: "far", quantity: 1, slot: null, card: CARD };
    renderAt(`${BOX_URL}?card=far&of=card1`);
    expect(server.boxCopyArgs.at(-1)).toEqual({ username: "ace", path: "show-box-k7f3q2", cardId: "card1", key: "far" });
    expect(screen.getByRole("dialog", { name: /Dwight Gooden/ })).toBeTruthy();
  });

  it("waits while boxCopy is still loading, then drops the link when the server does not know the key", async () => {
    server.boxCopy = undefined;
    const redraw = renderAt(`${BOX_URL}?card=nope&of=card1`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("?card=nope&of=card1");
    server.boxCopy = null;
    await act(async () => redraw());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.search).toBe("");
  });

  it("stays a big box when its count falls back under the line while the page is open", () => {
    const redraw = renderAt(BOX_URL);
    const piles = () => screen.queryAllByRole("button", { expanded: false }).length;
    expect(piles()).toBeGreaterThan(0);
    server.header = { name: "Show box", count: { copies: 5, lines: 5 } };
    redraw();
    expect(piles()).toBeGreaterThan(0);
    expect(screen.queryByText("This box is empty for now.")).toBeNull();
  });

  it("never asks boxCopy for a link with no catalog id (a private card is only open while its pile is)", () => {
    renderAt(`${BOX_URL}?card=own1`);
    expect(server.boxCopyArgs).toEqual([]);
    expect(router.search).toBe("");
  });

  it("reads a box with no stored count whole, as the small box: a count that was never taken is not big", () => {
    server.header = { name: "Show box" };
    renderAt(BOX_URL);
    expect(server.startSort).not.toHaveBeenCalled();
    expect(screen.getByText("This box is empty for now.")).toBeTruthy();
    expect(screen.queryAllByRole("button", { expanded: false })).toEqual([]);
  });

  it("says so when a link with no catalog id names a line that is not loaded, and says nothing otherwise", () => {
    const NOT_IN_VIEW = "That card isn't in view. Open its pile to find it.";
    renderAt(BOX_URL);
    expect(screen.queryByText(NOT_IN_VIEW)).toBeNull();
    cleanup();
    renderAt(`${BOX_URL}?card=own1`);
    const line = screen.getByText(NOT_IN_VIEW);
    expect(line.getAttribute("role")).toBe("status");
    cleanup();
    // A link the server did not know (it carries a catalog id) is a stale link, not a pile to open: no such line.
    server.boxCopy = null;
    renderAt(`${BOX_URL}?card=nope&of=card1`);
    expect(screen.queryByText(NOT_IN_VIEW)).toBeNull();
  });

  it("takes the 'isn't in view' line away when another card is opened, and when the next pile is spread", () => {
    const NOT_IN_VIEW = "That card isn't in view. Open its pile to find it.";
    // The link was dropped but the line stays, until the visitor moves on.
    renderAt(`${BOX_URL}?card=own1`);
    expect(screen.getByText(NOT_IN_VIEW)).toBeTruthy();
    expect(router.search).toBe("");
    // Another card opened by a link (not through a press on a tile): its key is not the one that was missing.
    server.boxCopy = { key: "far", quantity: 1, slot: null, card: CARD };
    act(() => router.go("?card=far&of=card1"));
    expect(screen.getByRole("dialog", { name: /Dwight Gooden/ })).toBeTruthy();
    expect(screen.queryByText(NOT_IN_VIEW)).toBeNull();
    cleanup();

    renderAt(`${BOX_URL}?card=own1`);
    expect(screen.getByText(NOT_IN_VIEW)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Cards not in a row, 2001 cards$/ }));
    expect(screen.queryByText(NOT_IN_VIEW)).toBeNull();
  });
});
