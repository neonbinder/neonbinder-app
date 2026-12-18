/**
 * NEO-764 — the buyer's scan page: logged out, read-only, one not-found for
 * every dead end, `noindex` while open, and nothing on it a buyer's link
 * should not carry.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { formatScanTime } from "@/lib/shipping/tracking-status";

const queries = vi.hoisted(() => ({
  scanPage: undefined as unknown,
  /** Every `scanPage` call's args, `"skip"` included. */
  scanPageArgs: [] as unknown[],
  /** NEO-800 — what `packingList` answers, and every call's args (`"skip"` included). */
  packing: undefined as unknown,
  packingArgs: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    const name = String((ref as { _name?: string })?._name ?? ref);
    if (name.includes("scanPage")) {
      queries.scanPageArgs.push(args);
      return args === "skip" ? undefined : queries.scanPage;
    }
    if (name.includes("packingList")) {
      queries.packingArgs.push(args);
      return args === "skip" ? undefined : queries.packing;
    }
    return undefined;
  },
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    publicTracking: { scanPage: "publicTracking:scanPage", packingList: "publicTracking:packingList" },
    publicProfile: { getPublicProfileByUsername: "publicProfile:getPublicProfileByUsername" },
  },
}));

import BuyerScanPage from "./page";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";

/** The four scans of a real First-Class letter, oldest first, as the query answers them. */
const BOUGHT = Date.UTC(2026, 11, 4, 18, 0);
const BOUGHT_TEXT = new Date(BOUGHT).toLocaleDateString(undefined, { dateStyle: "medium" });

const OUT_FOR_DELIVERY = {
  status: "out_for_delivery",
  purchasedAt: BOUGHT,
  scans: [
    { at: Date.UTC(2026, 8, 1, 15, 0), message: "Origin Processing Cancellation of Postage", city: "MADISON", state: "WI" },
    { at: Date.UTC(2026, 8, 2, 15, 0), message: "Departed USPS Regional Facility", city: "MINNEAPOLIS", state: "MN" },
    { at: Date.UTC(2026, 8, 3, 15, 0), message: "Arrived at USPS Regional Facility", city: "SEATTLE", state: "WA" },
    // A zip rides along only to prove the page cannot show one.
    { at: Date.UTC(2026, 8, 4, 15, 0), message: "Delivery", city: "OLYMPIA", state: "WA", zip: "98501" },
  ],
};

/** The envelope's "Label bought <date>" line (the rail's first stop reads "Label bought" too). */
function labelBought() {
  return screen.getByText((_, el) => el?.tagName === "P" && /^Label bought .+\d{4}$/.test(el.textContent ?? ""));
}

/** Every scan, newest first: the page keeps one list per day, each named "USPS scans, <day>". */
function scanItems() {
  return screen.getAllByRole("list", { name: /^USPS scans/ }).flatMap((list) => within(list).getAllByRole("listitem"));
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/track/:token" element={<BuyerScanPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  queries.scanPage = undefined;
  queries.scanPageArgs = [];
  queries.packing = undefined;
  queries.packingArgs = [];
});

afterEach(() => {
  cleanup();
  document.head.querySelectorAll('meta[name="robots"]').forEach((m) => m.remove());
});

