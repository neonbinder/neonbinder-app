/**
 * NEO-536, NEO-916 — /admin/card-requests (Collector Requests) keeps its view
 * in the URL so Back works: each "Show" chip (the bare page, `?kind=catalog`,
 * `?kind=sync`, a roving radio group) pushes an entry, opening one item
 * (`?open=<id>`) pushes one, Back steps back one view at a time, a pasted link
 * reopens the same item, and whenever an item closes the keyboard lands on the
 * list. Every list draws `requests.queue` (one row per request, any kind) with
 * the same row look; the review is chosen by the request's kind.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => {
      const name = getFunctionName(ref);
      if (args === "skip") return undefined;
      queries.push({ name, args });
      const answer = answers.get(name);
      return typeof answer === "function" ? (answer as (a: unknown) => unknown)(args) : answer;
    },
    useMutation: (ref: never) => async () => answers.get(getFunctionName(ref)),
  };
});
// The picker reads players and the theme; neither matters here.
vi.mock("@/components/SetSelector/PlayerPicker", () => ({ default: () => null }));

import AdminCollectorRequestsPage from "./page";

function Probe() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Page URL">{pathname + search}</output>
      <button type="button" onClick={() => void navigate(-1)}>
        Browser Back
      </button>
      <button type="button" onClick={() => void navigate(1)}>
        Browser Forward
      </button>
    </>
  );
}

const tree = (entries: string[]) => (
  <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
    <Routes>
      <Route path="/before" element={<Probe />} />
      <Route
        path="/admin/card-requests"
        element={
          <>
            <AdminCollectorRequestsPage />
            <Probe />
          </>
        }
      />
    </Routes>
  </MemoryRouter>
);
const show = (entries: string[]) => render(tree(entries));

const url = () => screen.getByRole("status", { name: "Page URL" }).textContent;
const back = () => fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
const chips = () => screen.getByRole("radiogroup", { name: "Show" });
const filter = (name: string) => fireEvent.click(within(chips()).getByRole("radio", { name }));
const reports = () => screen.getByRole("region", { name: "Reports" });
const requests = () => screen.getByRole("region", { name: "Requests" });
const review = () => screen.getByRole("region", { name: "Review" });
const asked = (name: string) => queries.some((q) => q.name === name);

const DAY = 24 * 60 * 60 * 1000;
const CARD = {
  _id: "cr1",
  kind: "card",
  state: "open",
  label: "1996 Contenders #41 Reggie White",
  subject: {},
  openedAt: Date.now() - 5 * DAY,
  activityAt: 1,
  messageCount: 1,
  crewUnread: false,
  hasPhotos: false,
};
const REPORT = {
  _id: "sr1",
  kind: "sync",
  state: "open",
  label: "2024 Topps Chrome Base",
  subject: { variantId: "v1", platform: "bsc" },
  heldBack: 3,
  openedAt: Date.now() - 3 * DAY,
  activityAt: 1,
  messageCount: 1,
  crewUnread: false,
  alsoReportedBy: 2,
};
const SET = { ...CARD, _id: "st1", kind: "set", label: "2025 Bowman Draft" };
const PHOTO = { ...CARD, _id: "ph1", kind: "photo", label: "1996 Contenders #12 Terrell Owens", hasPhotos: true };
const THREAD = {
  request: { _id: "sr1", kind: "sync", state: "open", label: "2024 Topps Chrome Base", subject: { variantId: "v1", platform: "bsc" } },
  messages: [],
  truncated: false,
  alsoReportedBy: 0,
};
const REVIEW = {
  _id: "sr1",
  state: "open",
  label: "2024 Topps Chrome Base",
  platform: "bsc",
  variantId: "v1",
  heldBack: 1,
  reportedAt: 1,
  lastUpdated: 1,
  ownerId: "user_9",
  cards: [{ cardId: "k1", reason: "noLink", cardNumber: "1", cardLabel: "Shohei Ohtani" }],
  cardsGone: 0,
  alsoReportedBy: 0,
};

/** The engine's open queue: every kind on the bare read, the catalog or listing kinds on a chip's. */
const queueOf = (all: unknown[]) => (args: unknown) => {
  const kind = (args as { kind?: string }).kind;
  const keep = (r: unknown) => (kind === "catalog" ? (r as { kind: string }).kind !== "sync" : kind === "listings" ? (r as { kind: string }).kind === "sync" : true);
  return { rows: all.filter(keep), more: false };
};

beforeEach(() => {
  queries.length = 0;
  answers.clear();
  answers.set("requests:queue", queueOf([CARD, REPORT]));
  answers.set("requests:crewThread", THREAD);
  answers.set("syncReports:review", REVIEW);
  answers.set("selectorOptions:getAncestorChain", []);
  answers.set("collectionRequests:review", null);
});
afterEach(cleanup);

