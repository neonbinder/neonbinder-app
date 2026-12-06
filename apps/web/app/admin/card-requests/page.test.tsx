/**
 * NEO-536 — /admin/card-requests keeps its view in the URL so Back works:
 * each "Show" chip (`?status=`, `?kind=sync`, a roving radio group) pushes
 * an entry, opening one item (`?open=<id>`) pushes one, Back steps back one
 * view at a time, a pasted link reopens the same item, and whenever an item
 * closes the keyboard lands on the list. The Sync reports list draws
 * `requests.queue` (one row per collector's request), with a "New message"
 * tag on a row whose collector wrote last.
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

import AdminCardRequestsPage from "./page";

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

function show(entries: string[]) {
  render(
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <Routes>
        <Route path="/before" element={<Probe />} />
        <Route
          path="/admin/card-requests"
          element={
            <>
              <AdminCardRequestsPage />
              <Probe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

const url = () => screen.getByRole("status", { name: "Page URL" }).textContent;
const back = () => fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
const chips = () => screen.getByRole("radiogroup", { name: "Show" });
const filter = (name: string) => fireEvent.click(within(chips()).getByRole("radio", { name }));
const reports = () => screen.getByRole("region", { name: "Reports" });

const REQUEST = { _id: "cr1", kind: "card", label: "1996 Contenders #41 Reggie White", requestedAt: 1, hasPhotos: false };
const REPORT = {
  _id: "sr1",
  kind: "sync",
  state: "open",
  label: "2024 Topps Chrome Base",
  subject: { variantId: "v1", platform: "bsc" },
  heldBack: 3,
  openedAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
  activityAt: 1,
  messageCount: 1,
  crewUnread: false,
  alsoReportedBy: 2,
};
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

beforeEach(() => {
  queries.length = 0;
  answers.clear();
  answers.set("collectionRequests:queue", [REQUEST]);
  answers.set("requests:queue", { rows: [REPORT], more: false });
  answers.set("requests:crewThread", THREAD);
  answers.set("syncReports:review", REVIEW);
  answers.set("selectorOptions:getAncestorChain", []);
  answers.set("collectionRequests:review", null);
});
afterEach(cleanup);

describe("Card Requests in the URL", () => {
  it("each chip is a view of its own: it pushes, and Back steps back through them one at a time", () => {
    show(["/before", "/admin/card-requests"]);
    filter("Not added");
    expect(url()).toBe("/admin/card-requests?status=declined");
    expect(queries.at(-1)).toEqual({ name: "collectionRequests:queue", args: { status: "declined" } });
    filter("Sync reports");
    expect(url()).toBe("/admin/card-requests?kind=sync");
    // The chip already on adds no entry.
    filter("Sync reports");
    back();
    expect(url()).toBe("/admin/card-requests?status=declined");
    expect(within(chips()).getByRole("radio", { name: "Not added", checked: true })).toBeTruthy();
    back();
    expect(url()).toBe("/admin/card-requests");
    back();
    expect(url()).toBe("/before");
  });

  it("the chips are one radio group: one Tab stop, and the arrow keys move and pick", () => {
    show(["/admin/card-requests"]);
    const radios = within(chips()).getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["Waiting", "Not added", "Added", "Sync reports"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    radios[0].focus();
    fireEvent.keyDown(radios[0], { key: "End" });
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
    expect(within(screen.getByRole("region", { name: "Review" })).getByRole("heading", { level: 2 }).textContent).toBe(
      "2024 Topps Chrome Base",
    );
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

  it("a malformed ?open= id draws the gone message, not an error", () => {
    answers.set("syncReports:review", null);
    show(["/admin/card-requests?kind=sync&open=%00not-an-id"]);
    expect(queries).toContainEqual({ name: "syncReports:review", args: { id: "\u0000not-an-id" } });
    expect(screen.getByText("That report isn't there anymore. The collector may have withdrawn it.")).toBeTruthy();
  });

  it("opening a card request pushes too, with the request filter kept", () => {
    show(["/admin/card-requests?status=declined"]);
    fireEvent.click(
      within(screen.getByRole("region", { name: "Requests" })).getByRole("button", { name: /^Card: 1996 Contenders/ }),
    );
    expect(url()).toBe("/admin/card-requests?status=declined&open=cr1");
    expect(queries).toContainEqual({ name: "collectionRequests:review", args: { requestId: "cr1" } });
    back();
    expect(url()).toBe("/admin/card-requests?status=declined");
  });

  it("a card or set request whose collector wrote last says \"New message\" on the Waiting list", () => {
    answers.set("requests:queue", (args: unknown) =>
      (args as { kind?: string }).kind === "catalog"
        ? { rows: [{ ...REPORT, _id: "cr1", kind: "card", crewUnread: true }], more: false }
        : { rows: [], more: false },
    );
    show(["/admin/card-requests"]);
    expect(queries).toContainEqual({ name: "requests:queue", args: { view: "open", kind: "catalog" } });
    const item = within(screen.getByRole("region", { name: "Requests" })).getByRole("button", { name: /^Card: 1996 Contenders/ });
    expect(within(item).getByText("New message")).toBeTruthy();
  });

  it("a pasted link reopens the same report", () => {
    show(["/admin/card-requests?kind=sync&open=sr1"]);
    expect(within(chips()).getByRole("radio", { name: "Sync reports", checked: true })).toBeTruthy();
    expect(queries).toContainEqual({ name: "syncReports:review", args: { id: "sr1" } });
    expect(screen.getByRole("heading", { level: 2, name: "2024 Topps Chrome Base" })).toBeTruthy();
  });

  it("an unknown status reads as Waiting", () => {
    show(["/admin/card-requests?status=nope"]);
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
    expect(queries).toContainEqual({ name: "collectionRequests:queue", args: { status: "waiting" } });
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

describe("landing on the chip that holds the unread item", () => {
  /** The unread read the bare page makes (no `kind`) answers with these rows; the chips' own reads stay as the fixtures. */
  const unread = (rows: unknown[]) =>
    answers.set("requests:queue", (args: unknown) =>
      (args as { kind?: string }).kind === undefined ? { rows, more: false } : { rows: [], more: false },
    );
  const UNREAD_SYNC = { ...REPORT, crewUnread: true };
  const UNREAD_CARD = { ...REPORT, _id: "cr1", kind: "card", crewUnread: true };

  it("a bare URL replaces itself with Sync reports when only they hold an unread message", async () => {
    unread([UNREAD_SYNC]);
    show(["/before", "/admin/card-requests"]);
    await waitFor(() => expect(url()).toBe("/admin/card-requests?kind=sync"));
    expect(within(chips()).getByRole("radio", { name: "Sync reports", checked: true })).toBeTruthy();
    // A replace: Back goes to where the admin came from, not to the bare page.
    back();
    expect(url()).toBe("/before");
  });

  it("stays on Waiting when a card or set request holds an unread message, or nothing does", () => {
    unread([UNREAD_SYNC, UNREAD_CARD]);
    show(["/admin/card-requests"]);
    expect(url()).toBe("/admin/card-requests");
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
    cleanup();
    unread([{ ...REPORT, crewUnread: false }]);
    show(["/admin/card-requests"]);
    expect(url()).toBe("/admin/card-requests");
  });

  it("a bare URL holds the list until the landing is decided, then shows the chip it landed on", () => {
    // Nothing answers the unread read yet: no Waiting list to jump away from.
    answers.set("requests:queue", (args: unknown) => ((args as { kind?: string }).kind === undefined ? undefined : { rows: [], more: false }));
    show(["/admin/card-requests"]);
    expect(within(screen.getByRole("region", { name: "Requests" })).getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText(REQUEST.label)).toBeNull();
    expect(screen.queryByText("Nothing waiting. Nice.")).toBeNull();
    cleanup();
    unread([UNREAD_CARD]);
    show(["/admin/card-requests"]);
    expect(screen.getByText(REQUEST.label)).toBeTruthy();
  });

  it("a URL that names a view shows its list at once, before any unread read could answer", () => {
    answers.set("requests:queue", (args: unknown) => ((args as { kind?: string }).kind === undefined ? undefined : { rows: [], more: false }));
    show(["/admin/card-requests?status=added"]);
    expect(screen.getByText(REQUEST.label)).toBeTruthy();
  });

  it("a URL that names a view or an item wins, and asks nothing about unread", () => {
    unread([UNREAD_SYNC]);
    show(["/admin/card-requests?status=added"]);
    expect(url()).toBe("/admin/card-requests?status=added");
    expect(queries).not.toContainEqual({ name: "requests:queue", args: { view: "open" } });
  });

  it("a page that opened on an item never lands on Sync reports after Back to the list, even with only sync unread", async () => {
    unread([UNREAD_SYNC]);
    answers.set("collectionRequests:review", {
      _id: "cr1",
      kind: "card",
      status: "waiting",
      label: REQUEST.label,
      ownerId: "user",
      requestedAt: 1,
      privateCard: { _id: "p1", requestId: "cr1", status: "waiting", cardNumber: "41", player: "Reggie White", set: null, variant: null, privateSet: null },
      privateSet: null,
      privateSetCards: [],
      sameNumber: [],
      copies: 1,
    });
    show(["/before", "/admin/card-requests?open=cr1"]);
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to the list" }));
    await waitFor(() => expect(url()).toBe("/admin/card-requests"));
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
    // It never asked the bare-URL question, so nothing could replace the URL with ?kind=sync.
    expect(queries).not.toContainEqual({ name: "requests:queue", args: { view: "open" } });
    expect(url()).not.toContain("kind=sync");
  });

  it("picking Waiting afterwards stays on Waiting", async () => {
    unread([UNREAD_SYNC]);
    show(["/admin/card-requests"]);
    await waitFor(() => expect(url()).toBe("/admin/card-requests?kind=sync"));
    filter("Waiting");
    await waitFor(() => expect(url()).toBe("/admin/card-requests"));
    expect(within(chips()).getByRole("radio", { name: "Waiting", checked: true })).toBeTruthy();
  });
});