describe("a letter with scans", () => {
  beforeEach(() => {
    queries.scanPage = OUT_FOR_DELIVERY;
  });

  it("shows the heading, the status, every scan with its town, then the expectation", () => {
    const { container } = renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Your cards are in the mail" })).toBeTruthy();
    expect(screen.getByText("Out for delivery — last USPS scan")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Every scan" })).toBeTruthy();
    const items = scanItems();
    expect(items).toHaveLength(4);
    expect(items[0].textContent).toContain("OLYMPIA, WA");
    expect(items[3].textContent).toContain("MADISON, WI");

    const text = container.textContent ?? "";
    const order = ["Status: ", "Every scan", "Heads up: USPS scans letters"].map((s) => text.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("puts a hidden 'Status: ' before the pill, in one paragraph", () => {
    renderAt(`/track/${TOKEN}`);
    const pill = screen.getByText("Out for delivery — last USPS scan");
    expect(pill.parentElement?.tagName).toBe("P");
    expect(pill.parentElement?.textContent).toBe("Status: Out for delivery — last USPS scan");
    expect(pill.previousElementSibling?.className).toContain("sr-only");
    expect(pill.previousElementSibling?.textContent).toBe("Status: ");
  });

  it("starts the history on the newest scan, with its town and time, and has no separate latest-scan line", () => {
    const { container } = renderAt(`/track/${TOKEN}`);
    const newest = OUT_FOR_DELIVERY.scans[3];
    const first = scanItems()[0];
    expect(first.textContent).toContain(formatScanTime(newest.at));
    expect(first.textContent).toContain("Delivery");
    expect(first.textContent).toContain("OLYMPIA, WA");
    expect(container.textContent).not.toContain("Latest scan");
  });

  it("puts the town in its own line under the message", () => {
    renderAt(`/track/${TOKEN}`);
    const first = scanItems()[0];
    const message = within(first).getByText("Delivery");
    expect(message.tagName).toBe("P");
    expect(message.nextElementSibling?.textContent).toBe(", OLYMPIA, WA");
    expect(message.nextElementSibling?.className).toContain("text-ink-3");
  });

  it("shows the clock time in the time column and keeps the whole medium date and time for readers", () => {
    renderAt(`/track/${TOKEN}`);
    const oldest = scanItems()[3];
    const time = oldest.querySelector("time");
    const at = OUT_FOR_DELIVERY.scans[0].at;
    expect(time?.getAttribute("datetime")).toBe(new Date(at).toISOString());
    expect(time?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(time?.firstElementChild?.textContent).toBe(new Date(at).toLocaleTimeString(undefined, { timeStyle: "short" }));
    expect(time?.lastElementChild?.className).toContain("sr-only");
    expect(time?.lastElementChild?.textContent).toBe(formatScanTime(at));
  });

  it("groups the scans under a heading for each day, one list per day", () => {
    renderAt(`/track/${TOKEN}`);
    const days = screen.getAllByRole("heading", { level: 3 });
    expect(days).toHaveLength(4);
    expect(days[0].textContent).toBe(
      new Date(OUT_FOR_DELIVERY.scans[3].at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }),
    );
    const lists = screen.getAllByRole("list", { name: /^USPS scans/ });
    expect(lists).toHaveLength(4);
    lists.forEach((list) => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
  });

  it("puts scans from one day under one heading, newest first", () => {
    const day = Date.UTC(2026, 8, 5, 15, 0);
    queries.scanPage = {
      ...OUT_FOR_DELIVERY,
      scans: [
        { at: day, message: "Arrived at Facility", city: "MADISON", state: "WI" },
        { at: day + 60_000, message: "Departed Facility", city: "MADISON", state: "WI" },
      ],
    };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(1);
    const items = scanItems();
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("Departed Facility");
    expect(items[1].textContent).toContain("Arrived at Facility");
  });

  it("lights the newest scan's dot and no other", () => {
    renderAt(`/track/${TOKEN}`);
    const dots = scanItems().map((li) => li.querySelector("span[aria-hidden] > span.rounded-full:last-child"));
    expect(dots[0]?.className).toContain("bg-neon-green-text");
    dots.slice(1).forEach((dot) => expect(dot?.className).not.toContain("bg-neon-green-text"));
  });

  it("closes with the heads-up that the last scan is out for delivery", () => {
    renderAt(`/track/${TOKEN}`);
    expect(
      screen.getByText(/Heads up: USPS scans letters in their sorting machines, not at your mailbox\./).textContent,
    ).toBe(
      "Heads up: USPS scans letters in their sorting machines, not at your mailbox. Once your post office marks it out for delivery, that's the last scan you'll get. Go check the mailbox!",
    );
  });

  it("glosses the postmark, which USPS words like a void", () => {
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText(/cancellation of postage \(postmarked/i)).toBeTruthy();
  });

  it("reads newest first whatever order the scans arrive in", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, scans: [...OUT_FOR_DELIVERY.scans].reverse() };
    renderAt(`/track/${TOKEN}`);
    const items = scanItems();
    expect(items[0].textContent).toContain("OLYMPIA, WA");
    expect(items[3].textContent).toContain("MADISON, WI");
  });

  it("never shows a zip, and asks only the one question, by token", () => {
    const { container } = renderAt(`/track/${TOKEN}`);
    expect(container.textContent).not.toContain("98501");
    expect(queries.scanPageArgs).toEqual([{ token: TOKEN }]);
  });

  it("carries no Check button, name, address, tracking number, cost or weight", () => {
    renderAt(`/track/${TOKEN}`);
    // NEO-800: the one button is the order box's own.
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Show my cards"]);
    expect(screen.queryByRole("button", { name: /check/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$\d|\boz\b|tracking number/i);
  });

  it("keeps the page out of search engines", () => {
    renderAt(`/track/${TOKEN}`);
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex");
  });
});

describe("which envelope this is", () => {
  const LOGO = "https://storage.example/logo.png";

  it("shows the store's logo, its name and the day the label was bought, under the heading", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards", photoUrl: LOGO } };
    const { container } = renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("Diamond Cards")).toBeTruthy();
    const logo = container.querySelector("img");
    expect(logo?.getAttribute("src")).toBe(LOGO);
    expect(logo?.getAttribute("alt")).toBe("");
    expect(logo?.className).toContain("rounded-full");
    const bought = labelBought();
    expect(bought.textContent).toBe(`Label bought ${BOUGHT_TEXT}`);
    expect(bought.querySelector("time")?.getAttribute("datetime")).toBe(new Date(BOUGHT).toISOString());
    const text = container.textContent ?? "";
    const order = ["Your cards are in the mail", "Diamond Cards", "Label bought", "Status: "].map((x) => text.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("shows no time of day, and the heading level is unchanged", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards" } };
    renderAt(`/track/${TOKEN}`);
    expect(labelBought().textContent).not.toMatch(/\d:\d\d/);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("with no logo, draws the store's initial in a circle, hidden from readers", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "diamond cards" } };
    const { container } = renderAt(`/track/${TOKEN}`);
    expect(container.querySelector("img")).toBeNull();
    const initial = screen.getByText("D");
    expect(initial.getAttribute("aria-hidden")).toBe("true");
    expect(initial.className).toContain("rounded-full");
    expect(screen.getByText("diamond cards")).toBeTruthy();
  });

  it("tells a screen reader who sent it, before the store name", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards" } };
    renderAt(`/track/${TOKEN}`);
    const hint = screen.getByText("Sent by");
    expect(hint.className).toContain("sr-only");
    expect(hint.nextElementSibling?.textContent).toBe("Diamond Cards");
    expect(hint.closest("p")?.textContent).toContain("Sent by Diamond Cards");
  });

  it("takes the initial as one whole character, never half a surrogate pair", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "\u{1F3C6} Trophy Cards" } };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("\u{1F3C6}").getAttribute("aria-hidden")).toBe("true");
  });

  it("swaps a logo that fails to load for the initial circle", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "diamond cards", photoUrl: LOGO } };
    const { container } = renderAt(`/track/${TOKEN}`);
    const logo = container.querySelector("img");
    expect(logo).not.toBeNull();
    fireEvent.error(logo!);
    expect(container.querySelector("img")).toBeNull();
    const initial = screen.getByText("D");
    expect(initial.getAttribute("aria-hidden")).toBe("true");
    expect(initial.className).toContain("rounded-full");
    expect(screen.getByText("diamond cards")).toBeTruthy();
  });

  it("with no seller, shows only the date", () => {
    queries.scanPage = OUT_FOR_DELIVERY;
    const { container } = renderAt(`/track/${TOKEN}`);
    expect(labelBought().textContent).toBe(`Label bought ${BOUGHT_TEXT}`);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("Sent by")).toBeNull();
  });

  it("is not a link: the page keeps its two header links", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards", photoUrl: LOGO } };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it.each([
    ["on a problem", { status: "failure", scans: [] }],
    ["with no scans yet", { status: "pre_transit", scans: [] }],
  ])("shows on every tone, %s", (_n, page) => {
    queries.scanPage = { purchasedAt: BOUGHT, seller: { name: "Diamond Cards" }, ...page };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("Diamond Cards")).toBeTruthy();
    expect(labelBought().textContent).toBe(`Label bought ${BOUGHT_TEXT}`);
  });
});