describe("the photos-to-review count on the Shared photos chip (NEO-976)", () => {
  const radio = (name: string) => within(chips()).getByRole("radio", { name });
  const pills = () => chips().querySelectorAll(".tab-count");

  it("shows nothing while the count loads and at zero", () => {
    show(["/admin/card-requests"]);
    expect(pills()).toHaveLength(0);
    expect(radio("Shared photos").hasAttribute("aria-describedby")).toBe(false);
    cleanup();
    answers.set("catalogPhotos:reviewCount", { count: 0, more: false });
    show(["/admin/card-requests"]);
    expect(pills()).toHaveLength(0);
  });

  it.each([
    [{ count: 12, more: false }, "12", "12 to review"],
    [{ count: 99, more: true }, "99+", "99+ to review"],
  ])("shows %j as a pink %s on that chip only, with the name unchanged", (answer, text, said) => {
    answers.set("catalogPhotos:reviewCount", answer);
    show(["/admin/card-requests"]);
    const chip = radio("Shared photos");
    expect(pills()).toHaveLength(1);
    const pill = chip.querySelector(".tab-count")!;
    expect(pill.classList.contains("tab-count-pink")).toBe(true);
    expect(pill.getAttribute("aria-hidden")).toBe("true");
    expect(pill.firstChild?.textContent).toBe(text);
    expect(document.getElementById(chip.getAttribute("aria-describedby")!)?.textContent).toBe(said);
    for (const other of ["Waiting", "Card requests", "Sync reports"]) {
      expect(radio(other).hasAttribute("aria-describedby")).toBe(false);
    }
  });
});

