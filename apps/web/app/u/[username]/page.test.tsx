/**
 * NEO-360 / NEO-829 — the profile's sections: Collection (public binders), For Sale (public boxes), Up for Trade and
 * the Want List, each only when it has something. A tile is a button that opens its view inline, one at a time, through
 * the `open` search param.
 */

import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";

// The open view is its own chunk with its own tests: here it is a stand-in that says what it was asked to draw.
vi.mock("@/app/u/[username]/collection/PublicCollectionPage", () => ({
  ProfileOpenView: ({ username, open }: { username: string; open: { kind: string; slug?: string } }) => (
    <p data-testid="open-view">{`${username}:${open.kind}${open.slug ? `:${open.slug}` : ""}`}</p>
  ),
}));

import { ProfileSections } from "./page";

const EMPTY = { binders: [], boxes: [], wantList: false, trade: false, forSale: false };
const BINDER = { name: "Ohtani rainbow", slug: "ohtani-rainbow", count: { copies: 3, lines: 2 } };
const BOX = { name: "Show box", slug: "show-box", count: { copies: 259, lines: 200 } };

/** Where the router is, and a way to press the browser's Back. */
const router: { search: string; state: unknown; key: string; back: () => void; navigate: ReturnType<typeof useNavigate> } = {
  search: "",
  state: null,
  key: "",
  back: () => undefined,
  navigate: (() => undefined) as unknown as ReturnType<typeof useNavigate>,
};
function RouterProbe() {
  const { search, state, key } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    router.search = search;
    router.state = state;
    router.key = key;
    router.navigate = navigate;
    router.back = () => void navigate(-1);
  });
  return null;
}

function renderSections(
  shelves: Parameters<typeof ProfileSections>[0]["shelves"],
  entries: Parameters<typeof MemoryRouter>[0]["initialEntries"] = ["/u/ace"],
) {
  return render(
    <MemoryRouter initialEntries={entries}>
      <RouterProbe />
      <ProfileSections username="ace" shelves={shelves} />
    </MemoryRouter>,
  );
}

/**
 * A section by its heading. Not `getByRole("region", { name })`: the heading ids are built from the title, so
 * "For Sale" gives an id with a space and `aria-labelledby` reads it as two ids (reported, NEO-829).
 */
const sectionOf = (title: string) => {
  const section = screen.getByRole("heading", { level: 2, name: title }).closest("section");
  if (!section) throw new Error(`no section for ${title}`);
  return section as HTMLElement;
};

const tile = (name: string | RegExp) => screen.getByRole("button", { name });