describe("a letter with no scans yet", () => {
  it("says so in one line that never mentions a Check button, and still sets the expectation", () => {
    queries.scanPage = { status: "pre_transit", purchasedAt: BOUGHT, scans: [] };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("Label printed — no scans yet")).toBeTruthy();
    expect(
      screen.getByText("No scans yet. USPS usually scans a letter within a day or two of mailing. Check back tomorrow!"),
    ).toBeTruthy();
    expect(screen.queryByText(/hit check/i)).toBeNull();
    expect(screen.queryByRole("list", { name: /^USPS scans/ })).toBeNull();
    expect(screen.queryByText(/Latest scan:/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Every scan" })).toBeNull();
    expect(screen.getByText(/Heads up: USPS scans letters/)).toBeTruthy();
  });

  it("reads the status note a step brighter than the general heads-up", () => {
    queries.scanPage = { status: "pre_transit", purchasedAt: BOUGHT, scans: [] };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText(/^No scans yet\./).className).toContain("text-ink-2");
    expect(screen.getByText(/Heads up: USPS scans letters/).className).toContain("text-ink-2");
  });

  it("copes with no status at all", () => {
    queries.scanPage = { purchasedAt: BOUGHT, scans: [] };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Your cards are in the mail" })).toBeTruthy();
    expect(screen.getByText("Label printed — no scans yet")).toBeTruthy();
  });
});

describe("a letter with a problem", () => {
  it.each(["failure", "error", "cancelled"])("tells a buyer to ask the seller on %s, and drops the lines that do not fit", (status) => {
    queries.scanPage = { status, purchasedAt: BOUGHT, scans: [] };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Your envelope hit a snag" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Your cards are in the mail" })).toBeNull();
    expect(screen.getByText("Problem — ask your seller")).toBeTruthy();
    expect(screen.queryByText(/check usps/i)).toBeNull();
    expect(screen.queryByText(/No scans yet\./)).toBeNull();
    expect(screen.queryByText(/Heads up:/)).toBeNull();
  });

  it("still shows the scans it has, without the heads-up", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, status: "failure" };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getAllByRole("list", { name: /^USPS scans/ })).toHaveLength(4);
    expect(screen.queryByText(/Heads up:/)).toBeNull();
  });

  it("leaves out the heads-up for a returned letter too", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, status: "return_to_sender" };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("Returned to sender")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Your envelope hit a snag" })).toBeTruthy();
    expect(screen.queryByText(/Heads up:/)).toBeNull();
  });
});

