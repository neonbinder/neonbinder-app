/**
 * NEO-939 — /catalog/reference-scans: one checklist's stock photos (NEO-976)
 * and the switch that stops NB matching with them.
 *
 * The paged read is a fake that behaves as the real one does from where the page
 * stands: pages arrive one at a time when the test delivers them, and a page can
 * hold fewer scans than were asked for (the server leaves out dead ones).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";

const server = vi.hoisted(() => ({
  summary: undefined as unknown,
  throws: false,
  pages: [] as unknown[][],
  delivered: 0,
  asked: 1,
  loadMoreCalls: [] as number[],
  listeners: new Set<() => void>(),
  stop: vi.fn(),
  resume: vi.fn(),
  queried: [] as string[],
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    matchReferences: {
      checklistReferenceSummary: "summary",
      listChecklistReferences: "list",
      stopChecklistReferences: "stop",
      resumeChecklistReferences: "resume",
    },
  },
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => {
    server.queried.push(ref);
    if (server.throws) throw new Error("server said no");
    return server.summary;
  },
  useMutation: (ref: string) => (ref === "stop" ? server.stop : server.resume),
  usePaginatedQuery: () => {
    const [, tick] = useState(0);
    useEffect(() => {
      const listener = () => tick((n) => n + 1);
      server.listeners.add(listener);
      return () => void server.listeners.delete(listener);
    }, []);
    const status =
      server.delivered === 0
        ? "LoadingFirstPage"
        : server.asked > server.delivered
          ? "LoadingMore"
          : server.delivered < server.pages.length
            ? "CanLoadMore"
            : "Exhausted";
    return {
      results: server.pages.slice(0, server.delivered).flat(),
      status,
      loadMore: (n: number) => {
        if (server.asked > server.delivered) return;
        server.loadMoreCalls.push(n);
        server.asked += 1;
        server.listeners.forEach((l) => l());
      },
    };
  },
}));

let admin = true;
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: admin, isLoaded: true }) }));

import AdminLayout from "@/src/layouts/AdminLayout";
import AdminReferenceScansPage, { PAGE_SIZE } from "./page";

const SUMMARY = {
  checklistId: "variant1",
  set: {
    _id: "set1",
    name: "Topps Chrome",
    season: "2024",
    sport: { _id: "sp1", name: "Baseball" },
    year: null,
    manufacturer: null,
  },
  variant: {
    _id: "variant1",
    level: "insert",
    name: "Gold Refractor",
    kind: "parallel",
    variantType: null,
    insert: null,
    parallel: null,
    cardCount: 100,
    baseCardCount: 100,
  },
  total: 2,
  truncated: false,
  reviewed: 1,
  unreviewed: 1,
  stoppedAt: null as number | null,
};

function scan(n: number, over: Record<string, unknown> = {}) {
  return {
    referenceId: `ref${n}`,
    card: { cardNumber: String(n), cardName: "", players: [{ _id: `p${n}`, name: `Player ${n}` }] },
    reviewed: true,
    hasBorder: false,
    referencedAt: 1,
    imageUrl: `https://photos.invalid/${n}.jpg`,
    thumbUrl: `https://photos.invalid/${n}-thumb.jpg`,
    ...over,
  };
}

beforeEach(() => {
  admin = true;
  Object.assign(server, { summary: SUMMARY, throws: false, pages: [[scan(1), scan(2)]], delivered: 1, asked: 1 });
  server.loadMoreCalls = [];
  server.queried = [];
  server.stop.mockReset().mockResolvedValue(null);
  server.resume.mockReset().mockResolvedValue(null);
});
afterEach(cleanup);

const ui = (url: string) => (
  <MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route element={<AdminLayout />}>
        <Route path="/catalog/reference-scans" element={<AdminReferenceScansPage />} />
      </Route>
      <Route path="/dashboard" element={<p>the dashboard</p>} />
    </Routes>
  </MemoryRouter>
);
const open = (url = "/catalog/reference-scans?checklist=variant1") => render(ui(url));
const deliver = () =>
  act(async () => {
    server.delivered += 1;
    server.listeners.forEach((l) => l());
  });
const scanLinks = () => within(screen.getByRole("list", { name: "Front stock photos" })).getAllByRole("link");
const stateLine = () => screen.getByRole("status").textContent;

describe("who may see it", () => {
  it("sends a non-admin to the dashboard, asking the server nothing", () => {
    admin = false;
    open();
    expect(screen.getByText("the dashboard")).toBeTruthy();
    expect(server.queried).toEqual([]);
  });
});

describe("with no checklist", () => {
  it("says so and leads to the Set Builder, asking the server nothing", async () => {
    const view = open("/catalog/reference-scans");
    expect(screen.getByRole("heading", { level: 2, name: "Stock Photos" })).toBeTruthy();
    expect(
      screen.getByText("No checklist picked. Open one in the Set Builder and press See stock photos."),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Find a checklist" }).getAttribute("href")).toBe("/catalog/set-builder");
    expect(server.queried).toEqual([]);
    await expectAccessibleInBothModes(view.container, { label: "reference scans, no checklist" });
  });
});

describe("loading, not found and error", () => {
  it("says it is loading until the summary answers", () => {
    server.summary = undefined;
    open();
    expect(screen.getByRole("status").textContent).toBe("Loading stock photos…");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says it is loading the grid until the first page answers, with the stop switch already there", () => {
    server.delivered = 0;
    open();
    expect(screen.getByText("Loading stock photos…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop matching with stock photos" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Front stock photos" })).toBeNull();
  });

  it.each([
    ["a gone or bad id", null],
    ["a row that is neither a set nor a version", { ...SUMMARY, set: null, variant: null }],
  ])("says the checklist isn't in the catalog for %s", (_, summary) => {
    server.summary = summary;
    open();
    expect(screen.getByText("That checklist isn't in the catalog.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Find a checklist" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says a failed read and reads again on Try again", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    server.throws = true;
    open();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load these stock photos.");
    server.throws = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("alert")?.textContent).toBe("");
    expect(scanLinks()).toHaveLength(2);
    quiet.mockRestore();
  });
});

describe("the scans", () => {
  it("names the checklist, counts what NB is using and says whether each front is reviewed", async () => {
    server.pages = [[scan(1), scan(2, { reviewed: false })]];
    server.summary = { ...SUMMARY, total: 2 };
    const view = open();
    expect(screen.getByRole("heading", { level: 3, name: "2024 Topps Chrome Gold Refractor" })).toBeTruthy();
    expect(screen.getByText("Baseball")).toBeTruthy();
    expect(stateLine()).toBe("NB is using 2 stock photos to match cards.");
    const items = within(screen.getByRole("list", { name: "Front stock photos" })).getAllByRole("listitem");
    expect(within(items[0]).getByText("Reviewed")).toBeTruthy();
    // The unreviewed one leads to its checklist on the shared photo review.
    const review = within(items[1]).getByRole("link", { name: "Not reviewed yet, open review: stock photo 2, #2 Player 2" });
    expect(review.textContent).toBe("Not reviewed yet");
    expect(review.getAttribute("href")).toBe(`/admin/card-requests?kind=photos&open=${SUMMARY.checklistId}`);
    expect(within(items[0]).queryByRole("link", { name: /^Not reviewed/ })).toBeNull();
    expect(screen.getByText("#1 Player 1")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Stock photo 1, #1 Player 1 (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe("https://photos.invalid/1.jpg");
    expect(link.querySelector("img")?.getAttribute("src")).toBe("https://photos.invalid/1-thumb.jpg");
    // A long grid: each thumbnail is fetched only as it nears the screen.
    expect(link.querySelector("img")?.getAttribute("loading")).toBe("lazy");
    await expectAccessibleInBothModes(view.container, { label: "reference scans, listed" });
  });

  it("keeps two scans of one card apart by name, and says a variation and a card with no player", () => {
    server.pages = [
      [
        scan(13, { card: { cardNumber: "13", cardName: "", cardVariation: "Sliding", players: [{ name: "Elly" }] } }),
        scan(13, {
          referenceId: "other",
          card: { cardNumber: "13", cardName: "", cardVariation: "Sliding", players: [{ name: "Elly" }] },
        }),
        scan(7, { card: { cardNumber: "7", cardName: "Dolphins Leaders", players: [] } }),
      ],
    ];
    open();
    expect(scanLinks().map((l) => l.textContent + (l.querySelector("img")?.getAttribute("alt") ?? ""))).toEqual([
      " (opens in a new tab)Stock photo 1, #13 Elly, Sliding variation",
      " (opens in a new tab)Stock photo 2, #13 Elly, Sliding variation",
      " (opens in a new tab)Stock photo 3, #7 Dolphins Leaders",
    ]);
  });

  it("says one scan in the singular", () => {
    server.pages = [[scan(1)]];
    server.summary = { ...SUMMARY, total: 1 };
    open();
    expect(stateLine()).toBe("NB is using 1 stock photo to match cards.");
  });

  it("counts the list itself once every page is in, not the rows the server has since let go of", () => {
    server.summary = { ...SUMMARY, total: 5 };
    open();
    expect(stateLine()).toBe("NB is using 2 stock photos to match cards.");
  });

  it("says when there are none, with the stop switch still there", async () => {
    server.pages = [[]];
    server.summary = { ...SUMMARY, total: 0 };
    const view = open();
    expect(stateLine()).toBe("NB isn't matching with any stock photos from this checklist yet.");
    expect(screen.queryByRole("list", { name: "Front stock photos" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stop matching with stock photos" })).toBeTruthy();
    await expectAccessibleInBothModes(view.container, { label: "reference scans, empty" });
  });
});

describe("pages that come back short", () => {
  it("keeps asking until a page's worth has arrived, however many come back empty", async () => {
    const some = Array.from({ length: PAGE_SIZE }, (_, i) => scan(i + 1));
    server.pages = [[], [some[0]], [], some.slice(1), [scan(99)]];
    server.summary = { ...SUMMARY, total: 500, truncated: true };
    open();
    expect(screen.getByRole("button", { name: "Loading more…" }).getAttribute("aria-busy")).toBe("true");
    await deliver();
    await deliver();
    await deliver();
    expect(server.loadMoreCalls).toEqual([PAGE_SIZE, PAGE_SIZE, PAGE_SIZE]);
    expect(scanLinks()).toHaveLength(PAGE_SIZE);
    expect(screen.getByRole("button", { name: "Show more stock photos" })).toBeTruthy();
    expect(stateLine()).toBe("NB is using more than 500 stock photos to match cards.");
  });

  it("stops asking when there is no more", async () => {
    server.pages = [[scan(1)], []];
    open();
    await deliver();
    expect(server.loadMoreCalls).toEqual([PAGE_SIZE]);
    expect(scanLinks()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /more/ })).toBeNull();
  });

  it("reads the next page on Show more scans, and leaves the keyboard on the scans when the last one is in", async () => {
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => scan(i + 1));
    server.pages = [full, [scan(100)]];
    server.summary = { ...SUMMARY, total: PAGE_SIZE + 1 };
    open();
    expect(server.loadMoreCalls).toEqual([]);
    const more = screen.getByRole("button", { name: "Show more stock photos" });
    more.focus();
    fireEvent.click(more);
    expect(server.loadMoreCalls).toEqual([PAGE_SIZE]);
    expect(screen.getByRole("button", { name: "Loading more…" })).toBe(document.activeElement);
    await deliver();
    expect(scanLinks()).toHaveLength(PAGE_SIZE + 1);
    expect(screen.queryByRole("button", { name: "Show more stock photos" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Front stock photos" }));
    expect(document.activeElement?.contains(screen.getByRole("list", { name: "Front stock photos" }))).toBe(true);
  });

  it("says how many arrived once they are in, and nothing before a press", async () => {
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => scan(i + 1));
    const next = Array.from({ length: PAGE_SIZE }, (_, i) => scan(PAGE_SIZE + i + 1));
    server.pages = [full, next, [scan(100)], []];
    server.summary = { ...SUMMARY, total: PAGE_SIZE * 2 + 1 };
    const view = open();
    // Only the state line until there is something to announce.
    expect(screen.getAllByRole("status")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show more stock photos" }));
    const said = () => within(screen.getByRole("group", { name: "Front stock photos" })).getByRole("status").textContent;
    expect(said()).toBe("");
    await deliver();
    expect(said()).toBe(`${PAGE_SIZE} more stock photos added.`);
    await expectAccessibleInBothModes(view.container, { label: "reference scans, more added" });
    fireEvent.click(screen.getByRole("button", { name: "Show more stock photos" }));
    await deliver();
    await deliver();
    expect(said()).toBe("1 more stock photo added.");
  });

  it("says there are no more when a press brings none", async () => {
    server.pages = [Array.from({ length: PAGE_SIZE }, (_, i) => scan(i + 1)), []];
    server.summary = { ...SUMMARY, total: PAGE_SIZE };
    open();
    fireEvent.click(screen.getByRole("button", { name: "Show more stock photos" }));
    await deliver();
    expect(within(screen.getByRole("group", { name: "Front stock photos" })).getByRole("status").textContent).toBe(
      "No more stock photos.",
    );
  });

  it("keeps the list out of session recordings", () => {
    open();
    expect(screen.getByRole("list", { name: "Front stock photos" }).classList.contains("ph-no-capture")).toBe(true);
  });
});

describe("stopping and starting again", () => {
  it("stops the checklist, waiting on the button, and ignores a second press", async () => {
    let finish!: () => void;
    server.stop.mockReturnValue(new Promise<null>((resolve) => (finish = () => resolve(null))));
    open();
    const button = screen.getByRole("button", { name: "Stop matching with stock photos" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(server.stop).toHaveBeenCalledTimes(1);
    expect(server.stop).toHaveBeenCalledWith({ checklistId: "variant1" });
    expect(button.textContent).toBe("Stopping…");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await act(async () => finish());
    expect(server.resume).not.toHaveBeenCalled();
  });

  it("says when a stopped checklist was stopped, and starts it again from the same button", async () => {
    server.summary = { ...SUMMARY, stoppedAt: new Date(2026, 11, 23, 12).getTime() };
    const view = open();
    const date = new Date(2026, 11, 23, 12).toLocaleDateString([], { dateStyle: "medium" });
    expect(stateLine()).toBe(`Stopped ${date}. NB isn't matching with any stock photos from this checklist.`);
    expect(scanLinks()).toHaveLength(2);
    await expectAccessibleInBothModes(view.container, { label: "reference scans, stopped" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start matching with stock photos again" }));
    });
    expect(server.resume).toHaveBeenCalledWith({ checklistId: "variant1" });
    expect(server.stop).not.toHaveBeenCalled();
  });

  it.each([
    [null, "Stop matching with stock photos", "stop" as const, "Couldn't stop matching with these photos."],
    [1, "Start matching with stock photos again", "resume" as const, "Couldn't start matching with these photos again."],
  ])("says why it failed (stoppedAt %s) and can be pressed again", async (stoppedAt, name, which, failed) => {
    server.summary = { ...SUMMARY, stoppedAt };
    server[which].mockRejectedValueOnce({ data: "That checklist isn't in the catalog any more." });
    open();
    const button = screen.getByRole("button", { name });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByRole("alert").textContent).toBe(`${failed} That checklist isn't in the catalog any more.`);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
    expect(server[which]).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert").textContent).toBe("");
  });
});