describe("ProfileSections", () => {
  it("lists Collection, For Sale, Up for Trade and Want List in that order, each with its tiles", () => {
    renderSections({ binders: [BINDER], boxes: [BOX], wantList: true, trade: true, forSale: true });
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Collection", "For Sale", "Up for Trade", "Want List"]);
    const collection = within(sectionOf("Collection"));
    expect(collection.getByRole("button").textContent).toBe("Ohtani rainbow3 cards");
    const forSale = within(sectionOf("For Sale"));
    expect(forSale.getByRole("button").textContent).toBe("Show box259 Cards for Sale");
    expect(within(sectionOf("Up for Trade")).getByRole("button", { name: "Up for Trade" })).toBeTruthy();
    expect(within(sectionOf("Want List")).getByRole("button", { name: "Want List" })).toBeTruthy();
  });

  it("draws only the sections that have something", () => {
    renderSections({ ...EMPTY, wantList: true, binders: [BINDER] });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Collection", "Want List"]);
    expect(screen.queryByRole("heading", { name: "For Sale" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Up for Trade" })).toBeNull();
  });

  it("renders nothing when nothing is public", () => {
    const { container } = renderSections(EMPTY);
    expect(container.textContent).toBe("");
  });

  it("For Sale is the public boxes only: forSale alone makes no section and no tile", () => {
    renderSections({ ...EMPTY, binders: [BINDER], forSale: true });
    expect(screen.queryByRole("heading", { name: "For Sale" })).toBeNull();
    expect(screen.queryByRole("button", { name: /for sale/i })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("with a public box and forSale true, For Sale holds the box and no extra For sale tile", () => {
    renderSections({ ...EMPTY, boxes: [BOX], forSale: true });
    const forSale = within(sectionOf("For Sale"));
    expect(forSale.getAllByRole("button")).toHaveLength(1);
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("a box tile without a tally shows just its name", () => {
    renderSections({ ...EMPTY, boxes: [{ name: "Dime box", slug: "dime-box", count: null }] });
    expect(tile("Dime box").textContent).toBe("Dime box");
  });

  it("a single card reads as one card", () => {
    renderSections({ ...EMPTY, binders: [{ name: "One", slug: "one-binder", count: { copies: 1, lines: 1 } }] });
    expect(screen.getByText("1 card")).toBeTruthy();
  });

  it("a binder and a box with one name stay two tiles, in their own sections", () => {
    renderSections({
      ...EMPTY,
      binders: [{ name: "Dupes", slug: "dupes", count: { copies: 2, lines: 2 } }],
      boxes: [{ name: "Dupes", slug: "dupes-box", count: { copies: 2, lines: 2 } }],
    });
    expect(within(sectionOf("Collection")).getByRole("button", { name: /Dupes/ })).toBeTruthy();
    expect(within(sectionOf("For Sale")).getByRole("button", { name: /Dupes/ })).toBeTruthy();
  });

  it("tiles are closed buttons with nothing controlled until one opens", () => {
    renderSections({ ...EMPTY, binders: [BINDER], trade: true });
    for (const button of screen.getAllByRole("button")) {
      expect(button.getAttribute("type")).toBe("button");
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.hasAttribute("aria-controls")).toBe(false);
    }
    expect(screen.queryByTestId("open-view")).toBeNull();
  });

  describe("opening", () => {
    const ALL = { binders: [BINDER], boxes: [BOX], wantList: true, trade: true, forSale: true };

    it("pressing a binder tile opens it inline below its own section, wired to the tile", async () => {
      renderSections(ALL);
      fireEvent.click(tile(/Ohtani rainbow/));
      expect((await screen.findByTestId("open-view")).textContent).toBe("ace:binder:ohtani-rainbow");
      expect(router.search).toBe("?open=binder.ohtani-rainbow");
      const button = tile(/Ohtani rainbow/);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      const controls = button.getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      expect(document.getElementById(controls!)?.contains(screen.getByTestId("open-view"))).toBe(true);
      // Inside its own section, not another.
      expect(within(sectionOf("Collection")).getByTestId("open-view")).toBeTruthy();
    });

    it.each([
      ["Show box", "box.show-box", "ace:box:show-box"],
      ["Up for Trade", "up-for-trade", "ace:up-for-trade"],
      ["Want List", "want-list", "ace:want-list"],
    ])("pressing %s opens it under `open=%s`", async (name, value, drawn) => {
      renderSections(ALL);
      fireEvent.click(tile(new RegExp(`^${name}`)));
      expect((await screen.findByTestId("open-view")).textContent).toBe(drawn);
      expect(router.search).toBe(`?open=${value}`);
    });

    it("opens from a shared link and marks only the matching tile expanded", async () => {
      renderSections(ALL, ["/u/ace?open=box.show-box"]);
      expect((await screen.findByTestId("open-view")).textContent).toBe("ace:box:show-box");
      expect(tile(/Show box/).getAttribute("aria-expanded")).toBe("true");
      expect(tile(/Ohtani rainbow/).getAttribute("aria-expanded")).toBe("false");
    });

    it("pressing from closed pushes a marked history entry, so Back closes it", async () => {
      renderSections(ALL);
      const before = router.key;
      fireEvent.click(tile(/Ohtani rainbow/));
      await screen.findByTestId("open-view");
      expect(router.key).not.toBe(before);
      expect(router.state).toEqual({ profileOpen: true });
      act(() => router.back());
      await waitFor(() => expect(screen.queryByTestId("open-view")).toBeNull());
      expect(router.search).toBe("");
    });

    it("pressing another tile switches in place: one view, the same entry, still marked", async () => {
      renderSections(ALL);
      fireEvent.click(tile(/Ohtani rainbow/));
      await screen.findByTestId("open-view");
      fireEvent.click(tile(/Want List/));
      await waitFor(() => expect(screen.getByTestId("open-view").textContent).toBe("ace:want-list"));
      expect(screen.getAllByTestId("open-view")).toHaveLength(1);
      expect(router.state).toEqual({ profileOpen: true });
      expect(tile(/Ohtani rainbow/).getAttribute("aria-expanded")).toBe("false");
      expect(tile(/Want List/).getAttribute("aria-expanded")).toBe("true");
      // The same entry: one Back closes it, rather than returning to the first tile.
      act(() => router.back());
      await waitFor(() => expect(screen.queryByTestId("open-view")).toBeNull());
      expect(router.search).toBe("");
    });

    it("pressing the open tile after opening it here steps Back off the entry that opened it", async () => {
      renderSections(ALL);
      fireEvent.click(tile(/Ohtani rainbow/));
      await screen.findByTestId("open-view");
      fireEvent.click(tile(/Ohtani rainbow/));
      await waitFor(() => expect(screen.queryByTestId("open-view")).toBeNull());
      expect(router.search).toBe("");
    });

    it("pressing the open tile of a shared link has nothing to step back to, so it drops `open` by replacing", async () => {
      renderSections(ALL, ["/u/ace", "/u/ace?open=binder.ohtani-rainbow"]);
      await screen.findByTestId("open-view");
      fireEvent.click(tile(/Ohtani rainbow/));
      await waitFor(() => expect(screen.queryByTestId("open-view")).toBeNull());
      expect(router.search).toBe("");
      // A replace, not a push: Back still lands on the entry before it.
      act(() => router.back());
      expect(router.search).toBe("");
    });

    it("switching or closing drops the open view's own page, card and of params, and keeps others", async () => {
      renderSections(ALL, ["/u/ace?open=binder.ohtani-rainbow&page=3&card=k1&of=c1&utm=x"]);
      await screen.findByTestId("open-view");
      fireEvent.click(tile(/Want List/));
      await waitFor(() => expect(screen.getByTestId("open-view").textContent).toBe("ace:want-list"));
      expect(new URLSearchParams(router.search).get("page")).toBeNull();
      expect(new URLSearchParams(router.search).get("card")).toBeNull();
      expect(new URLSearchParams(router.search).get("of")).toBeNull();
      expect(router.search).toBe("?open=want-list&utm=x");
    });
  });

  describe("an `open` the shelves do not list", () => {
    it.each([
      ["a private or missing binder", "?open=binder.not-listed"],
      ["a mistyped kind", "?open=shelf.show-box"],
      ["a bare kind with no slug", "?open=binder"],
      ["a shelf that is not public", "?open=want-list"],
    ])("%s is removed from the URL and nothing opens", async (_label, search) => {
      renderSections({ ...EMPTY, binders: [BINDER] }, [`/u/ace${search}`]);
      await waitFor(() => expect(router.search).toBe(""));
      expect(screen.queryByTestId("open-view")).toBeNull();
      expect(screen.getByRole("button", { name: /Ohtani rainbow/ }).getAttribute("aria-expanded")).toBe("false");
    });

    it("is removed with a replace, so Back does not return to the bad link", async () => {
      renderSections({ ...EMPTY, binders: [BINDER] }, ["/u/ace", "/u/ace?open=binder.gone"]);
      await waitFor(() => expect(router.search).toBe(""));
      act(() => router.back());
      expect(router.search).toBe("");
      expect(router.key).toBe("default");
    });

    it("takes a stray page, card and of with it, but keeps unrelated params", async () => {
      renderSections({ ...EMPTY, binders: [BINDER] }, ["/u/ace?open=binder.gone&page=2&card=k&of=c&ref=mail"]);
      await waitFor(() => expect(router.search).toBe("?ref=mail"));
    });

    it("clears a stray page, card and of even when `open` is absent", async () => {
      renderSections({ ...EMPTY, binders: [BINDER] }, ["/u/ace?page=2&card=k&of=c"]);
      await waitFor(() => expect(router.search).toBe(""));
    });

    it("leaves a URL with no `open` and no view params alone", () => {
      renderSections({ ...EMPTY, binders: [BINDER] }, ["/u/ace?ref=mail"]);
      expect(router.search).toBe("?ref=mail");
    });
  });
});