describe("the progress rail", () => {
  const stops = () => within(screen.getByRole("list", { name: "Delivery progress" })).getAllByRole("listitem");

  it("has the four stops in order, each saying where it stands", () => {
    queries.scanPage = OUT_FOR_DELIVERY;
    renderAt(`/track/${TOKEN}`);
    expect(stops().map((li) => li.textContent)).toEqual([
      "Label bought, done",
      "Postmarked, done",
      "Moving through USPS, done",
      "Out for delivery, current",
    ]);
    expect(stops().map((li) => li.getAttribute("aria-current"))).toEqual([null, null, null, "step"]);
  });

  it("stops at the first stop for a label with no scans", () => {
    queries.scanPage = { status: "pre_transit", purchasedAt: BOUGHT, scans: [] };
    renderAt(`/track/${TOKEN}`);
    expect(stops().map((li) => li.textContent)).toEqual([
      "Label bought, current",
      "Postmarked, not yet",
      "Moving through USPS, not yet",
      "Out for delivery, not yet",
    ]);
  });

  it("is at the postmark after one scan and moving after an in-transit status", () => {
    queries.scanPage = { status: "pre_transit", purchasedAt: BOUGHT, scans: OUT_FOR_DELIVERY.scans.slice(0, 1) };
    const { unmount } = renderAt(`/track/${TOKEN}`);
    expect(stops()[1].getAttribute("aria-current")).toBe("step");
    unmount();
    queries.scanPage = { status: "in_transit", purchasedAt: BOUGHT, scans: OUT_FOR_DELIVERY.scans.slice(0, 1) };
    renderAt(`/track/${TOKEN}`);
    expect(stops()[2].getAttribute("aria-current")).toBe("step");
  });

  it("paints a problem in the status pill's warn yellow at the current stop only", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, status: "return_to_sender" };
    renderAt(`/track/${TOKEN}`);
    const markers = stops().map((li) => li.querySelector("span[aria-hidden]:not(.absolute)"));
    expect(markers[2]?.innerHTML).toContain("bg-neon-yellow");
    expect(markers[1]?.innerHTML).not.toContain("bg-neon-yellow");
    expect(markers[1]?.innerHTML).toContain("bg-neon-green");
  });
});

describe("the envelope", () => {
  it("has the postmark of the first scan once there is one, hidden from readers", () => {
    queries.scanPage = OUT_FOR_DELIVERY;
    const { container } = renderAt(`/track/${TOKEN}`);
    const postmark = container.querySelector("svg[viewBox='0 0 170 100']");
    expect(postmark).not.toBeNull();
    expect(postmark?.textContent).toContain("MADISON, WI");
    const first = new Date(OUT_FOR_DELIVERY.scans[0].at);
    expect(postmark?.textContent).toContain(
      first.toLocaleDateString(undefined, { month: "short", day: "numeric" }).toUpperCase(),
    );
  });

  it("has no postmark before the first scan", () => {
    queries.scanPage = { status: "pre_transit", purchasedAt: BOUGHT, scans: [] };
    const { container } = renderAt(`/track/${TOKEN}`);
    expect(container.querySelector("svg[viewBox='0 0 170 100']")).toBeNull();
  });

  it("draws no address: only 'Your cards', hidden from readers", () => {
    queries.scanPage = OUT_FOR_DELIVERY;
    renderAt(`/track/${TOKEN}`);
    const note = screen.getByText("Your cards");
    expect(note.closest("[aria-hidden='true']")).not.toBeNull();
  });
});