describe("the Sync reports list", () => {
  it("shows the set, platform, held-back count, age and who else reported it", () => {
    show(["/admin/card-requests?kind=sync"]);
    const item = within(reports()).getByRole("button", {
      name: /^BuySportsCards: 2024 Topps Chrome Base/,
    });
    expect(item.textContent).toContain("3 cards held back, waiting 3 days");
    expect(item.textContent).toContain("+2 reported");
    expect(within(item).queryByText("New message")).toBeNull();
    // The tag is seen; a reader hears who else reported it.
    expect(within(item).getByText("+2 reported").getAttribute("aria-hidden")).toBe("true");
    expect(item.textContent).toContain("also reported by 2 other collectors");
    // The same pill as the dashboard's "From collectors" rows: the crew's blue, a rounded tag.
    const tag = within(item).getByText("+2 reported");
    expect(tag.className).toContain("text-neon-blue-text");
    expect(tag.className).toContain("rounded-full");
  });

  it("asks the engine's queue for the open listing reports, and a row whose collector wrote last says \"New message\"", () => {
    answers.set("requests:queue", { rows: [{ ...REPORT, crewUnread: true }], more: false });
    show(["/admin/card-requests?kind=sync"]);
    expect(queries).toContainEqual({ name: "requests:queue", args: { view: "open", kind: "listings" } });
    const item = within(reports()).getByRole("button", { name: /^BuySportsCards: 2024 Topps Chrome Base/ });
    expect(within(item).getByText("New message")).toBeTruthy();
  });

  it("a failed sync reads \"sync failed\" on its row, with or without held cards", () => {
    answers.set("requests:queue", {
      rows: [
        { ...REPORT, heldBack: 0, failed: true },
        { ...REPORT, _id: "sr2", heldBack: 2, failed: true },
      ],
      more: false,
    });
    show(["/admin/card-requests?kind=sync"]);
    const items = within(reports()).getAllByRole("button");
    expect(items[0].textContent).toContain("Sync failed, waiting 3 days");
    expect(items[1].textContent).toContain("2 cards held back, sync failed, waiting 3 days");
  });

  it("says 20+ at the server's count cap, and that more are waiting past the list", () => {
    answers.set("requests:queue", { rows: [{ ...REPORT, alsoReportedBy: 20 }], more: true });
    show(["/admin/card-requests?kind=sync"]);
    expect(screen.getByText("20+ reported")).toBeTruthy();
    expect(screen.getByText(/also reported by 20 or more other collectors/)).toBeTruthy();
    expect(screen.getByText("More waiting past these. Close a few and they move up.")).toBeTruthy();
  });

  it("says so when none are open", () => {
    answers.set("requests:queue", { rows: [], more: false });
    show(["/admin/card-requests?kind=sync"]);
    expect(screen.getByText("No sync reports open. Smooth sailing.")).toBeTruthy();
  });
});
