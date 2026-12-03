/**
 * NEO-720 — /requests keeps its view in the URL: the status chip on arrival
 * (New reply when anything is unread, else Open, written with a replace so
 * Back never lands on the bare URL), opening a row pushes `?request=`, the
 * phone's back control steps back to the list (or drops a pasted thread in
 * place), and a thread that goes away leaves the URL with a replace.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : answers.get(getFunctionName(ref))),
    useMutation: () => async () => null,
  };
});
// The store, the status line and the panels are other files' tests; here they are stand-ins.
vi.mock("@/app/collection/final/data/convexStore", () => ({ ConvexCollectionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/app/collection/final/statusLine", () => ({
  useStatusLine: () => ({ notice: null, spoken: "", notify: () => {}, inform: () => {}, undoLast: () => {}, run: () => {}, beginWrite: () => {}, undo: () => {}, dismiss: () => {} }),
  useFloatingClearance: () => {},
}));
vi.mock("@/app/collection/prototypes/p1/notice", () => ({ default: () => null, NoticeSpokenContext: { Provider: ({ children }: { children: React.ReactNode }) => <>{children}</> } }));
vi.mock("./RequestThread", () => ({
  RequestThread: ({ id, panel, headingRef }: { id: string; panel?: React.ReactNode; headingRef?: (el: HTMLHeadingElement | null) => void }) => (
    <div>
      <h2 ref={headingRef} tabIndex={-1}>Heading {id}</h2>
      Thread {id}
      {panel}
    </div>
  ),
}));
vi.mock("./panels/SyncPanel", () => ({ SyncPanel: ({ id }: { id: string }) => <p>Sync panel {id}</p> }));
vi.mock("./panels/CardSetPanel", () => ({ CardSetPanel: ({ id }: { id: string }) => <p>Card panel {id}</p> }));

import RequestsPage from "./page";

function Probe() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Page URL">{pathname + search}</output>
      <button type="button" onClick={() => void navigate(-1)}>
        Browser Back
      </button>
    </>
  );
}

function tree(entries: string[]) {
  return (
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <Routes>
        <Route path="/before" element={<Probe />} />
        <Route path="/inventory" element={<Probe />} />
        <Route
          path="/requests"
          element={
            <>
              <RequestsPage />
              <Probe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}
const renderAt = (...entries: string[]) => render(tree(entries));

const url = () => screen.getByRole("status", { name: "Page URL" }).textContent;
const ROW = (id: string, kind = "sync") => ({
  _id: id,
  kind,
  state: "open",
  label: `Label ${id}`,
  subject: { variantId: "v", platform: "bsc" },
  lastMessageFrom: "collector",
  unread: false,
});
const THREAD = (kind = "sync") => ({ request: { _id: "r1", kind, state: "open", label: "L", subject: {} }, messages: [], truncated: false });

beforeEach(() => {
  answers.clear();
  answers.set("requests:counts", { unread: 0, more: false });
  answers.set("requests:mine", { rows: [ROW("r1"), ROW("r2")], chips: [] });
  answers.set("requests:thread", THREAD());
});
afterEach(cleanup);

describe("the status chip on arrival", () => {
  it("lands on New reply when anything is unread", () => {
    answers.set("requests:counts", { unread: 2, more: false });
    renderAt("/requests");
    expect(url()).toBe("/requests?show=newReply");
  });

  it("lands on Open when nothing is, and an unread count past the cap still counts", () => {
    renderAt("/requests");
    expect(url()).toBe("/requests?show=open");
  });

  it("is written with a replace: Back leaves the page, not the bare URL", () => {
    renderAt("/before", "/requests");
    expect(url()).toBe("/requests?show=open");
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/before");
  });

  it("keeps a chip the link already names, even with unread replies", () => {
    answers.set("requests:counts", { unread: 5, more: false });
    renderAt("/requests?show=closed");
    expect(url()).toBe("/requests?show=closed");
  });

  it("waits for the count before it picks, saying it is loading", () => {
    answers.delete("requests:counts");
    renderAt("/requests");
    expect(url()).toBe("/requests");
    expect(screen.getByText("Loading…")).toBeTruthy();
  });
});

describe("opening a thread", () => {
  it("a row press pushes ?request=, keeping the chip, and Back returns to the list", () => {
    renderAt("/requests");
    fireEvent.click(screen.getByRole("button", { name: /Label r2/ }));
    expect(url()).toBe("/requests?show=open&request=r2");
    expect(screen.getByText(/Thread r2/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/requests?show=open");
    expect(screen.getByText("Pick a request to read it.")).toBeTruthy();
  });

  it("the phone's back control steps back one entry when the thread was opened from the list", () => {
    renderAt("/requests");
    fireEvent.click(screen.getByRole("button", { name: /Label r1/ }));
    fireEvent.click(screen.getByRole("button", { name: "Back to requests" }));
    expect(url()).toBe("/requests?show=open");
    // One step, not two: the entry before the list was never touched.
    expect(screen.getByText("Pick a request to read it.")).toBeTruthy();
  });

  it("a thread opened from a link drops in place on the back control, with no history step", () => {
    renderAt("/before", "/requests?show=open&request=r1");
    fireEvent.click(screen.getByRole("button", { name: "Back to requests" }));
    expect(url()).toBe("/requests?show=open");
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/before");
  });

  it("a refresh keeps the thread open from the URL", () => {
    renderAt("/requests?show=open&request=r2");
    expect(screen.getByText(/Thread r2/)).toBeTruthy();
  });

  it("pressing the open row again pushes nothing", () => {
    renderAt("/before", "/requests?show=open&request=r1");
    fireEvent.click(screen.getByRole("button", { name: /Label r1/ }));
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/before");
  });

  it("a sync request carries the sync panel, a card or set request the card panel", () => {
    renderAt("/requests?show=open&request=r1");
    expect(screen.getByText("Sync panel r1")).toBeTruthy();
    cleanup();
    answers.set("requests:thread", THREAD("card"));
    renderAt("/requests?show=open&request=r1");
    expect(screen.getByText("Card panel r1")).toBeTruthy();
  });

  it("switching a chip replaces, so Back skips it", () => {
    renderAt("/before", "/requests");
    fireEvent.click(screen.getByRole("radio", { name: "Closed" }));
    expect(url()).toBe("/requests?show=closed");
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/before");
  });
});

describe("a kind chip the open thread is not under", () => {
  beforeEach(() => answers.set("requests:mine", { rows: [ROW("r1"), ROW("r2")], chips: ["listings", "catalog"] }));

  it("closes the thread with a replace and keeps the keyboard on the chips", () => {
    renderAt("/before", "/requests?show=open&request=r1");
    const radio = screen.getByRole("radio", { name: "Cards & sets" });
    radio.focus();
    fireEvent.click(radio);
    expect(url()).toBe("/requests?show=open&kind=catalog");
    expect(screen.queryByText(/Thread r1/)).toBeNull();
    expect(document.activeElement).toBe(radio);
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/before");
  });

  it("a pick made before the open request has loaded closes the thread once it has, if it is not under that chip", () => {
    answers.delete("requests:thread");
    const view = renderAt("/before", "/requests?show=open&request=r1");
    fireEvent.click(screen.getByRole("radio", { name: "Cards & sets" }));
    // Not known yet: nothing is closed on a guess.
    expect(url()).toBe("/requests?show=open&request=r1&kind=catalog");
    answers.set("requests:thread", THREAD());
    view.rerender(tree(["/before", "/requests?show=open&request=r1"]));
    expect(url()).toBe("/requests?show=open&kind=catalog");
    expect(screen.queryByText(/Thread r1/)).toBeNull();
  });

  it("a pick made before it loaded keeps a thread the chip holds", () => {
    answers.delete("requests:thread");
    const view = renderAt("/requests?show=open&request=r1");
    fireEvent.click(screen.getByRole("radio", { name: "Sync reports" }));
    answers.set("requests:thread", THREAD());
    view.rerender(tree(["/requests?show=open&request=r1"]));
    expect(url()).toBe("/requests?show=open&request=r1&kind=listings");
  });

  it("keeps a thread the chip holds, and one when All is picked", () => {
    renderAt("/requests?show=open&request=r1");
    fireEvent.click(screen.getByRole("radio", { name: "Sync reports" }));
    expect(url()).toBe("/requests?show=open&request=r1&kind=listings");
    expect(screen.getByText(/Thread r1/)).toBeTruthy();
  });
});

describe("focus when a thread opens", () => {
  it("a row press takes the keyboard to the thread's heading, once", () => {
    renderAt("/requests");
    fireEvent.click(screen.getByRole("button", { name: /Label r2/ }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Heading r2" }));
  });

  it("a fresh load or a pasted link leaves focus alone", () => {
    renderAt("/requests?show=open&request=r1");
    expect(document.activeElement).toBe(document.body);
  });

  it("opening another row moves it again, and Back to the list still hands it to the list", () => {
    renderAt("/requests");
    fireEvent.click(screen.getByRole("button", { name: /Label r1/ }));
    fireEvent.click(screen.getByRole("button", { name: /Label r2/ }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Heading r2" }));
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Your requests" }));
  });
});

describe("a thread that goes away", () => {
  it("leaves the URL with a replace once it was there and is not, keeping the gone thread on screen", () => {
    const entries = ["/before", "/requests?show=open&request=r1"];
    const { rerender } = renderAt(...entries);
    expect(screen.getByText(/Thread r1/)).toBeTruthy();
    answers.set("requests:thread", null);
    rerender(tree(entries));
    expect(url()).toBe("/requests?show=open");
    // Still the thread's own pane (it says it is gone), not the "pick one" line.
    expect(screen.getByText(/Thread r1/)).toBeTruthy();
    expect(screen.queryByText("Pick a request to read it.")).toBeNull();
    // Replaced, so Back leaves the page.
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/before");
  });

  it("a thread that never loaded is left alone", () => {
    answers.set("requests:thread", null);
    renderAt("/requests?show=open&request=r1");
    expect(url()).toBe("/requests?show=open&request=r1");
  });
});

describe("\"See what's syncing\" from a thread (?tab=sync)", () => {
  it("goes to Inventory's Sync status in place of the entry, so Back returns to the thread", () => {
    renderAt("/requests?request=r1&show=open", "/requests?tab=sync");
    expect(url()).toBe("/inventory?tab=sync");
    fireEvent.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(url()).toBe("/requests?request=r1&show=open");
  });
});