describe("the status announcement", () => {
  it("stays silent on first load, then says the new status when it changes", () => {
    queries.scanPage = { status: "in_transit", purchasedAt: BOUGHT, scans: OUT_FOR_DELIVERY.scans.slice(0, 2) };
    const { rerender } = renderAt(`/track/${TOKEN}`);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");

    queries.scanPage = OUT_FOR_DELIVERY;
    act(() => {
      rerender(
        <MemoryRouter initialEntries={[`/track/${TOKEN}`]}>
          <Routes>
            <Route path="/track/:token" element={<BuyerScanPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(screen.getByRole("status").textContent).toBe("Out for delivery — last USPS scan");
  });

  it("stays silent when a scan lands without the status changing", () => {
    queries.scanPage = { status: "in_transit", purchasedAt: BOUGHT, scans: OUT_FOR_DELIVERY.scans.slice(0, 2) };
    const { rerender } = renderAt(`/track/${TOKEN}`);
    queries.scanPage = { status: "in_transit", purchasedAt: BOUGHT, scans: OUT_FOR_DELIVERY.scans.slice(0, 3) };
    act(() => {
      rerender(
        <MemoryRouter initialEntries={[`/track/${TOKEN}`]}>
          <Routes>
            <Route path="/track/:token" element={<BuyerScanPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("loading", () => {
  it("shows a spinner with a name, not the not-found screen", () => {
    queries.scanPage = undefined;
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    expect(screen.queryByRole("heading", { name: "Nothing to see here" })).toBeNull();
  });
});

describe("a link that goes nowhere", () => {
  it("shows the not-found screen for a token nobody holds", () => {
    queries.scanPage = null;
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { name: "Can't find that envelope" })).toBeTruthy();
    expect(screen.getByText("This link isn't quite right. Ask your seller to send it again.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to NeonBinder" })).toBeTruthy();
  });

  it.each([
    ["too short", "AbCdEfGhIjKlMnOpQrStU"],
    ["too long", "AbCdEfGhIjKlMnOpQrStUvW"],
    ["a dot", "AbCdEfGhIjKlMnOpQrSt.v"],
    ["a plus", "AbCdEfGhIjKlMnOpQrSt+v"],
  ])("shows the not-found screen for a token that is %s, without asking the server", (_why, bad) => {
    queries.scanPage = OUT_FOR_DELIVERY;
    renderAt(`/track/${bad}`);
    expect(screen.getByRole("heading", { name: "Can't find that envelope" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: /^USPS scans/ })).toBeNull();
    expect(queries.scanPageArgs.every((a) => a === "skip")).toBe(true);
  });

  it("names the tab for the missing envelope, in the Shell's format", () => {
    queries.scanPage = null;
    renderAt(`/track/${TOKEN}`);
    expect(document.title).toBe("Can't find that envelope · NeonBinder");
  });

  it("is kept out of search engines too", () => {
    queries.scanPage = null;
    renderAt(`/track/${TOKEN}`);
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex");
  });
});

/**
 * NEO-800 — the packing list: an order number in a box (or in `?order=`) shows
 * that order's cards. One miss message for every miss; Back steps back to the
 * bare page.
 */
describe("the packing list", () => {
  const CARD_LINE = {
    quantity: 2,
    card: {
      season: "2024",
      setName: "Topps Chrome",
      cardNumber: "13",
      players: [{ name: "Elly De La Cruz" }],
      variant: { level: "insert", kind: "parallel", name: "Gold Refractor", insertName: null },
    },
    photo: { thumbUrl: "https://storage.example/thumb.jpg", imageUrl: "https://storage.example/full.jpg" },
  };
  const LISTED_LINE = { quantity: 1, listed: { year: "2021", setName: "Score", players: "Justin Fields", cardNo: "TB2", variant: "Insert", variantName: "1991 Throwback" } };
  const BARE_LINE = { quantity: 3 };
  const ANSWER = { orderNo: "1234", lines: [CARD_LINE, LISTED_LINE, BARE_LINE], more: 0 };

  /** Shows where the router is, and steps back, so a test can watch the history. */
  function Where() {
    const location = useLocation();
    const navigate = useNavigate();
    return (
      <>
        <output aria-label="location">{location.pathname + location.search}</output>
        <button type="button" onClick={() => void navigate(-1)}>
          history back
        </button>
      </>
    );
  }

  function renderWithHistory(path: string) {
    return render(
      <MemoryRouter initialEntries={[`/track/${TOKEN}`, path]} initialIndex={1}>
        <Where />
        <Routes>
          <Route path="/track/:token" element={<BuyerScanPage />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  const box = () => screen.getByRole("textbox", { name: "Order number" }) as HTMLInputElement;

  beforeEach(() => {
    queries.scanPage = OUT_FOR_DELIVERY;
  });

  it("shows the box and its button, and asks nothing until an order is named", () => {
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 2, name: "What's in your envelope" })).toBeTruthy();
    expect(box().value).toBe("");
    expect(screen.getByRole("button", { name: "Show my cards" })).toBeTruthy();
    expect(queries.packingArgs.every((a) => a === "skip")).toBe(true);
  });

  it("asks on submit, never per keystroke, with the token and the order as typed", () => {
    queries.packing = ANSWER;
    renderAt(`/track/${TOKEN}`);
    fireEvent.change(box(), { target: { value: "12" } });
    fireEvent.change(box(), { target: { value: "#1234" } });
    expect(queries.packingArgs.every((a) => a === "skip")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show my cards" }));
    expect(queries.packingArgs.at(-1)).toEqual({ token: TOKEN, order: "1234" });
    expect(box().value).toBe("1234");
  });

  it("opens the list from ?order= with the box filled in", () => {
    queries.packing = ANSWER;
    renderAt(`/track/${TOKEN}?order=1234`);
    expect(box().value).toBe("1234");
    expect(queries.packingArgs.at(-1)).toEqual({ token: TOKEN, order: "1234" });
    expect(screen.getByRole("heading", { level: 3, name: "Order 1234" })).toBeTruthy();
  });

  it("pushes the order into the URL, so Back returns to the bare page", () => {
    queries.packing = ANSWER;
    renderWithHistory(`/track/${TOKEN}`);
    fireEvent.change(box(), { target: { value: "1234" } });
    fireEvent.submit(box().closest("form")!);
    expect(screen.getByLabelText("location").textContent).toBe(`/track/${TOKEN}?order=1234`);
    fireEvent.click(screen.getByRole("button", { name: "history back" }));
    expect(screen.getByLabelText("location").textContent).toBe(`/track/${TOKEN}`);
    expect(box().value).toBe("");
  });

  it("lists each line's card: the set, the number, the players and the copies going", () => {
    queries.packing = ANSWER;
    renderAt(`/track/${TOKEN}?order=1234`);
    const items = within(screen.getByRole("list", { name: "" })).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Elly De La Cruz");
    expect(items[0].textContent).toContain("2024 Topps Chrome Gold Refractor");
    expect(items[0].textContent).toContain("#13");
    expect(items[0].textContent).toContain("Quantity: 2");
    // The seller's photo of the copy sold stands in for the drawn card.
    expect(items[0].querySelector("img")?.getAttribute("src")).toBe("https://storage.example/thumb.jpg");
    // A line NB has no card for is worded from the sale, through the Pick List's own rule.
    expect(items[1].textContent).toContain("2021 Score 1991 Throwback #TB2 · Justin Fields");
    // A line with nothing to say shows its count beside the drawn card.
    expect(items[2].textContent).toContain("An item from this order");
    expect(items[2].textContent).toContain("Quantity: 3");
    // A line NB has no card for is never called a card: the count says items.
    expect(screen.getByText("6 items")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start your own binder" })).toBeTruthy();
  });

  it("shows no price, however the order was priced", () => {
    queries.packing = ANSWER;
    renderAt(`/track/${TOKEN}?order=1234`);
    expect(document.body.textContent).not.toMatch(/\$\d/);
  });

  it("says how many more items are not shown, always as items, and leaves the count off", () => {
    queries.packing = { ...ANSWER, lines: [CARD_LINE], more: 4 };
    renderAt(`/track/${TOKEN}?order=1234`);
    expect(screen.getByText("4 more items in this order aren't shown here.")).toBeTruthy();
    expect(screen.queryByText(/^\d+ (cards?|items?)$/)).toBeNull();
  });

  it("counts cards when every line is a card, and items when any line is not (the Pick List's sectionCount)", () => {
    queries.packing = { orderNo: "1234", lines: [CARD_LINE, { ...CARD_LINE, quantity: 1 }], more: 0 };
    renderAt(`/track/${TOKEN}?order=1234`);
    expect(screen.getByText("3 cards")).toBeTruthy();
    expect(screen.getByText("Order 1234: 3 cards.")).toBeTruthy();
  });

  it("says one item, not one cards, for a single unmatched copy", () => {
    queries.packing = { orderNo: "1234", lines: [{ quantity: 1 }], more: 0 };
    renderAt(`/track/${TOKEN}?order=1234`);
    expect(screen.getByText("1 item")).toBeTruthy();
    expect(screen.getByText("Order 1234: 1 item.")).toBeTruthy();
  });

  it("answers every miss with the one message, which never says whether the order exists", () => {
    queries.packing = null;
    renderAt(`/track/${TOKEN}?order=9999`);
    const miss = screen.getByText("We can't find that order number. Check it and try again.");
    expect(miss).toBeTruthy();
    expect(miss.textContent).not.toMatch(/exist|not on|another|wrong label|someone/i);
    expect(screen.queryByRole("list", { name: "" })).toBeNull();
  });

  it("keeps the scans when the order is missed", () => {
    queries.packing = null;
    renderAt(`/track/${TOKEN}?order=9999`);
    expect(screen.getByRole("heading", { level: 1, name: "Your cards are in the mail" })).toBeTruthy();
    expect(scanItems()).toHaveLength(4);
  });

  it("asks for a number rather than asking the server with nothing", () => {
    renderAt(`/track/${TOKEN}`);
    fireEvent.click(screen.getByRole("button", { name: "Show my cards" }));
    expect(screen.getByText("Type your order number to see your cards.")).toBeTruthy();
    expect(queries.packingArgs.every((a) => a === "skip")).toBe(true);
  });

  it("names the box with a real label, still called Order number", () => {
    renderAt(`/track/${TOKEN}`);
    const label = screen.getByText("Order number", { selector: "label" }) as HTMLLabelElement;
    expect(label.htmlFor).toBe(box().id);
    expect(box().id).not.toBe("");
    expect(box().hasAttribute("aria-labelledby")).toBe(false);
  });

  it("describes the box by the blank message, and marks it invalid", () => {
    renderAt(`/track/${TOKEN}`);
    expect(box().hasAttribute("aria-invalid")).toBe(false);
    expect(box().hasAttribute("aria-describedby")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Show my cards" }));
    const blank = screen.getByText("Type your order number to see your cards.");
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(box().getAttribute("aria-describedby")).toBe(blank.id);
    expect(blank.closest("form")).toBe(box().closest("form"));
  });

  it("describes the box by the miss message, inside the form, and marks it invalid", () => {
    queries.packing = null;
    renderAt(`/track/${TOKEN}?order=9999`);
    const miss = screen.getByText("We can't find that order number. Check it and try again.");
    expect(miss.getAttribute("role")).toBe("alert");
    expect(miss.closest("form")).toBe(box().closest("form"));
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(box().getAttribute("aria-describedby")).toBe(miss.id);
  });

  it("answers a number over 64 characters with the miss message, not the blank one, and asks nothing", () => {
    renderAt(`/track/${TOKEN}`);
    fireEvent.change(box(), { target: { value: "9".repeat(65) } });
    fireEvent.click(screen.getByRole("button", { name: "Show my cards" }));
    expect(screen.getByText("We can't find that order number. Check it and try again.")).toBeTruthy();
    expect(screen.queryByText("Type your order number to see your cards.")).toBeNull();
    expect(queries.packingArgs.every((a) => a === "skip")).toBe(true);
    // Nothing but a "#" is still blank.
    fireEvent.change(box(), { target: { value: " # " } });
    fireEvent.click(screen.getByRole("button", { name: "Show my cards" }));
    expect(screen.getByText("Type your order number to see your cards.")).toBeTruthy();
    expect(screen.queryByText("We can't find that order number. Check it and try again.")).toBeNull();
  });

  it("re-mounts the miss alert on a repeat submit, so it is read again, with no new history entry", () => {
    queries.packing = null;
    renderWithHistory(`/track/${TOKEN}?order=9999`);
    const first = screen.getByText("We can't find that order number. Check it and try again.");
    fireEvent.submit(box().closest("form")!);
    const second = screen.getByText("We can't find that order number. Check it and try again.");
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
    expect(screen.getByLabelText("location").textContent).toBe(`/track/${TOKEN}?order=9999`);
    fireEvent.click(screen.getByRole("button", { name: "history back" }));
    expect(screen.getByLabelText("location").textContent).toBe(`/track/${TOKEN}`);
  });

  it("reads the summary again on a repeat hit: cleared for a beat, then said again", () => {
    vi.useFakeTimers();
    try {
      queries.packing = ANSWER;
      renderAt(`/track/${TOKEN}?order=1234`);
      const said = "Order 1234: 6 items.";
      expect(screen.getByText(said)).toBeTruthy();
      fireEvent.submit(box().closest("form")!);
      expect(screen.queryByText(said)).toBeNull();
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(screen.getByText(said)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not shown on the not-found screen, which asks nothing", () => {
    queries.scanPage = null;
    renderAt(`/track/${TOKEN}?order=1234`);
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();
  });
});

/**
 * NEO-810 — the same page, opened with an order's own token (the QR sticker in
 * the envelope). The answer then carries `order`.
 */
describe("an order's own link", () => {
  const ORDERED = Date.UTC(2026, 11, 2, 18, 0);
  const SHIPPED = Date.UTC(2026, 11, 3, 18, 0);
  const ORDERED_TEXT = new Date(ORDERED).toLocaleDateString(undefined, { dateStyle: "medium" });
  const SHIPPED_TEXT = new Date(SHIPPED).toLocaleDateString(undefined, { dateStyle: "medium" });
  const LINE = {
    quantity: 2,
    card: {
      season: "2024",
      setName: "Topps Chrome",
      cardNumber: "13",
      players: [{ name: "Elly De La Cruz" }],
      variant: { level: "insert", kind: "parallel", name: "Gold Refractor", insertName: null },
    },
  };
  const order = (over: Record<string, unknown> = {}) => ({
    orderNo: "100245",
    orderDate: ORDERED,
    shipState: "preparing",
    lines: [LINE],
    more: 0,
    ...over,
  });
  const orderPage = (over: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) => ({
    seller: { name: "Diamond Cards" },
    scans: [],
    order: order(over),
    ...rest,
  });

  it("NEO-903: eBay orders shipped together open as one: the heading names every order and every card is listed", () => {
    const other = { ...LINE, quantity: 1, card: { ...LINE.card, cardNumber: "77", players: [{ name: "Corbin Carroll" }] } };
    queries.scanPage = orderPage({ shipState: "shipped", lines: [LINE, other], groupOrderNos: ["100245", "200301"] });
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 2, name: "Orders 100245 and 200301" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: "Order 100245" })).toBeNull();
    expect(screen.getAllByText("Elly De La Cruz").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Corbin Carroll").length).toBeGreaterThan(0);
  });

  it("an order not yet shipped: the store, the order number and day, the cards, and 'Not marked shipped yet', with no label view", () => {
    queries.scanPage = orderPage();
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Your cards from Diamond Cards" })).toBeTruthy();
    expect(screen.getByText("Diamond Cards")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Order 100245" })).toBeTruthy();
    const ordered = screen.getByText(ORDERED_TEXT).closest("time");
    expect(ordered?.getAttribute("datetime")).toBe(new Date(ORDERED).toISOString());
    expect(ordered?.parentElement?.textContent).toBe(`Ordered ${ORDERED_TEXT}`);
    expect(screen.getByText("Not marked shipped yet").parentElement?.textContent).toBe("Shipping: Not marked shipped yet");
    // The cards come with the answer: the lookup box and its query are not used.
    expect(screen.getByRole("heading", { level: 2, name: "What's in your envelope" })).toBeTruthy();
    expect(screen.getAllByText("Elly De La Cruz").length).toBeGreaterThan(0);
    expect(screen.getByText("2 cards")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();
    expect(queries.packingArgs).toEqual([]);
    // No label: no rail, no scans, no label date, no scan note.
    expect(screen.queryByText("Status:")).toBeNull();
    expect(screen.queryByText(/Label bought/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Every scan" })).toBeNull();
    expect(screen.queryByText(/No scans yet/)).toBeNull();
    expect(screen.queryByText(/Heads up: USPS/)).toBeNull();
    expect(screen.queryByRole("link", { name: /^Track with/ })).toBeNull();
  });

  it("a shipped order: the day it shipped, the number, and a carrier link only when the carrier is known", () => {
    queries.scanPage = orderPage({
      shipState: "shipped",
      shippedAt: SHIPPED,
      tracking: { number: "9400111899223197428490", carrier: "usps" },
    });
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Your cards from Diamond Cards" })).toBeTruthy();
    expect(screen.getByText("Shipped").parentElement?.textContent).toBe("Shipping: Shipped");
    expect(screen.getByText("Shipped on")).toBeTruthy();
    expect(screen.getByText(SHIPPED_TEXT).closest("time")?.getAttribute("datetime")).toBe(new Date(SHIPPED).toISOString());
    expect(screen.getByText("Tracking number")).toBeTruthy();
    expect(screen.getByText("9400111899223197428490")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Track with USPS (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe(
      "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("labels the link with the carrier's own name", () => {
    queries.scanPage = orderPage({
      shipState: "shipped",
      tracking: { number: "1Z999AA10123456784", carrier: "ups" },
    });
    renderAt(`/track/${TOKEN}`);
    const link = screen.getByRole("link", { name: "Track with UPS (opens in a new tab)" });
    expect(link.getAttribute("href")).toBe("https://www.ups.com/track?tracknum=1Z999AA10123456784");
  });

  it("a number with no carrier is shown and not linked; no shipped day means no day row", () => {
    queries.scanPage = orderPage({ shipState: "shipped", tracking: { number: "ABC1234567" } });
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("ABC1234567")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Track with/ })).toBeNull();
    expect(screen.queryByText("Shipped on")).toBeNull();
  });

  it("shipped with no tracking says only 'Shipped'", () => {
    queries.scanPage = orderPage({ shipState: "shipped" });
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("Shipped")).toBeTruthy();
    expect(screen.queryByText("Tracking number")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Track with/ })).toBeNull();
  });

  it("a cancelled order says so, and shows no tracking even if the answer carried it", () => {
    queries.scanPage = orderPage({
      shipState: "cancelled",
      tracking: { number: "9400111899223197428490", carrier: "usps" },
    });
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "This order was cancelled" })).toBeTruthy();
    expect(screen.getByText("Cancelled").parentElement?.textContent).toBe("Shipping: Cancelled");
    expect(screen.queryByText("Tracking number")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Track with/ })).toBeNull();
  });

  it("an order on an NB label also shows the label view: status, rail, scans and the label day", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards" }, order: order({ shipState: "shipped" }) };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Your cards from Diamond Cards" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Order 100245" })).toBeTruthy();
    expect(screen.getByText("Out for delivery — last USPS scan")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Every scan" })).toBeTruthy();
    expect(scanItems()).toHaveLength(4);
    expect(labelBought().textContent).toBe(`Label bought ${BOUGHT_TEXT}`);
    expect(screen.getAllByText("Elly De La Cruz").length).toBeGreaterThan(0);
  });

  it("an order's heading is about what came in the envelope; without a store name it says so plainly", () => {
    queries.scanPage = orderPage({}, { seller: undefined });
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Here's what came in your envelope" })).toBeTruthy();
  });

  it("an order's tab is 'Your order'; a label's stays 'Mail tracking'", () => {
    queries.scanPage = orderPage();
    renderAt(`/track/${TOKEN}`);
    expect(document.title).toBe("Your order · NeonBinder");
    cleanup();
    queries.scanPage = OUT_FOR_DELIVERY;
    renderAt(`/track/${TOKEN}`);
    expect(document.title).toBe("Mail tracking · NeonBinder");
  });

  it("on a label the status and rail sit under the envelope, ahead of the order card", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards" }, order: order({ shipState: "shipped" }) };
    const { container } = renderAt(`/track/${TOKEN}`);
    const text = container.textContent ?? "";
    const at = ["Label bought", "Status: ", "Order 100245"].map((x) => text.indexOf(x));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("a cancelled order on a label keeps the label's postmark and day off the envelope", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards" }, order: order({ shipState: "cancelled" }) };
    renderAt(`/track/${TOKEN}`);
    expect(screen.queryByText(/Label bought/)).toBeNull();
    expect(screen.queryByText(/MINNEAPOLIS|MADISON/i)).toBeNull();
  });

  it("a cancelled order on a label shows no label view, rail or scans, whatever the label says", () => {
    queries.scanPage = { ...OUT_FOR_DELIVERY, seller: { name: "Diamond Cards" }, order: order({ shipState: "cancelled" }) };
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "This order was cancelled" })).toBeTruthy();
    expect(screen.getByText("Cancelled").parentElement?.textContent).toBe("Shipping: Cancelled");
    expect(screen.queryByText("Status:")).toBeNull();
    expect(screen.queryByText("Out for delivery — last USPS scan")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Every scan" })).toBeNull();
    expect(screen.queryByText(/Heads up: USPS/)).toBeNull();
    expect(screen.queryByText(/No scans yet/)).toBeNull();
  });

  it("announces the shipping state beside the label status when the order is on a label", () => {
    const at = (page: unknown) => {
      queries.scanPage = page;
      return (
        <MemoryRouter initialEntries={[`/track/${TOKEN}`]}>
          <Routes>
            <Route path="/track/:token" element={<BuyerScanPage />} />
          </Routes>
        </MemoryRouter>
      );
    };
    const { rerender } = render(at({ ...OUT_FOR_DELIVERY, status: "in_transit", order: order() }));
    expect(screen.getByRole("status").textContent).toBe("");
    rerender(at({ ...OUT_FOR_DELIVERY, order: order({ shipState: "shipped" }) }));
    expect(screen.getByRole("status").textContent).toBe("Out for delivery — last USPS scan. Shipped");
  });

  it("a label token has no order card and still asks the lookup box", () => {
    queries.scanPage = OUT_FOR_DELIVERY;
    renderAt(`/track/${TOKEN}`);
    expect(screen.queryByText("Not marked shipped yet")).toBeNull();
    expect(screen.queryByRole("heading", { name: /^Order \d/ })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Order number" })).toBeTruthy();
  });

  it("an order with more lines than it shows says how many are not shown", () => {
    queries.scanPage = orderPage({ more: 3 });
    renderAt(`/track/${TOKEN}`);
    expect(screen.getByText("3 more items in this order aren't shown here.")).toBeTruthy();
  });

  it("announces a change of shipping state while the page is open, and is silent on first load", () => {
    queries.scanPage = orderPage();
    const ui = (
      <MemoryRouter initialEntries={[`/track/${TOKEN}`]}>
        <Routes>
          <Route path="/track/:token" element={<BuyerScanPage />} />
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(ui);
    expect(screen.getByRole("status").textContent).toBe("");
    queries.scanPage = orderPage({ shipState: "shipped" });
    rerender(
      <MemoryRouter initialEntries={[`/track/${TOKEN}`]}>
        <Routes>
          <Route path="/track/:token" element={<BuyerScanPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole("status").textContent).toBe("Shipped");
  });
});