describe("Collector Requests in the URL", () => {
  it("is titled Collector Requests", () => {
    show(["/admin/card-requests"]);
    expect(screen.getByRole("heading", { level: 2, name: "Collector Requests" })).toBeTruthy();
    expect(document.title).toBe("Collector Requests · Admin");
  });

  it("each chip is a view of its own: it pushes, and Back steps back through them one at a time", () => {
    show(["/before", "/admin/card-requests"]);
    filter("Card requests");
    expect(url()).toBe("/admin/card-requests?kind=catalog");
    expect(queries.at(-1)).toEqual({ name: "requests:queue", args: { view: "open", kind: "catalog" } });
    filter("Sync reports");
    expect(url()).toBe("/admin/card-requests?kind=sync");
    // The chip already on adds no entry.
    filter("Sync reports");
    back();
    expect(url()).toBe("/admin/card-requests?kind=catalog");
    expect(within(chips()).getByRole("radio", { name: "Card requests", checked: true })).toBeTruthy();
    back();
    expect(url()).toBe("/admin/card-requests");
    back();
    expect(url()).toBe("/before");
  });

  it("the chips are one radio group: one Tab stop, and the arrow keys move and pick", () => {
    show(["/admin/card-requests"]);
    const radios = within(chips()).getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["Waiting", "Card requests", "Sync reports", "Shared photos"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    radios[0].focus();
    fireEvent.keyDown(radios[0], { key: "ArrowRight" });
    fireEvent.keyDown(within(chips()).getByRole("radio", { name: "Card requests" }), { key: "ArrowRight" });
    expect(url()).toBe("/admin/card-requests?kind=sync");
    expect(document.activeElement).toBe(within(chips()).getByRole("radio", { name: "Sync reports", checked: true }));
  });

  it("a chip that closes an open item keeps the keyboard on the chips", async () => {
    show(["/admin/card-requests?kind=sync&open=sr1"]);
    const waiting = within(chips()).getByRole("radio", { name: "Waiting" });
    waiting.focus();
    fireEvent.click(waiting);
    expect(url()).toBe("/admin/card-requests");
    await waitFor(() => expect(screen.getByText("Pick a request to review it.")).toBeTruthy());
    expect(document.activeElement).toBe(within(chips()).getByRole("radio", { name: "Waiting", checked: true }));
  });

  it("opening a report pushes an entry, and Back returns to the list", async () => {
    show(["/admin/card-requests?kind=sync"]);
    fireEvent.click(within(reports()).getByRole("button", { name: /^BuySportsCards: 2024 Topps Chrome Base/ }));
    expect(url()).toBe("/admin/card-requests?kind=sync&open=sr1");
    expect(within(review()).getByRole("heading", { level: 2 }).textContent).toBe("2024 Topps Chrome Base");
    back();
    expect(url()).toBe("/admin/card-requests?kind=sync");
    expect(screen.getByText("Pick a report to review it.")).toBeTruthy();
    // Browser Back closed it, not the page's own button: the keyboard still lands on the list.
    await waitFor(() => expect(document.activeElement).toBe(reports()));
  });

  it("browser Forward to an item and Back again lands on the list each time it closes", async () => {
    show(["/admin/card-requests?kind=sync"]);
    fireEvent.click(within(reports()).getByRole("button", { name: /^BuySportsCards:/ }));
    back();
    await waitFor(() => expect(document.activeElement).toBe(reports()));
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(screen.getByRole("button", { name: "Browser Forward" }));
    expect(url()).toBe("/admin/card-requests?kind=sync&open=sr1");
    back();
    await waitFor(() => expect(document.activeElement).toBe(reports()));
  });

  it("opening a card request pushes too, with the view kept", () => {
    show(["/admin/card-requests?kind=catalog"]);
    fireEvent.click(within(requests()).getByRole("button", { name: /^Card: 1996 Contenders/ }));
    expect(url()).toBe("/admin/card-requests?kind=catalog&open=cr1");
    expect(queries).toContainEqual({ name: "collectionRequests:review", args: { requestId: "cr1" } });
    back();
    expect(url()).toBe("/admin/card-requests?kind=catalog");
  });

  it("a pasted link reopens the same report", () => {
    show(["/admin/card-requests?kind=sync&open=sr1"]);
    expect(within(chips()).getByRole("radio", { name: "Sync reports", checked: true })).toBeTruthy();
    expect(queries).toContainEqual({ name: "syncReports:review", args: { id: "sr1" } });
    expect(screen.getByRole("heading", { level: 2, name: "2024 Topps Chrome Base" })).toBeTruthy();
  });

  it("an old ?status= URL, or an unknown kind, reads as Waiting", () => {
    show(["/admin/card-requests?status=declined"]);
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
    expect(queries).toContainEqual({ name: "requests:queue", args: { view: "open" } });
    cleanup();
    show(["/admin/card-requests?kind=nope"]);
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
  });

  it("a bare URL stays on Waiting, even when only sync reports hold an unread message", () => {
    answers.set("requests:queue", queueOf([CARD, { ...REPORT, crewUnread: true }]));
    show(["/before", "/admin/card-requests"]);
    expect(url()).toBe("/admin/card-requests");
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
    // No replace: Back goes straight to where the admin came from.
    back();
    expect(url()).toBe("/before");
  });

  it("Back to the list after a close steps back to the list it was opened from, and the keyboard lands there", async () => {
    answers.set("requests:crewClose", { closed: 1 });
    show(["/before", "/admin/card-requests?kind=sync"]);
    fireEvent.click(within(reports()).getByRole("button", { name: /^BuySportsCards:/ }));
    expect(url()).toBe("/admin/card-requests?kind=sync&open=sr1");
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    await waitFor(() => expect(url()).toBe("/admin/card-requests?kind=sync"));
    await waitFor(() => expect(document.activeElement).toBe(reports()));
    // One step, not two: the entry before the list is still the one before it.
    back();
    expect(url()).toBe("/before");
  });

  it("Back to the list after switching chips first still steps back just once, to the chip's list", async () => {
    answers.set("requests:crewClose", { closed: 1 });
    show(["/before", "/admin/card-requests"]);
    filter("Sync reports");
    fireEvent.click(within(reports()).getByRole("button", { name: /^BuySportsCards:/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    await waitFor(() => expect(url()).toBe("/admin/card-requests?kind=sync"));
    back();
    expect(url()).toBe("/admin/card-requests");
    back();
    expect(url()).toBe("/before");
  });

  it("Back to the list from a pasted link drops the item in place", async () => {
    answers.set("requests:crewClose", { closed: 1 });
    show(["/before", "/admin/card-requests?kind=sync&open=sr1"]);
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    await waitFor(() => expect(url()).toBe("/admin/card-requests?kind=sync"));
    back();
    expect(url()).toBe("/before");
  });
});

describe("the review is chosen by the request's kind", () => {
  it("a listed row names its kind: a sync row opens the report review, a card row the request review", () => {
    show(["/admin/card-requests"]);
    fireEvent.click(within(requests()).getByRole("button", { name: /^BuySportsCards: 2024 Topps Chrome Base/ }));
    expect(url()).toBe("/admin/card-requests?open=sr1");
    expect(queries).toContainEqual({ name: "syncReports:review", args: { id: "sr1" } });
    expect(asked("collectionRequests:review")).toBe(false);
    back();
    fireEvent.click(within(requests()).getByRole("button", { name: /^Card: 1996 Contenders/ }));
    expect(queries).toContainEqual({ name: "collectionRequests:review", args: { requestId: "cr1" } });
    expect(asked("catalogPhotos:review")).toBe(false);
  });

  it("a photo row opens the photo review, a set row the request review", () => {
    answers.set("requests:queue", queueOf([PHOTO, SET]));
    answers.set("catalogPhotos:review", null);
    show(["/admin/card-requests"]);
    fireEvent.click(within(requests()).getByRole("button", { name: /^Photo: / }));
    expect(queries).toContainEqual({ name: "catalogPhotos:review", args: { requestId: "ph1" } });
    expect(asked("collectionRequests:review")).toBe(false);
    back();
    fireEvent.click(within(requests()).getByRole("button", { name: /^Set: / }));
    expect(queries).toContainEqual({ name: "collectionRequests:review", args: { requestId: "st1" } });
  });

  it.each([
    ["sr1", "sync", "syncReports:review", { id: "sr1" }],
    ["cr1", "card", "collectionRequests:review", { requestId: "cr1" }],
    ["st1", "set", "collectionRequests:review", { requestId: "st1" }],
    ["ph1", "photo", "catalogPhotos:review", { requestId: "ph1" }],
  ])("a link to %s, which the list doesn't show, asks the server and opens the %s review", (id, kind, review, args) => {
    answers.set("requests:queue", queueOf([]));
    answers.set("catalogPhotos:review", null);
    answers.set("requests:crewThread", { ...THREAD, request: { ...THREAD.request, _id: id, kind } });
    show([`/admin/card-requests?open=${id}`]);
    expect(queries).toContainEqual({ name: "requests:crewThread", args: { id } });
    expect(queries).toContainEqual({ name: review, args });
  });

  it("while the server hasn't answered, the review says Loading and opens none", () => {
    answers.set("requests:queue", queueOf([]));
    answers.set("requests:crewThread", undefined);
    show(["/admin/card-requests?open=cr1"]);
    expect(within(review()).getByText("Loading…")).toBeTruthy();
    expect(asked("collectionRequests:review")).toBe(false);
    expect(asked("syncReports:review")).toBe(false);
  });

  it("a malformed or gone id reads as not there, never an error", () => {
    answers.set("requests:queue", queueOf([]));
    answers.set("requests:crewThread", null);
    show(["/admin/card-requests?open=%00not-an-id"]);
    expect(queries).toContainEqual({ name: "requests:crewThread", args: { id: "\u0000not-an-id" } });
    expect(queries).toContainEqual({ name: "collectionRequests:review", args: { requestId: "\u0000not-an-id" } });
    expect(screen.getByText("That request isn't there anymore.")).toBeTruthy();
  });

  it("a sync link's gone message still reads as the report's own", () => {
    answers.set("syncReports:review", null);
    show(["/admin/card-requests?kind=sync&open=sr1"]);
    expect(screen.getByText("That report isn't there anymore. The collector may have withdrawn it.")).toBeTruthy();
  });

  it("the kind, once known, holds after the request is decided and leaves the list", () => {
    const { rerender } = show(["/admin/card-requests?open=sr1"]);
    expect(queries).toContainEqual({ name: "syncReports:review", args: { id: "sr1" } });
    // The report was closed: the list no longer has it and the server's answer is gone, yet the review stays put.
    answers.set("requests:queue", queueOf([CARD]));
    answers.set("requests:crewThread", null);
    queries.length = 0;
    rerender(tree(["/admin/card-requests?open=sr1"]));
    expect(queries).toContainEqual({ name: "syncReports:review", args: { id: "sr1" } });
    expect(asked("collectionRequests:review")).toBe(false);
  });
});

describe("the lists", () => {
  it("Waiting is every open request: every kind in the server's order, from one read", () => {
    answers.set("requests:queue", queueOf([REPORT, CARD, SET, PHOTO]));
    show(["/admin/card-requests"]);
    expect(queries.filter((q) => q.name === "requests:queue")).toEqual([{ name: "requests:queue", args: { view: "open" } }]);
    expect(within(requests()).getAllByRole("button").map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^BuySportsCards: 2024 Topps Chrome Base/),
      expect.stringMatching(/^Card: 1996 Contenders #41 Reggie White/),
      expect.stringMatching(/^Set: 2025 Bowman Draft/),
      expect.stringMatching(/^Photo: 1996 Contenders #12 Terrell Owens/),
    ]);
  });

  it("Card requests is the open card, set and photo requests; Sync reports the open listing reports", () => {
    answers.set("requests:queue", queueOf([REPORT, CARD, SET, PHOTO]));
    show(["/admin/card-requests?kind=catalog"]);
    expect(queries).toContainEqual({ name: "requests:queue", args: { view: "open", kind: "catalog" } });
    expect(within(requests()).getAllByRole("button")).toHaveLength(3);
    expect(within(requests()).queryByText(/BuySportsCards/)).toBeNull();
    cleanup();
    show(["/admin/card-requests?kind=sync"]);
    expect(queries).toContainEqual({ name: "requests:queue", args: { view: "open", kind: "listings" } });
    expect(within(reports()).getAllByRole("button")).toHaveLength(1);
  });

  it("a sync row and a card row read apart by their words, not their colour", () => {
    show(["/admin/card-requests"]);
    const [card, sync] = within(requests()).getAllByRole("button");
    expect(card.textContent).toMatch(/^Card: /);
    expect(sync.textContent).toMatch(/^BuySportsCards: /);
    expect(sync.textContent).toContain("3 cards held back, waiting 3 days");
    expect(card.textContent).not.toContain("held back");
  });

  it("a card row says how long it waited, photos, and a reopened decision, with the collector's note quoted", () => {
    answers.set("requests:queue", queueOf([
      { ...CARD, hasPhotos: true, resolution: "declined", note: "Any news on this one?" },
      { ...SET, _id: "st2", resolution: "added" },
      { ...PHOTO, _id: "ph2" },
      { ...CARD, _id: "cr3", openedAt: Date.now() },
    ]));
    show(["/admin/card-requests?kind=catalog"]);
    const [card, set, photo, fresh] = within(requests()).getAllByRole("button");
    expect(card.textContent).toContain("photos · reopened, was declined · waiting 5 days");
    expect(card.textContent).toContain("“Any news on this one?”");
    expect(set.textContent).toContain("reopened, was added · waiting 5 days");
    // A photo suggestion is photos by its kind, so it doesn't say so again.
    expect(photo.textContent).toContain("Photo: 1996 Contenders #12 Terrell Owens");
    expect(photo.textContent).not.toContain("photos");
    expect(fresh.textContent).toContain("sent today");
    expect(fresh.textContent).not.toContain("reopened");
  });

  it("a row whose collector wrote last says \"New message\", whatever its kind", () => {
    answers.set("requests:queue", queueOf([{ ...CARD, crewUnread: true }, { ...REPORT, crewUnread: true }, SET]));
    show(["/admin/card-requests"]);
    const [card, sync, set] = within(requests()).getAllByRole("button");
    expect(within(card).getByText("New message")).toBeTruthy();
    expect(within(sync).getByText("New message")).toBeTruthy();
    expect(within(set).queryByText("New message")).toBeNull();
  });

  it("a sync row keeps its +N reported tag, in Waiting too", () => {
    show(["/admin/card-requests"]);
    const sync = within(requests()).getByRole("button", { name: /^BuySportsCards:/ });
    expect(within(sync).getByText("+2 reported").getAttribute("aria-hidden")).toBe("true");
    expect(sync.textContent).toContain("also reported by 2 other collectors");
    // The same pill as the dashboard's "From collectors" rows: the crew's blue, a rounded tag.
    expect(within(sync).getByText("+2 reported").className).toContain("text-neon-blue-text");
  });

  it("a failed sync reads \"sync failed\" on its row, with or without held cards", () => {
    answers.set("requests:queue", queueOf([
      { ...REPORT, heldBack: 0, failed: true },
      { ...REPORT, _id: "sr2", heldBack: 2, failed: true },
    ]));
    show(["/admin/card-requests?kind=sync"]);
    const items = within(reports()).getAllByRole("button");
    expect(items[0].textContent).toContain("Sync failed, waiting 3 days");
    expect(items[1].textContent).toContain("2 cards held back, sync failed, waiting 3 days");
  });

  it("says 20+ at the server's count cap", () => {
    answers.set("requests:queue", queueOf([{ ...REPORT, alsoReportedBy: 20 }]));
    show(["/admin/card-requests?kind=sync"]);
    expect(screen.getByText("20+ reported")).toBeTruthy();
    expect(screen.getByText(/also reported by 20 or more other collectors/)).toBeTruthy();
  });

  it.each(["/admin/card-requests", "/admin/card-requests?kind=catalog", "/admin/card-requests?kind=sync"])(
    "%s says more are waiting past the list",
    (path) => {
      answers.set("requests:queue", () => ({ rows: [CARD, REPORT], more: true }));
      show([path]);
      expect(screen.getByText("More waiting past these. Close a few and they move up.")).toBeTruthy();
    },
  );

  it("each empty list says so in one line", () => {
    answers.set("requests:queue", queueOf([]));
    show(["/admin/card-requests"]);
    expect(screen.getByText("No open requests. Nice.")).toBeTruthy();
    cleanup();
    show(["/admin/card-requests?kind=catalog"]);
    expect(screen.getByText("No card requests waiting. Nice.")).toBeTruthy();
    cleanup();
    show(["/admin/card-requests?kind=sync"]);
    expect(screen.getByText("No sync reports open. Smooth sailing.")).toBeTruthy();
  });

  it("says Loading until the list answers, and has one intro line per view", () => {
    answers.set("requests:queue", () => undefined);
    show(["/admin/card-requests"]);
    expect(within(requests()).getByText("Loading…")).toBeTruthy();
    expect(screen.getByText("Every open request from collectors. New messages first, then the oldest.")).toBeTruthy();
    filter("Card requests");
    expect(screen.getByText("Cards, sets and photos collectors asked us to add.")).toBeTruthy();
    filter("Sync reports");
    expect(screen.getByText(/^Sets collectors reported as held back or failing to sync/)).toBeTruthy();
  });
});

describe("the Resolved switch (NEO-916)", () => {
  const WHEN = Date.UTC(2026, 10, 13, 18, 0, 0);
  const DONE_CARD = { ...CARD, _id: "cr9", state: "closed", resolution: "added", closedAt: WHEN, label: "1995 Fleer #3 Dan Marino" };
  const DONE_SET = { ...SET, _id: "st9", state: "closed", resolution: "declined", closedAt: WHEN - DAY, label: "2020 Prizm Draft" };
  const DONE_SYNC = { ...REPORT, _id: "sr9", state: "closed", resolution: "fixed", closedAt: WHEN, label: "2023 Topps Series 1" };
  const DONE_SYNC_2 = { ...REPORT, _id: "sr8", state: "closed", resolution: "notABug", closedAt: WHEN - DAY, label: "2022 Topps Heritage" };
  const date = (at: number) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(at);
  const resolvedSwitch = () => screen.getByRole("checkbox", { name: "Resolved" }) as HTMLInputElement;

  beforeEach(() => {
    const open = queueOf([CARD, REPORT, SET]);
    answers.set("requests:queue", (args: unknown) => {
      const a = args as { view: string; kind?: string };
      if (a.view !== "closed") return open(args);
      return { rows: a.kind === "listings" ? [DONE_SYNC, DONE_SYNC_2] : [DONE_CARD, DONE_SET], more: false };
    });
  });

  const closedReads = () => queries.filter((q) => (q.args as { view?: string }).view === "closed");

  it("is off by default, on Card requests and on Sync reports, and asks for no resolved requests", () => {
    show(["/admin/card-requests?kind=catalog"]);
    expect(resolvedSwitch().checked).toBe(false);
    expect(closedReads()).toEqual([]);
    expect(screen.queryByText(DONE_CARD.label)).toBeNull();
    cleanup();
    show(["/admin/card-requests?kind=sync"]);
    expect(resolvedSwitch().checked).toBe(false);
    expect(closedReads()).toEqual([]);
  });

  it("is not on Waiting, which is open requests only, whatever the URL says", () => {
    show(["/admin/card-requests"]);
    expect(screen.queryByRole("checkbox", { name: "Resolved" })).toBeNull();
    cleanup();
    show(["/admin/card-requests?resolved=1"]);
    expect(screen.queryByRole("checkbox", { name: "Resolved" })).toBeNull();
    expect(closedReads()).toEqual([]);
  });

  it("on Card requests: the open ones stay, then the resolved ones, each saying how it ended and when", () => {
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    expect(resolvedSwitch().checked).toBe(true);
    expect(new Set(closedReads().map((q) => JSON.stringify(q.args)))).toEqual(
      new Set([JSON.stringify({ view: "closed", kind: "catalog", limit: 50 })]),
    );
    const rows = within(requests()).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Card: 1996 Contenders #41 Reggie White"),
      expect.stringContaining("Set: 2025 Bowman Draft"),
      expect.stringContaining("Card: 1995 Fleer #3 Dan Marino"),
      expect.stringContaining("Set: 2020 Prizm Draft"),
    ]);
    expect(rows[2].textContent).toContain(`Added on ${date(WHEN)}`);
    expect(rows[3].textContent).toContain(`Declined on ${date(WHEN - DAY)}`);
    // A resolved row says no wait and carries no unread tag.
    expect(rows[2].textContent).not.toContain("waiting");
    expect(within(requests()).getByRole("list", { name: "Resolved requests" }).querySelectorAll("li")).toHaveLength(2);
  });

  it("on Sync reports: the open reports, then the fixed and not-a-bug ones", () => {
    show(["/admin/card-requests?kind=sync&resolved=1"]);
    expect(new Set(closedReads().map((q) => JSON.stringify(q.args)))).toEqual(
      new Set([JSON.stringify({ view: "closed", kind: "listings", limit: 50 })]),
    );
    const rows = within(reports()).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("BuySportsCards: 2024 Topps Chrome Base"),
      expect.stringContaining("BuySportsCards: 2023 Topps Series 1"),
      expect.stringContaining("BuySportsCards: 2022 Topps Heritage"),
    ]);
    expect(rows[1].textContent).toContain(`Fixed on ${date(WHEN)}`);
    expect(rows[2].textContent).toContain(`Not a bug on ${date(WHEN - DAY)}`);
  });

  it("the switch lives in the URL: it replaces (Back is no chore), a toggle off drops it, a pasted link keeps it", () => {
    show(["/before", "/admin/card-requests?kind=catalog"]);
    fireEvent.click(resolvedSwitch());
    expect(url()).toBe("/admin/card-requests?kind=catalog&resolved=1");
    expect(resolvedSwitch().checked).toBe(true);
    expect(screen.getByText(DONE_CARD.label)).toBeTruthy();
    fireEvent.click(resolvedSwitch());
    expect(url()).toBe("/admin/card-requests?kind=catalog");
    expect(screen.queryByText(DONE_CARD.label)).toBeNull();
    // Both toggles replaced the chip's entry: one Back leaves the page.
    back();
    expect(url()).toBe("/before");
    cleanup();
    show(["/admin/card-requests?kind=sync&resolved=1"]);
    expect(resolvedSwitch().checked).toBe(true);
    expect(screen.getByText(DONE_SYNC.label)).toBeTruthy();
  });

  it("switching chips starts the other tab with it off", () => {
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    filter("Sync reports");
    expect(url()).toBe("/admin/card-requests?kind=sync");
    expect(resolvedSwitch().checked).toBe(false);
    expect(screen.queryByText(DONE_SYNC.label)).toBeNull();
    filter("Waiting");
    expect(url()).toBe("/admin/card-requests");
    filter("Card requests");
    expect(url()).toBe("/admin/card-requests?kind=catalog");
    expect(resolvedSwitch().checked).toBe(false);
  });

  it("opening a resolved row keeps the switch, picks its review by its kind, and Back to the list keeps it", () => {
    show(["/before", "/admin/card-requests?kind=catalog&resolved=1"]);
    fireEvent.click(within(requests()).getByRole("button", { name: /^Card: 1995 Fleer/ }));
    expect(url()).toBe("/admin/card-requests?kind=catalog&resolved=1&open=cr9");
    expect(queries).toContainEqual({ name: "collectionRequests:review", args: { requestId: "cr9" } });
    back();
    expect(url()).toBe("/admin/card-requests?kind=catalog&resolved=1");
    expect(resolvedSwitch().checked).toBe(true);
  });

  it("toggling with an item open keeps the item and its way back", async () => {
    show(["/before", "/admin/card-requests?kind=sync"]);
    fireEvent.click(within(reports()).getByRole("button", { name: /^BuySportsCards:/ }));
    fireEvent.click(resolvedSwitch());
    expect(url()).toBe("/admin/card-requests?kind=sync&open=sr1&resolved=1");
    expect(within(review()).getByRole("heading", { level: 2 }).textContent).toBe("2024 Topps Chrome Base");
    // Opened from the list: Back to the list is still the one step back.
    back();
    expect(url()).toBe("/admin/card-requests?kind=sync");
  });

  it("with nothing open, a resolved-only tab still lists the resolved ones; with nothing at all it says so", () => {
    answers.set("requests:queue", (args: unknown) =>
      (args as { view: string }).view === "closed" ? { rows: [DONE_SYNC], more: false } : { rows: [], more: false },
    );
    show(["/admin/card-requests?kind=sync&resolved=1"]);
    expect(screen.queryByText("No sync reports open. Smooth sailing.")).toBeNull();
    expect(within(reports()).getAllByRole("button")).toHaveLength(1);
    cleanup();
    answers.set("requests:queue", () => ({ rows: [], more: false }));
    show(["/admin/card-requests?kind=sync&resolved=1"]);
    expect(screen.getByText("No sync reports open. Smooth sailing.")).toBeTruthy();
  });

  it("offers Show more for older resolved requests, and never says the open list's more-waiting line for them", () => {
    answers.set("requests:queue", (args: unknown) =>
      (args as { view: string }).view === "closed" ? { rows: [DONE_CARD], more: true } : { rows: [CARD], more: false },
    );
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
    expect(screen.queryByText("More waiting past these. Close a few and they move up.")).toBeNull();
  });

  it("turning Resolved on keeps the open rows on screen; only the resolved part says Loading until it answers", () => {
    answers.set("requests:queue", (args: unknown) =>
      (args as { view: string }).view === "closed" ? undefined : { rows: [CARD], more: false },
    );
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    expect(within(requests()).getByRole("button", { name: /^Card: 1996 Contenders/ })).toBeTruthy();
    expect(within(requests()).getAllByText("Loading…")).toHaveLength(1);
    // Not the empty line, even with nothing open, while the resolved ones are still on their way.
    answers.set("requests:queue", (args: unknown) =>
      (args as { view: string }).view === "closed" ? undefined : { rows: [], more: false },
    );
    cleanup();
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    expect(screen.queryByText("No card requests waiting. Nice.")).toBeNull();
    expect(within(requests()).getByText("Loading…")).toBeTruthy();
  });

  it("names the open list and the resolved list, on Card requests and on Sync reports", () => {
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    expect(within(requests()).getByRole("list", { name: "Open requests" })).toBeTruthy();
    expect(within(requests()).getByRole("list", { name: "Resolved requests" })).toBeTruthy();
    cleanup();
    show(["/admin/card-requests?kind=sync&resolved=1"]);
    expect(within(reports()).getByRole("list", { name: "Open reports" })).toBeTruthy();
    expect(within(reports()).getByRole("list", { name: "Resolved reports" })).toBeTruthy();
  });

  it("a resolved card or set row says photos as the open ones do; a photo request and a sync report don't", () => {
    answers.set("requests:queue", (args: unknown) =>
      (args as { view: string }).view === "closed"
        ? {
            rows: [
              { ...DONE_CARD, hasPhotos: true },
              { ...DONE_SET, hasPhotos: true },
              { ...DONE_CARD, _id: "cr8", label: "Nothing attached", hasPhotos: false },
              { ...PHOTO, _id: "ph9", state: "closed", resolution: "added", closedAt: WHEN },
            ],
            more: false,
          }
        : { rows: [], more: false },
    );
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    const [card, set, plain, photo] = within(requests()).getAllByRole("button");
    expect(card.textContent).toContain(`photos · Added on ${date(WHEN)}`);
    expect(set.textContent).toContain(`photos · Declined on ${date(WHEN - DAY)}`);
    expect(plain.textContent).not.toContain("photos");
    expect(photo.textContent).not.toContain("photos");
  });

  it("a resolved row carries no New message tag, whatever its unread flag says", () => {
    answers.set("requests:queue", (args: unknown) =>
      (args as { view: string }).view === "closed"
        ? { rows: [{ ...DONE_CARD, crewUnread: true }], more: false }
        : { rows: [{ ...CARD, crewUnread: true }], more: false },
    );
    show(["/admin/card-requests?kind=catalog&resolved=1"]);
    const [open, resolvedRow] = within(requests()).getAllByRole("button");
    expect(within(open).getByText("New message")).toBeTruthy();
    expect(resolvedRow.textContent).toContain("Added on");
    expect(within(resolvedRow).queryByText("New message")).toBeNull();
  });

  it("deciding an item with Resolved on keeps its review while the row moves to the resolved list", async () => {
    answers.set("requests:crewClose", { closed: 1 });
    const entries = ["/admin/card-requests?kind=sync&resolved=1"];
    const { rerender } = show(entries);
    fireEvent.click(within(reports()).getByRole("button", { name: /^BuySportsCards: 2024 Topps Chrome Base/ }));
    expect(within(reports()).getByRole("list", { name: "Open reports" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark fixed" }));
    await screen.findByRole("button", { name: "Back to the list" });
    // The server now has it closed: out of the open list, into the resolved one.
    const closed = { ...REPORT, state: "closed", resolution: "fixed", closedAt: WHEN };
    answers.set("requests:queue", (args: unknown) =>
      (args as { view: string }).view === "closed" ? { rows: [closed], more: false } : { rows: [], more: false },
    );
    answers.set("requests:crewThread", { ...THREAD, request: { ...THREAD.request, state: "closed", resolution: "fixed" } });
    rerender(tree(entries));
    expect(screen.queryByRole("list", { name: "Open reports" })).toBeNull();
    const moved = within(reports()).getByRole("list", { name: "Resolved reports" });
    const movedRow = within(moved).getByRole("button", { name: /^BuySportsCards: 2024 Topps Chrome Base/ });
    expect(movedRow.getAttribute("aria-current")).toBe("true");
    expect(movedRow.textContent).toContain(`Fixed on ${date(WHEN)}`);
    expect(screen.getByRole("button", { name: "Back to the list" })).toBeTruthy();
    expect(within(review()).getByRole("heading", { level: 2 }).textContent).toBe("2024 Topps Chrome Base");
  });

  describe("older resolved requests, 50 at a time", () => {
    const TOTAL = 120;
    const doneRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...DONE_CARD, _id: `cr${100 + i}`, label: `Old card ${i}`, closedAt: WHEN - i * 1000 }));
    let hold = false;
    // `always`: the server says there are more however many it returns (a few rows stand in for 500, which render slowly).
    const serve = (total = TOTAL, always = false) =>
      answers.set("requests:queue", (args: unknown) => {
        const a = args as { view: string; limit?: number };
        if (a.view !== "closed") return { rows: [CARD], more: false };
        if (hold && (a.limit ?? 50) > 50) return undefined;
        const limit = a.limit ?? 50;
        return { rows: doneRows(always ? 3 : Math.min(limit, total)), more: always || limit < total };
      });
    const resolvedList = () => within(requests()).getByRole("list", { name: "Resolved requests" });
    const showMore = () => screen.getByRole("button", { name: "Show more" });
    const lastLimit = () => (closedReads().at(-1)!.args as { limit: number }).limit;

    beforeEach(() => {
      hold = false;
    });

    it("lists 50, then asks for 50 more at a time, and the button goes when nothing is left", () => {
      serve();
      show(["/admin/card-requests?kind=catalog&resolved=1"]);
      expect(resolvedList().querySelectorAll("li")).toHaveLength(50);
      expect(lastLimit()).toBe(50);
      fireEvent.click(showMore());
      expect(lastLimit()).toBe(100);
      expect(resolvedList().querySelectorAll("li")).toHaveLength(100);
      fireEvent.click(showMore());
      expect(lastLimit()).toBe(150);
      expect(resolvedList().querySelectorAll("li")).toHaveLength(TOTAL);
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
      expect(screen.queryByText("More resolved than these. This shows the newest.")).toBeNull();
    });

    it("shows no button when the first 50 are all there is", () => {
      serve(30);
      show(["/admin/card-requests?kind=catalog&resolved=1"]);
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    it("keeps the rows on screen while the next page loads, with no Loading", () => {
      serve();
      const { rerender } = show(["/admin/card-requests?kind=catalog&resolved=1"]);
      hold = true;
      fireEvent.click(showMore());
      expect(lastLimit()).toBe(100);
      expect(resolvedList().querySelectorAll("li")).toHaveLength(50);
      expect(within(requests()).queryByText("Loading…")).toBeNull();
      hold = false;
      rerender(tree(["/admin/card-requests?kind=catalog&resolved=1"]));
      expect(resolvedList().querySelectorAll("li")).toHaveLength(100);
    });

    it("says it is loading more, and a second press asks for nothing until the page lands", () => {
      serve();
      show(["/admin/card-requests?kind=catalog&resolved=1"]);
      hold = true;
      showMore().focus();
      fireEvent.click(showMore());
      expect(showMore().getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(showMore());
      expect(within(requests()).getByRole("status").textContent).toBe("Loading more…");
      fireEvent.click(showMore());
      expect(lastLimit()).toBe(100);
    });

    it("a page dropped by the switch never moves the keyboard when Resolved comes back on", () => {
      serve();
      show(["/admin/card-requests?kind=catalog&resolved=1"]);
      hold = true;
      fireEvent.click(showMore());
      fireEvent.click(resolvedSwitch());
      hold = false;
      resolvedSwitch().focus();
      fireEvent.click(resolvedSwitch());
      expect(resolvedList().querySelectorAll("li")).toHaveLength(50);
      expect(document.activeElement).toBe(resolvedSwitch());
    });

    it("moves the keyboard to the first new row when the page lands", async () => {
      serve();
      show(["/admin/card-requests?kind=catalog&resolved=1"]);
      showMore().focus();
      fireEvent.click(showMore());
      await waitFor(() => expect(document.activeElement?.textContent).toContain("Old card 50"));
    });

    it("at 500 with more left, says so instead of offering the button", () => {
      serve(2000, true);
      show(["/admin/card-requests?kind=catalog&resolved=1"]);
      for (let i = 0; i < 9; i += 1) fireEvent.click(showMore());
      expect(lastLimit()).toBe(500);
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
      expect(screen.getByText("More resolved than these. This shows the newest.")).toBeTruthy();
    });

    it("starts at 50 again when the chip or the switch changes", () => {
      serve();
      show(["/admin/card-requests?kind=catalog&resolved=1"]);
      fireEvent.click(showMore());
      expect(lastLimit()).toBe(100);
      fireEvent.click(resolvedSwitch());
      fireEvent.click(resolvedSwitch());
      expect(lastLimit()).toBe(50);
      fireEvent.click(showMore());
      expect(lastLimit()).toBe(100);
      filter("Sync reports");
      fireEvent.click(resolvedSwitch());
      expect(lastLimit()).toBe(50);
    });
  });
});

describe("a link that names no request", () => {
  it("on Sync reports a gone or malformed id draws the report's own gone message", () => {
    answers.set("requests:queue", queueOf([]));
    answers.set("requests:crewThread", null);
    answers.set("syncReports:review", null);
    show(["/admin/card-requests?kind=sync&open=%00not-an-id"]);
    expect(queries).toContainEqual({ name: "syncReports:review", args: { id: "\u0000not-an-id" } });
    expect(asked("collectionRequests:review")).toBe(false);
    expect(screen.getByText("That report isn't there anymore. The collector may have withdrawn it.")).toBeTruthy();
  });

  it("on any other view it reads as a request that isn't there", () => {
    answers.set("requests:queue", queueOf([]));
    answers.set("requests:crewThread", null);
    show(["/admin/card-requests?kind=catalog&open=gone1"]);
    expect(screen.getByText("That request isn't there anymore.")).toBeTruthy();
    expect(asked("syncReports:review")).toBe(false);
  });
});

describe("declining a card request opened from a link", () => {
  it("Back to the list lands on Waiting with the keyboard on the list", async () => {
    answers.set("collectionRequests:review", {
      _id: "cr1",
      kind: "card",
      status: "waiting",
      label: CARD.label,
      ownerId: "user",
      requestedAt: 1,
      privateCard: {
        _id: "p1",
        requestId: "cr1",
        status: "waiting",
        cardNumber: "41",
        player: "Reggie White",
        set: { _id: "st", name: "Contenders", season: "1996", sport: { _id: "sp", name: "Football" }, year: { _id: "yr", name: "1996" }, manufacturer: { _id: "br", name: "Playoff" } },
        variant: { _id: "base", name: "Base" },
        privateSet: null,
      },
      privateSet: null,
      privateSetCards: [],
      sameNumber: [],
      copies: 1,
    });
    answers.set("collectionRequests:decline", null);
    show(["/before", "/admin/card-requests?open=cr1"]);
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    await waitFor(() => expect(url()).toBe("/admin/card-requests"));
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(requests()));
    // The link's entry was replaced, not stacked: one Back leaves the page.
    back();
    expect(url()).toBe("/before");
  });
});
