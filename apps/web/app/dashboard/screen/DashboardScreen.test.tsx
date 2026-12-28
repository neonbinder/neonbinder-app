/**
 * NEO-464 — the dashboard is ONE screen (Jason, 2026-11-10): every section
 * draws only when the data has something for it, and the one ordering rule
 * is data-driven (an order waiting to ship leads; otherwise the boards do).
 * Drawn on the demo's fake collector, who has every section, then with parts
 * of that data taken away.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindersOf, getDashboard, type DashboardData } from "../fake-data";
import DashboardScreen, { summary } from "./DashboardScreen";
import { priceWords } from "./NewListings";
import { HELD_PREVIEW, syncFrame } from "./SyncStatus";
import type { ShelfBinder } from "./shelf-model";
import { boxLabel, spineCssWidth, STARTER_ROOM_NARROW } from "./Shelf";
import { NEED_CHIPS } from "./Boards";
import { hopperShows, intakeCountParts, runTells } from "./Hopper";
import { sortedLabel } from "./stats";
import { pickListHref } from "./ToDo";

/** An element's text as drawn: the reader-only words left out. */
function drawnText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const sr of copy.querySelectorAll(".sr-only")) sr.remove();
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}
/** An element's text as a reader hears it: the hidden decoration left out. */
function heardText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) hidden.remove();
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}
/** A `getByText` matcher for the line drawn as `text`. */
const drawn = (text: string) => (_: string, el: Element | null) => el?.tagName === "P" && drawnText(el) === text;

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={["/demo"]}>{children}</MemoryRouter>;
}

function draw(data: DashboardData) {
  return render(<DashboardScreen data={data} />, { wrapper });
}

const heading = (name: string) => screen.queryByRole("heading", { name, level: 2 });

/** True when `a` comes before `b` in the document. */
function before(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

const NO_INTAKE: DashboardData["intake"] = {
  total: 0,
  needsYou: 0,
  unidentified: 0,
  uploads: [],
  sortedThisWeek: 0,
  sortedToday: 0,
};

describe("DashboardScreen: one screen, sections by data", () => {
  it("a collector with a bit of everything sees every section", () => {
    draw(getDashboard());
    for (const name of [
      "Out the Door",
      "In the Hopper",
      "Needs a Look",
      "On the Bubble",
      "Sync status",
      "Your binders and boxes",
      "Could fit your smart binders",
      "The Chase",
      "Fresh Pulls",
      "New Listings",
      "Binders Filling Up",
      "Odds and Ends",
      "New on NeonBinder",
    ]) {
      expect(heading(name), name).not.toBeNull();
    }
  });

  it("an order waiting to ship leads, the boards follow", () => {
    draw(getDashboard());
    expect(before(heading("Out the Door")!, heading("On the Bubble")!)).toBe(true);
  });

  it("nothing waiting to ship: the boards lead, and the all-shipped tile follows them", () => {
    draw({ ...getDashboard(), sales: { unshipped: [] } });
    const shipped = screen.getByText("All shipped. Nice!");
    expect(before(heading("On the Bubble")!, shipped)).toBe(true);
  });

  it("an account that does not sell has no sales section at all, but its boxes still need a look", () => {
    // The demo store keeps no box off the marketplaces, so the account here brings its own.
    draw({ ...getDashboard(), sales: null, unlistedBoxes: [{ id: "box-show", name: "Show box", unlisted: 5 }] });
    expect(heading("Out the Door")).toBeNull();
    expect(screen.queryByText("All shipped. Nice!")).toBeNull();
    const look = screen.getByRole("region", { name: "Needs a Look" });
    expect(within(look).getByText("5 boxed cards not listed yet")).toBeTruthy();
    expect(screen.queryByText(/to ship\./)).toBeNull();
  });

  it("no data for a section draws no section: no scans, no boxes, no sales", () => {
    draw({ ...getDashboard(), sales: null, intake: NO_INTAKE, unlistedBoxes: [] });
    for (const name of ["Out the Door", "In the Hopper", "Needs a Look"]) {
      expect(heading(name), name).toBeNull();
    }
    expect(heading("Your binders and boxes")).not.toBeNull();
    // The trade pile still fills Odds and Ends.
    expect(heading("Odds and Ends")).not.toBeNull();
  });
});

describe("NEO-982: Needs a Look is its own full-width section", () => {
  const BOX = { unlistedBoxes: [{ id: "box-show", name: "Show box", unlisted: 5 }] };
  const look = () => screen.queryByRole("region", { name: "Needs a Look" });
  const zero = { cents: 0, orders: 0, more: false };
  /** Nothing to ship, nothing open and nothing sold or sorted: the boards lead with nothing beside them. */
  const boardsAlone = (): DashboardData => ({
    ...getDashboard(),
    sales: { unshipped: [] },
    intake: NO_INTAKE,
    salesTotals: { today: zero, week: zero },
    unlistedBoxes: [],
  });

  it("comes first after the greeting, outside the top band", () => {
    const { container } = draw(getDashboard());
    expect(container.querySelector("header")!.nextElementSibling).toBe(look());
    expect(before(look()!, heading("Sync status")!)).toBe(true);
    for (const name of ["Out the Door", "In the Hopper"]) {
      const band = screen.getByRole("region", { name }).parentElement!.parentElement!;
      expect(band.contains(look()), name).toBe(false);
    }
  });

  it("draws nothing when there is nothing to look at", () => {
    const { container } = draw(boardsAlone());
    expect(look()).toBeNull();
    expect(container.querySelector("header")!.nextElementSibling?.getAttribute("aria-labelledby")).toBe("cb-sync-heading");
  });

  it("with only Needs a Look to show, the band is the same as without it: no side column", () => {
    const bandClass = () => screen.getByRole("region", { name: "On the Bubble" }).parentElement!.parentElement!.className;
    const { rerender } = draw(boardsAlone());
    const without = bandClass();
    expect(without).not.toContain("grid-cols");
    rerender(<DashboardScreen data={{ ...boardsAlone(), ...BOX }} />);
    expect(look()).not.toBeNull();
    expect(bandClass()).toBe(without);
  });

  it("New on NeonBinder does not lead while Needs a Look shows", () => {
    const data = getDashboard();
    const plain = bindersOf(data).filter((b) => !b.checklist);
    draw({ ...data, ...BOX, binders: plain, sales: null, intake: NO_INTAKE, building: [], syncStatus: null });
    expect(look()).not.toBeNull();
    expect(before(heading("Your binders and boxes")!, heading("New on NeonBinder")!)).toBe(true);
  });
});

describe("New on NeonBinder", () => {
  it("shows every collector the newest sets, each opening its checklist; below their own sections when they have some", () => {
    const data = getDashboard();
    draw(data);
    const news = screen.getByRole("region", { name: "New on NeonBinder" });
    const links = within(news).getAllByRole("link");
    expect(links).toHaveLength(data.newSets.length);
    const first = data.newSets[0];
    expect(within(news).getByRole("link", { name: new RegExp(`^${first.label}`) }).getAttribute("href")).toBe(
      `/demo/collection?tab=checklists&set=${encodeURIComponent(first.id)}`,
    );
    expect(before(heading("Odds and Ends")!, heading("New on NeonBinder")!)).toBe(true);
  });

  it("leads, right under the greeting, when nothing else is up top", () => {
    const data = getDashboard();
    // Plain binders only (no checklist to put on a board), nothing being built, nothing to ship or look at.
    const plain = bindersOf(data).filter((b) => !b.checklist);
    draw({ ...data, binders: plain, sales: null, intake: NO_INTAKE, unlistedBoxes: [], building: [], syncStatus: null });
    expect(heading("On the Bubble")).toBeNull();
    expect(before(heading("New on NeonBinder")!, heading("Your binders and boxes")!)).toBe(true);
  });

  it("a lone variant reads as the set, then the variant, and opens on that variant's checklist", () => {
    const data = getDashboard();
    const gold = {
      ...data.newSets[0],
      id: "x:gold",
      variant: "Gold Refractor",
      checklist: { tab: "checklists", set: "x", type: "pt", variant: "gold" },
    };
    draw({ ...data, newSets: [gold] });
    const news = screen.getByRole("region", { name: "New on NeonBinder" });
    const link = within(news).getByRole("link", { name: new RegExp(`^${gold.label} Gold Refractor`) });
    expect(link.getAttribute("href")).toBe("/demo/collection?tab=checklists&set=x&type=pt&variant=gold");
  });

  it("no new sets: no section", () => {
    draw({ ...getDashboard(), newSets: [] });
    expect(heading("New on NeonBinder")).toBeNull();
  });
});

describe("the chase and fresh pulls", () => {
  it("nothing filed lately: no Fresh Pulls at all", () => {
    draw({ ...getDashboard(), additions: [] });
    expect(heading("Fresh Pulls")).toBeNull();
    expect(screen.queryByText(/No new cards yet/)).toBeNull();
  });

  it("an empty Want List keeps the chase, with the star and the way to a checklist", () => {
    draw({ ...getDashboard(), wantList: [] });
    const chase = screen.getByRole("region", { name: "The Chase" });
    expect(within(chase).getByText(/Your Want List is empty/)).toBeTruthy();
    expect(within(chase).getByRole("link", { name: "any checklist" }).getAttribute("href")).toBe("/demo/collection?tab=checklists");
  });
});

describe("the open binder's place", () => {
  it("with none open, the first binder on the shelf stands shut there, one button to open it", () => {
    draw(getDashboard());
    const first = screen.getByRole("list", { name: "Shelf 1" }).querySelector("button")!;
    const name = first.getAttribute("aria-label")!.split(",")[0];
    // Its own words, apart from the rail's "Open <binder>".
    expect(screen.getByRole("button", { name: `Crack open ${name}` })).toBeTruthy();
  });

  it("the demo's shelf is full past the first shelf and it has boxes: no starter stands", () => {
    draw(getDashboard());
    expect(screen.queryByRole("link", { name: "We all have a shoebox. Sort it into binders" })).toBeNull();
    expect(screen.queryByRole("link", { name: "That to-list pile won't list itself. Add cards to sell" })).toBeNull();
  });
});

describe("the hopper", () => {
  type Upload = DashboardData["intake"]["uploads"][number];
  const upload = (over: Partial<Upload> = {}): Upload => ({
    id: "r",
    name: "Main",
    needsYou: 1,
    unidentified: 0,
    side: "collection",
    href: "/collection?tab=add&run=r",
    lastScan: "Last scan 3:42 PM",
    guesses: [],
    ...over,
  });
  const hopper = () => screen.getByRole("region", { name: "In the Hopper" });

  it("leads with the scans to finish, then one block per open run with a Finish this run link to where it is finished", () => {
    draw(getDashboard());
    const lead = within(hopper()).getByText(drawn("2 scans need your yes · 18 to identify"));
    // The dot is drawn only; a reader hears a comma between the parts.
    expect(heardText(lead)).toBe("2 scans need your yes, 18 to identify");
    const runs = within(hopper()).getByRole("list", { name: "Runs to finish" });
    const blocks = within(runs).getAllByRole("listitem").filter((li) => li.parentElement === runs);
    expect(blocks).toHaveLength(2);
    expect(within(blocks[0]).getByRole("heading", { level: 3, name: "Garage shoebox on Collection" })).toBeTruthy();
    expect(within(blocks[0]).getByText(drawn("2 need your yes · 16 to identify"))).toBeTruthy();
    const shoebox = within(blocks[0]).getByRole("link", { name: "Finish this run into Garage shoebox on Collection" });
    expect(shoebox.getAttribute("href")).toBe("/demo/collection?tab=add");
    expect(within(blocks[1]).getByText(drawn("2 to identify"))).toBeTruthy();
    const show = within(blocks[1]).getByRole("link", { name: "Finish this run into Show pickups on Inventory" });
    expect(show.getAttribute("href")).toBe("/demo/inventory?side=inventory&tab=add");
    // NEO-912: the week's score is a stat widget, never part of the hopper.
    expect(within(hopper()).queryByText(/sorted this week/)).toBeNull();
    expect(hopper().querySelector(".cb-numeral")).toBeNull();
    expect(within(hopper()).queryByText(/all-time/)).toBeNull();
  });

  it("with no order to ship the hopper is still only its runs: the sorted runs are a stat widget, never rows or part of the hopper", () => {
    const data = getDashboard();
    draw({ ...data, sales: { ...data.sales!, unshipped: [] } });
    expect(within(hopper()).getByRole("list", { name: "Runs to finish" })).toBeTruthy();
    expect(within(hopper()).queryByText(/sorted this week/)).toBeNull();
    expect(hopper().querySelector(".cb-numeral")).toBeNull();
  });

  it("drops the old intake note, the explanation, the processing pile and the progress bars", () => {
    draw(getDashboard());
    expect(within(hopper()).queryByText(/in intake/)).toBeNull();
    expect(within(hopper()).queryByText(/We think we know these/)).toBeNull();
    expect(within(hopper()).queryByText(/processing/)).toBeNull();
    expect(within(hopper()).queryByText(/of \d+ scans? done/)).toBeNull();
    expect(within(hopper()).queryAllByRole("img", { name: "Scan processing", hidden: true })).toHaveLength(0);
  });

  it("a run's best guesses open their card panels, named by title; a Want List guess wears its ring and flag", () => {
    const want = getDashboard().wantList[0];
    const guess = getDashboard().intake.uploads[0].guesses[0];
    draw({
      ...getDashboard(),
      intake: { ...NO_INTAKE, total: 2, needsYou: 2, uploads: [upload({ needsYou: 2, guesses: [guess, want] })] },
    });
    const block = within(hopper()).getAllByRole("listitem")[0];
    expect(within(block).getByText("On your Want List")).toBeTruthy();
    const guesses = within(block).getByRole("list", { name: "Best guesses for Main on Collection" });
    expect(within(guesses).getAllByRole("link")).toHaveLength(2);
    const links = [
      within(guesses).getByRole("link", { name: guess.title }),
      within(guesses).getByRole("link", { name: `${want.title}, on your Want List` }),
    ];
    for (const link of links) expect(link.getAttribute("href")).toMatch(/^\/demo\?detail=[^&]+$/);
    // The pictures name nothing of their own: the title is the one name.
    expect(within(block).queryAllByRole("img")).toHaveLength(0);
  });

  it("two open runs into one binder read apart by their last scan, on screen and in the button's name", () => {
    draw({
      ...getDashboard(),
      intake: {
        ...NO_INTAKE,
        total: 2,
        needsYou: 1,
        unidentified: 1,
        uploads: [
          upload({ id: "a", href: "/collection?tab=add&run=a" }),
          upload({ id: "b", needsYou: 0, unidentified: 1, href: "/collection?tab=add&run=b", lastScan: "Last scan yesterday" }),
          upload({ id: "c", name: "Main", side: "inventory", href: "/inventory?tab=add&run=c", lastScan: "Last scan 2 days ago" }),
        ],
      },
    });
    expect(within(hopper()).getByText("Last scan 3:42 PM")).toBeTruthy();
    expect(within(hopper()).getByRole("link", { name: "Finish this run into Main on Collection, last scan 3:42 PM" }).getAttribute("href")).toBe(
      "/collection?tab=add&run=a",
    );
    expect(within(hopper()).getByRole("link", { name: "Finish this run into Main on Collection, last scan yesterday" }).getAttribute("href")).toBe(
      "/collection?tab=add&run=b",
    );
    // A box of the same name is told apart by its screen: no time.
    expect(within(hopper()).getByRole("link", { name: "Finish this run into Main on Inventory" })).toBeTruthy();
    expect(within(hopper()).queryByText("Last scan 2 days ago")).toBeNull();
  });

  it("two runs into one binder that last moved the same minute read apart by their place too, on screen and in every name", () => {
    const guess = getDashboard().intake.uploads[0].guesses[0];
    draw({
      ...getDashboard(),
      intake: {
        ...NO_INTAKE,
        total: 2,
        needsYou: 2,
        uploads: [
          upload({ id: "a", href: "/collection?tab=add&run=a", guesses: [guess] }),
          upload({ id: "b", href: "/collection?tab=add&run=b", guesses: [guess] }),
        ],
      },
    });
    expect(within(hopper()).getByText("Last scan 3:42 PM, run 1 of 2")).toBeTruthy();
    expect(within(hopper()).getByText("Last scan 3:42 PM, run 2 of 2")).toBeTruthy();
    expect(
      within(hopper()).getByRole("link", { name: "Finish this run into Main on Collection, last scan 3:42 PM, run 1 of 2" }).getAttribute("href"),
    ).toBe("/collection?tab=add&run=a");
    expect(
      within(hopper()).getByRole("link", { name: "Finish this run into Main on Collection, last scan 3:42 PM, run 2 of 2" }).getAttribute("href"),
    ).toBe("/collection?tab=add&run=b");
    expect(within(hopper()).getByRole("list", { name: "Best guesses for Main on Collection, last scan 3:42 PM, run 1 of 2" })).toBeTruthy();
    expect(within(hopper()).getByRole("list", { name: "Best guesses for Main on Collection, last scan 3:42 PM, run 2 of 2" })).toBeTruthy();
  });

  it("runTells: nothing for a name of its own, the last scan for twins, and the place when the last scan ties", () => {
    const u = (id: string, name: string, lastScan: string, side: "collection" | "inventory" = "collection") =>
      upload({ id, name, lastScan, side });
    const tells = runTells([
      u("solo", "Solo", "Last scan 9:00 AM"),
      u("a", "Main", "Last scan 3:42 PM"),
      u("b", "Main", "Last scan yesterday"),
      u("c", "Main", "Last scan yesterday"),
      u("box", "Main", "Last scan yesterday", "inventory"),
    ]);
    expect(Object.fromEntries(tells)).toEqual({
      solo: null,
      a: "Last scan 3:42 PM",
      b: "Last scan yesterday, run 2 of 3",
      c: "Last scan yesterday, run 3 of 3",
      box: null,
    });
  });

  it("a Want List guess wears its ring inside the link, so the link's focus outline never covers it", () => {
    const want = getDashboard().wantList[0];
    draw({ ...getDashboard(), intake: { ...NO_INTAKE, total: 1, needsYou: 1, uploads: [upload({ guesses: [want] })] } });
    const link = within(hopper()).getByRole("link", { name: `${want.title}, on your Want List` });
    expect(link.className).not.toContain("outline-dashed");
    expect(link.querySelector(".outline-dashed")).not.toBeNull();
  });

  it("with nothing open but a run sorted, no hopper: the runs are stat widgets beside the lead; with neither, none either", () => {
    // happy-dom has no layout, and its window is wide: stack the page, where every widget draws unmeasured.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const data = getDashboard();
      draw({ ...data, sales: { unshipped: [] }, intake: { ...NO_INTAKE, sortedThisWeek: 1, sortedToday: 1 } });
      expect(screen.queryByRole("region", { name: "In the Hopper" })).toBeNull();
      const totals = within(screen.getByRole("list", { name: "Totals" }));
      expect(totals.getByText("run sorted this week")).toBeTruthy();
      expect(totals.getByText("run sorted today")).toBeTruthy();
      cleanup();
      draw({ ...data, sales: { unshipped: [] }, intake: NO_INTAKE });
      expect(screen.queryByRole("region", { name: "In the Hopper" })).toBeNull();
      expect(screen.queryByText(/sorted (this week|today)/)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("hopperShows: only a scan still open counts", () => {
    expect(hopperShows({ ...NO_INTAKE, sortedThisWeek: 4, sortedToday: 2 })).toBe(false);
    expect(hopperShows({ ...NO_INTAKE, total: 1, needsYou: 1 })).toBe(true);
  });

  it("with scans open but nothing sorted this week, no stat at all", () => {
    draw({ ...getDashboard(), intake: { ...NO_INTAKE, total: 1, needsYou: 1, uploads: [upload()] } });
    expect(within(hopper()).queryByText(/sorted this week/)).toBeNull();
    expect(hopper().querySelector(".cb-numeral")).toBeNull();
  });

  it("the runs' open scans add up to the hopper's total", () => {
    const { intake } = getDashboard();
    expect(intake.uploads.reduce((n, u) => n + u.needsYou + u.unidentified, 0)).toBe(intake.total);
    expect(intake.unidentified + intake.needsYou).toBe(intake.total);
  });
});

describe("Out the Door", () => {
  it("with orders to ship, links to the Pick List where they are pulled", () => {
    draw(getDashboard());
    const ship = screen.getByRole("region", { name: "Out the Door" });
    const pick = within(ship).getByRole("link", { name: "Pull them on the Pick List" });
    // The demo's own tab links write the side first, so the link needs no rewrite on arrival.
    expect(pick.getAttribute("href")).toBe("/demo/inventory?side=inventory&tab=pick");
  });

  it("signed in, the Pick List is the inventory route's own tab", () => {
    expect(pickListHref("/dashboard")).toBe("/inventory?tab=pick");
    expect(pickListHref("/demo")).toBe("/demo/inventory?side=inventory&tab=pick");
  });

  it("all shipped: a tile in Out the Door's own shell, its heading drawn with the green rule, the words in the body, no Pick List link", () => {
    const data = getDashboard();
    draw({ ...data, sales: { ...data.sales!, unshipped: [] } });
    const tile = screen.getByRole("region", { name: "Out the Door" });
    const title = within(tile).getByRole("heading", { level: 2, name: "Out the Door" });
    expect(title.className).not.toContain("sr-only");
    expect(title.parentElement?.className).toContain("border-neon-green");
    const shipped = within(tile).getByText("All shipped. Nice!");
    expect(before(title, shipped)).toBe(true);
    expect(shipped.querySelector("svg")).not.toBeNull();
    // Out the Door's own shell, as the open-orders panel has it.
    expect(tile.className).toContain("rounded-2xl");
    expect(tile.className).toContain("bg-raised");
    expect(screen.queryByRole("link", { name: "Pull them on the Pick List" })).toBeNull();
  });
});

describe("the hopper's words", () => {
  it("counts what is left: a zero part left out, the lead line with its noun", () => {
    const counts = (n: { needsYou: number; unidentified: number }, noun?: string) => intakeCountParts(n, noun).join(" · ");
    expect(counts({ needsYou: 7, unidentified: 1 }, "scan")).toBe("7 scans need your yes · 1 to identify");
    expect(counts({ needsYou: 1, unidentified: 0 }, "scan")).toBe("1 scan needs your yes");
    expect(counts({ needsYou: 0, unidentified: 1 }, "scan")).toBe("1 scan to identify");
    expect(counts({ needsYou: 5, unidentified: 1 })).toBe("5 need your yes · 1 to identify");
    expect(counts({ needsYou: 1, unidentified: 0 })).toBe("1 needs your yes");
    expect(counts({ needsYou: 0, unidentified: 2 })).toBe("2 to identify");
  });

  it("says the words beside the week's number: one run, or runs", () => {
    expect(sortedLabel(1)).toBe("run sorted this week");
    expect(sortedLabel(6)).toBe("runs sorted this week");
    expect(sortedLabel(20)).toBe("runs sorted this week");
  });
});

describe("summary: since your last visit counts the cards filed into a binder", () => {
  it("counts the cards filed into each binder since the last visit", () => {
    const filed = [{ newCards: [{}, {}] }, { newCards: [{}] }] as never;
    expect(summary({ sales: null }, filed, null)).toBe("3 cards filed since your last visit.");
    // Nothing filed anywhere: the binders are as they were.
    expect(summary({ sales: null }, [{ newCards: [] }] as never, null)).toBe("Your binders are right where you left them.");
  });

  it("an account that sells hears its orders first, then the filing, then the closest finish", () => {
    const data = getDashboard();
    expect(summary(data, [{ newCards: [{}] }] as never, { label: "1993 Finest", need: 2 })).toBe(
      `${data.sales!.unshipped.length} orders to ship. 1 card filed since your last visit. 1993 Finest is 2 cards from done.`,
    );
    expect(summary({ sales: { unshipped: [] } }, [], null)).toBe("Nothing to ship.");
  });

  it("the demo's line comes from its shelf's filed cards", () => {
    const data = getDashboard();
    const filed = bindersOf(data).reduce((n, b) => n + b.newCards.length, 0);
    draw(data);
    expect(screen.getByText(new RegExp(`${filed} cards? filed since your last visit\\.`))).toBeTruthy();
  });
});

describe("the sync status (review round 4)", () => {
  it("stands at the top, under the greeting, with what is waiting and the sets that still need a look", () => {
    const data = getDashboard();
    draw(data);
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(before(sync, heading("Out the Door")!)).toBe(true);
    expect(within(sync).getByText("3 cards waiting for the next sync.")).toBeTruthy();
    expect(within(sync).getByRole("link", { name: "Open Sync status" }).getAttribute("href")).toBe("/demo/inventory?tab=sync");
    // Each set names its marketplace for a reader, and each held-back card opens its panel over the
    // dashboard as stock for sale, where the fix is.
    const set = data.syncStatus!.problems[0];
    expect(within(sync).getByRole("heading", { level: 3, name: `${set.setLabel} on eBay` })).toBeTruthy();
    const first = set.cards[0];
    const link = within(sync).getByRole("link", { name: new RegExp(`^${first.card.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) });
    // It carries why it was held back, so the panel says it and opens on the fix.
    expect(first.code).toBe("noPhoto");
    expect(link.getAttribute("href")).toBe(`/demo?detail=${encodeURIComponent(first.card.id)}&side=inventory&held=ebay.noPhoto`);
    expect(link.textContent).toContain(first.reason);
  });

  it("the frame says how bad it is: danger for a failed sync, warning for held-back cards, plain for cards waiting", () => {
    const data = getDashboard();
    const status = data.syncStatus!;
    // The demo has one card only the crew can fix: that is an error, so the frame is the danger rule.
    expect(syncFrame(status)).toBe("danger");
    const fixes = status.problems.filter((p) => p.crewFix === undefined);
    expect(syncFrame({ ...status, problems: fixes })).toBe("warn");
    expect(syncFrame({ ...status, problems: [{ ...fixes[0], failure: "It didn't go through." }] })).toBe("danger");
    expect(syncFrame({ ...status, problems: [] })).toBe("plain");
    draw({ ...data, syncStatus: { ...status, problems: fixes } });
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(sync.className).toContain("border-notice-warn-rule");
    expect(sync.className).not.toContain("border-notice-danger-rule");
    cleanup();
    draw(data);
    expect(screen.getByRole("region", { name: "Sync status" }).className).toContain("border-notice-danger-rule");
  });

  it("errors come first, in pink; the cards the seller fixes follow in yellow, whichever order the read named them", () => {
    const data = getDashboard();
    const status = data.syncStatus!;
    const pink = status.problems.find((p) => p.crewFix === "all")!;
    expect(pink).toBeTruthy();
    // The read named the crew's set last.
    draw({ ...data, syncStatus: { ...status, problems: [...status.problems.filter((p) => p !== pink), pink] } });
    const sync = screen.getByRole("region", { name: "Sync status" });
    const headings = within(sync).getAllByRole("heading", { level: 3 });
    expect(headings[0].textContent).toBe(`${pink.setLabel} on BuySportsCards`);
    const errorLink = within(sync).getByRole("link", { name: new RegExp(`^${pink.cards[0].card.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) });
    expect(errorLink.className).toContain("border-notice-danger-rule");
    expect(errorLink.className).not.toContain("border-notice-warn-rule");
    expect(errorLink.textContent).toContain(pink.cards[0].reason);
    const yellow = within(sync).getAllByRole("link", { name: /No price yet|need a photo/ });
    expect(yellow.length).toBeGreaterThan(0);
    for (const link of yellow) {
      expect(link.className).toContain("border-notice-warn-rule");
      expect(before(errorLink, link)).toBe(true);
    }
  });

  it("within one set the crew's tiles lead the collector's, and a failure leads both", () => {
    const data = getDashboard();
    const status = data.syncStatus!;
    const finest = status.problems.find((p) => p.cards.length > HELD_PREVIEW)!;
    const cards = finest.cards.map((c, i) => (i === finest.cards.length - 1 ? { ...c, code: "noLink" as const } : c));
    const set = { ...finest, cards, failure: "The marketplace didn't answer.", crewFix: undefined };
    draw({ ...data, syncStatus: { ...status, problems: [set] } });
    const article = screen.getByRole("article", { name: `${set.setLabel} on eBay` });
    const failure = within(article).getByText("The marketplace didn't answer.");
    const links = within(article).getAllByRole("link");
    // The last-named card is the crew's, and shows first.
    expect(links[0].getAttribute("href")).toContain(encodeURIComponent(String(cards[cards.length - 1].card.id)));
    expect(before(failure, links[0])).toBe(true);
  });

  describe("Show all reads the set's own list, once, in place", () => {
    const more = [
      { cardId: "card-x1", title: "#9 Player Nine", reason: "No price yet. Set one on the card, or a common price for the set.", code: "noPrice" as const },
      { cardId: "card-x2", title: "#12 Player Twelve", reason: "eBay has no match for this card yet, so there's nowhere to list it.", code: "noLink" as const },
    ];
    function setOf(loadAll: () => Promise<typeof more>) {
      const data = getDashboard();
      const finest = data.syncStatus!.problems.find((p) => p.cards.length > HELD_PREVIEW)!;
      const set = { ...finest, cards: finest.cards.slice(0, 3), heldBack: 10, loadAll };
      return { data: { ...data, syncStatus: { pending: [], problems: [set], more: false } }, set };
    }

    it("the button replaces the link to Sync status; it reads once and lists the rest, the error first", async () => {
      const loadAll = vi.fn(async () => more);
      const { data, set } = setOf(loadAll);
      draw(data);
      const sync = screen.getByRole("region", { name: "Sync status" });
      expect(within(sync).queryByRole("link", { name: /more cards on Sync status/ })).toBeNull();
      expect(loadAll).not.toHaveBeenCalled();
      const showAll = within(sync).getByRole("button", { name: `Show all 10 held back in ${set.setLabel} on eBay` });
      expect(showAll.textContent).toMatch(/^Show all 10 \(\+7\)/);
      fireEvent.click(showAll);
      await waitFor(() => expect(within(sync).getByRole("link", { name: /#12 Player Twelve/ })).toBeTruthy());
      expect(loadAll).toHaveBeenCalledTimes(1);
      // The list opening in place says so, in the set's own polite line.
      const live = within(within(sync).getByRole("article", { name: `${set.setLabel} on eBay` })).getByRole("status");
      await waitFor(() => expect(live.textContent).toBe(`Showing all 10 held back in ${set.setLabel} on eBay.`));
      const article = within(sync).getByRole("article", { name: `${set.setLabel} on eBay` });
      const tiles = within(article).getAllByRole("listitem");
      expect(tiles).toHaveLength(5);
      // The crew's card, read last, shows first and pink; the one it read beside the named ones is yellow.
      expect(within(tiles[0]).getByRole("link").textContent).toContain("#12 Player Twelve");
      expect(within(tiles[0]).getByRole("link").className).toContain("border-notice-danger-rule");
      expect(within(tiles[4]).getByRole("link").textContent).toContain("#9 Player Nine");
      expect(within(tiles[4]).getByRole("link").className).toContain("border-notice-warn-rule");
      fireEvent.click(within(sync).getByRole("button", { name: `Show fewer held back in ${set.setLabel} on eBay` }));
      fireEvent.click(within(sync).getByRole("button", { name: `Show all 10 held back in ${set.setLabel} on eBay` }));
      expect(loadAll).toHaveBeenCalledTimes(1);
    });

    it("a read that fails says so and offers a retry in place, never a link to Sync status", async () => {
      let tries = 0;
      const loadAll = vi.fn(async () => {
        tries += 1;
        if (tries === 1) throw new Error("no");
        return more;
      });
      const { data, set } = setOf(loadAll);
      draw(data);
      const sync = screen.getByRole("region", { name: "Sync status" });
      const article = within(sync).getByRole("article", { name: `${set.setLabel} on eBay` });
      fireEvent.click(within(sync).getByRole("button", { name: `Show all 10 held back in ${set.setLabel} on eBay` }));
      const retry = await within(article).findByRole("button", { name: `Try again to pull the held-back cards in ${set.setLabel} on eBay` });
      expect(within(article).getByText("Couldn't pull the full list.")).toBeTruthy();
      await waitFor(() => expect(within(article).getByRole("status").textContent).toBe(`Couldn't pull the full list for ${set.setLabel} on eBay.`));
      expect(within(sync).queryByRole("link", { name: /more cards on Sync status/ })).toBeNull();
      fireEvent.click(retry);
      await waitFor(() => expect(within(sync).getByRole("link", { name: /#12 Player Twelve/ })).toBeTruthy());
      expect(loadAll).toHaveBeenCalledTimes(2);
      expect(within(article).queryByText("Couldn't pull the full list.")).toBeNull();
      await waitFor(() => expect(within(article).getByRole("status").textContent).toBe(`Showing all 10 held back in ${set.setLabel} on eBay.`));
    });

    it("Try again hands focus to the set's Show all, which stays, so it never drops to the page", async () => {
      let tries = 0;
      // The retry's read stays out, so the failed line (and Try again) is gone while it runs.
      const loadAll = vi.fn(() => (++tries === 1 ? Promise.reject(new Error("no")) : new Promise<typeof more>(() => {})));
      const { data, set } = setOf(loadAll);
      draw(data);
      const article = screen.getByRole("article", { name: `${set.setLabel} on eBay` });
      fireEvent.click(within(article).getByRole("button", { name: `Show all 10 held back in ${set.setLabel} on eBay` }));
      const retry = await within(article).findByRole("button", { name: `Try again to pull the held-back cards in ${set.setLabel} on eBay` });
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() => expect(within(article).queryByRole("button", { name: /^Try again/ })).toBeNull());
      const toggle = within(article).getByRole("button", { name: `Show fewer held back in ${set.setLabel} on eBay` });
      expect(document.activeElement).toBe(toggle);
      expect(document.activeElement).not.toBe(document.body);
      expect(loadAll).toHaveBeenCalledTimes(2);
    });
  });

  it("one held-back card is told to fix it; several, each one", () => {
    const data = getDashboard();
    draw(data);
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(within(sync).getByText("1 card held back from eBay. Fix what it says and it goes up next sync:")).toBeTruthy();
    const finest = data.syncStatus!.problems[1];
    expect(
      within(sync).getByText(`${finest.heldBack} cards held back from eBay. Fix what each one says and it goes up next sync:`),
    ).toBeTruthy();
  });

  it(`the demo holds more of one set back than it shows before Show all, its heading in its cards' own words`, () => {
    const data = getDashboard();
    const finest = data.syncStatus!.problems.find((p) => p.cards.length > HELD_PREVIEW)!;
    expect(finest).toBeTruthy();
    for (const { card } of finest.cards) expect(card.title.startsWith(finest.setLabel.replace(/ Base$/, ""))).toBe(true);
    draw(data);
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(within(sync).getByRole("button", { name: `Show all ${finest.cards.length} held back in ${finest.setLabel} on eBay` })).toBeTruthy();
  });

  it("a set whose last sync failed says so before its held-back cards; the ones it does not name are not linked to Sync status, which no longer lists them", () => {
    const data = getDashboard();
    const set = { ...data.syncStatus!.problems[0], failure: "The marketplace didn't answer.", heldBack: 5 };
    draw({ ...data, syncStatus: { pending: [], problems: [set], more: true } });
    const sync = screen.getByRole("region", { name: "Sync status" });
    const failure = within(sync).getByText("The marketplace didn't answer.");
    expect(within(sync).getByText("5 cards held back from eBay. Fix what each one says and it goes up next sync:")).toBeTruthy();
    expect(sync.className).toContain("border-notice-danger-rule");
    // Errors lead: the failure sentence comes before every named card.
    for (const link of within(sync).getAllByRole("link", { name: /No price yet|need a photo/ })) {
      expect(before(failure, link)).toBe(true);
    }
    expect(within(sync).queryByRole("link", { name: /more cards on Sync status/ })).toBeNull();
    expect(within(sync).getByText("More sets need a look on Sync status.")).toBeTruthy();
    expect(within(sync).queryByText(/waiting for the next sync/)).toBeNull();
  });

  it(`more than ${HELD_PREVIEW} held-back cards: the rest behind Show all, each still opening its card`, () => {
    const data = getDashboard();
    const base = data.syncStatus!.problems[0];
    const cards = Array.from({ length: HELD_PREVIEW + 3 }, (_, i) => ({
      reason: "No price yet. Set one on the card, or a common price for the set.",
      card: { ...base.cards[0].card, id: `${base.cards[0].card.id}-${i}`, title: `Held card ${i}` },
    }));
    const set = { ...base, heldBack: cards.length, cards };
    draw({ ...data, syncStatus: { pending: [], problems: [set], more: false } });
    const sync = screen.getByRole("region", { name: "Sync status" });
    const held = () => within(sync).getAllByRole("link", { name: /^Held card \d+/ });
    expect(held()).toHaveLength(HELD_PREVIEW);
    // The words on it lead its name; the "(+3)" it shows is seen, not read (WCAG 2.5.3).
    const showAll = within(sync).getByRole("button", { name: `Show all ${cards.length} held back in ${set.setLabel} on eBay` });
    expect(showAll.textContent).toMatch(/^Show all 9 \(\+3\) held back in /);
    expect(showAll.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(showAll);
    expect(held()).toHaveLength(cards.length);
    const last = held()[cards.length - 1];
    expect(last.getAttribute("href")).toBe(
      `/demo?open=${encodeURIComponent(set.id)}&detail=${encodeURIComponent(cards[cards.length - 1].card.id)}&side=inventory`,
    );
    expect(last.textContent).toContain("No price yet.");
    expect(within(sync).getByRole("button", { name: /^Show fewer/ }).getAttribute("aria-expanded")).toBe("true");
    // Every card the read named is on the page: nothing points elsewhere.
    expect(within(sync).queryByRole("link", { name: /more cards? on Sync status/ })).toBeNull();
  });

  it("NEO-973: one card held for two reasons is two tiles with keys of their own, the second read on Show all too", async () => {
    const errors = vi.spyOn(console, "error");
    const data = getDashboard();
    const base = data.syncStatus!.problems[0];
    const card = base.cards[0].card;
    const noPhoto = { card, code: "noPhoto" as const, reason: "eBay listings need a photo." };
    const noPrice = { card, code: "noPrice" as const, reason: "No price yet." };
    const noLeague = { cardId: String(card.id), title: card.title, code: "noLeague" as const, reason: "No league yet." };
    const loadAll = vi.fn(async () => [noLeague]);
    const set = { ...base, heldBack: 3, cards: [noPhoto, noPrice], loadAll };
    draw({ ...data, syncStatus: { pending: [], problems: [set], more: false } });
    const sync = screen.getByRole("region", { name: "Sync status" });
    const article = () => within(sync).getByRole("article", { name: `${set.setLabel} on eBay` });
    expect(within(article()).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(within(sync).getByRole("button", { name: `Show all 3 held back in ${set.setLabel} on eBay` }));
    await waitFor(() => expect(within(article()).getAllByRole("listitem")).toHaveLength(3));
    expect(errors.mock.calls.filter((c) => String(c[0]).includes("same key"))).toEqual([]);
    errors.mockRestore();
  });

  it("sets needing a look come before the cards waiting for the next sync", () => {
    draw(getDashboard());
    const sync = screen.getByRole("region", { name: "Sync status" });
    const set = within(sync).getAllByRole("heading", { level: 3 })[0];
    expect(before(set, within(sync).getByText("3 cards waiting for the next sync."))).toBe(true);
  });

  it("only cards waiting: no set, and a count that may be a floor", () => {
    draw({ ...getDashboard(), syncStatus: { pending: [{ marketplace: "bsc", cards: 100, more: true }], problems: [], more: false } });
    const sync = screen.getByRole("region", { name: "Sync status" });
    expect(within(sync).getByText("100+ cards waiting for the next sync.")).toBeTruthy();
    expect(within(sync).queryAllByRole("heading", { level: 3 })).toHaveLength(0);
  });

  it("nothing waiting and nothing wrong: no section", () => {
    draw({ ...getDashboard(), syncStatus: null });
    expect(heading("Sync status")).toBeNull();
  });
});

describe("New Listings (review round 4)", () => {
  it("follows Fresh Pulls, each tile with its price and box, opening the card's panel over the dashboard", () => {
    const data = getDashboard();
    draw(data);
    const listings = screen.getByRole("region", { name: "New Listings" });
    expect(before(heading("Fresh Pulls")!, heading("New Listings")!)).toBe(true);
    // Six tiles; the rest of the demo's box lines wait behind Show all.
    const shown = data.newListings.slice(0, 6);
    expect(data.newListings.length).toBeGreaterThan(6);
    const links = within(listings).getAllByRole("link");
    expect(links).toHaveLength(shown.length);
    const first = data.newListings[0];
    expect(links[0].getAttribute("href")).toBe(`/demo?detail=${encodeURIComponent(first.id)}&side=inventory`);
    expect(links[0].textContent).toContain(`${first.quantity} in ${first.boxName}`);
    // Each tile says its own price, as the panel does: the line's own, else the checklist's common price.
    shown.forEach((listing, i) => expect(links[i].textContent).toContain(priceWords(listing.priceCents, listing.quantity)));
    expect(within(listings).queryByText("No price yet")).toBeNull();
  });

  it("a New Listing with neither a price of its own nor a common one says so", () => {
    const data = getDashboard();
    draw({ ...data, newListings: [{ ...data.newListings[0], priceCents: null }] });
    expect(within(screen.getByRole("region", { name: "New Listings" })).getAllByText("No price yet")).toHaveLength(1);
  });

  it("more than six: the rest behind Show all", () => {
    const data = getDashboard();
    const more = Array.from({ length: 7 }, (_, i) => ({ ...data.newListings[i % data.newListings.length], lineId: `listing-${i}` }));
    draw({ ...data, newListings: more });
    const listings = screen.getByRole("region", { name: "New Listings" });
    expect(within(listings).getAllByRole("link")).toHaveLength(6);
    expect(within(listings).getByRole("button", { name: /^Show all 7 new listings/ })).toBeTruthy();
  });

  it("nothing new in a box: no section", () => {
    draw({ ...getDashboard(), newListings: [] });
    expect(heading("New Listings")).toBeNull();
  });

  it("words a price: one copy, several, none", () => {
    expect(priceWords(4500, 1)).toBe("$45.00");
    expect(priceWords(75, 3)).toBe("$0.75 each");
    expect(priceWords(null, 2)).toBe("No price yet");
  });
});

describe("the third shelf (review round 4)", () => {
  const INVENTORY_STARTER = "That to-list pile won't list itself. Add cards to sell";
  const base = bindersOf(getDashboard()).find((b) => !b.checklist)!;
  const many = (n: number): ShelfBinder[] =>
    Array.from({ length: n }, (_, i) => ({ ...base, id: `b${i}`, name: `Binder ${i}`, newCards: [], cardCount: 1 }));
  const spines = () => screen.getAllByRole("button", { name: /^Binder \d+, 1 card, / });

  it("with a box in use, the boxes stand on it, each opening its box on Inventory, and the binders keep two shelves", () => {
    const data = getDashboard();
    draw({ ...data, binders: many(20) });
    expect(heading("Your binders and boxes")).not.toBeNull();
    expect(spines()).toHaveLength(16);
    expect(screen.getByRole("button", { name: "Show all 20 binders" })).toBeTruthy();
    const boxes = screen.getByRole("list", { name: "Shelf 3, boxes" });
    const inShow = data.shelfBoxes!.find((b) => b.id === "box-show")!.cardCount;
    expect(inShow).toBe(21);
    const show = within(boxes).getByRole("link", { name: `Show box, ${inShow} cards for sale` });
    expect(show.getAttribute("href")).toBe("/demo/inventory?tab=boxes&b=box-show");
    expect(within(boxes).getAllByRole("link")).toHaveLength(data.shelfBoxes!.length);
    expect(screen.queryByRole("link", { name: INVENTORY_STARTER })).toBeNull();
  });

  it("more boxes than a shelf holds: the last place says how many more, into My Boxes", () => {
    const data = getDashboard();
    const eight = Array.from({ length: 8 }, (_, i) => ({ ...data.shelfBoxes![0], id: `box-${i}`, name: `Box ${i}` }));
    draw({ ...data, shelfBoxes: eight });
    const boxes = screen.getByRole("list", { name: "Shelf 3, boxes" });
    expect(within(boxes).getAllByRole("link", { name: /, box, / })).toHaveLength(5);
    expect(within(boxes).getByRole("link", { name: "3 more boxes on My Boxes" }).getAttribute("href")).toBe(
      "/demo/inventory?tab=boxes",
    );
  });

  it("with no box, binders past two shelves stand on the third, and the to-list pile after them while there is room", () => {
    draw({ ...getDashboard(), shelfBoxes: [], binders: many(20) });
    expect(heading("Your binders")).not.toBeNull();
    expect(spines()).toHaveLength(20);
    const third = screen.getByRole("list", { name: "Shelf 3" });
    expect(within(third).getAllByRole("button")).toHaveLength(4);
    expect(within(third).getByRole("link", { name: INVENTORY_STARTER }).getAttribute("href")).toBe("/demo/inventory?tab=add");
  });

  it("a fuller third shelf has no room left for it", () => {
    draw({ ...getDashboard(), shelfBoxes: [], binders: many(21) });
    expect(within(screen.getByRole("list", { name: "Shelf 3" })).getAllByRole("button")).toHaveLength(5);
    expect(screen.queryByRole("link", { name: INVENTORY_STARTER })).toBeNull();
  });
});

describe("audit fixes (NEO-464)", () => {
  const base = bindersOf(getDashboard()).find((b) => !b.checklist)!;
  const many = (n: number): ShelfBinder[] =>
    Array.from({ length: n }, (_, i) => ({ ...base, id: `b${i}`, name: `Binder ${i}`, newCards: [], cardCount: 1 }));
  const INVENTORY_STARTER = "That to-list pile won't list itself. Add cards to sell";
  /** A phone-width screen, as the shelf asks `matchMedia`. */
  const phone = () =>
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({ matches: query.includes("max-width"), media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
    );
  afterEach(() => vi.restoreAllMocks());

  it("a box end's name leads with the name it shows, and a name that says box is not told so twice", () => {
    const box = getDashboard().shelfBoxes![0];
    expect(boxLabel({ ...box, name: "Show box", cardCount: 11 })).toBe("Show box, 11 cards for sale");
    expect(boxLabel({ ...box, name: "Unsorted", cardCount: 1 })).toBe("Unsorted, box, 1 card for sale");
    expect(boxLabel({ ...box, name: "Shoebox", cardCount: 2 })).toBe("Shoebox, box, 2 cards for sale");
  });

  it("every spine is capped at an eighth of its shelf, wide screens too, so eight always stand", () => {
    expect(spineCssWidth(62, false)).toBe("min(calc(62px * var(--spine-scale, 1)), calc((100cqw - 42px) / 8))");
    expect(spineCssWidth(38, true)).toBe("min(38px, calc((100cqw - 28px) / 8))");
  });

  it(`on a phone the third shelf carries its starter beside ${STARTER_ROOM_NARROW} binders at most`, () => {
    phone();
    const { unmount } = draw({ ...getDashboard(), shelfBoxes: [], binders: many(16 + STARTER_ROOM_NARROW) });
    expect(screen.getByRole("link", { name: INVENTORY_STARTER })).toBeTruthy();
    unmount();
    draw({ ...getDashboard(), shelfBoxes: [], binders: many(16 + STARTER_ROOM_NARROW + 1) });
    expect(screen.queryByRole("link", { name: INVENTORY_STARTER })).toBeNull();
  });

  it(`a board names its first ${NEED_CHIPS} needs again as rows of their own, for a phone's thumb, then how many more`, () => {
    const data = getDashboard();
    draw(data);
    const board = screen.getAllByRole("article").find((a) => a.textContent?.includes("Need:"))!;
    const rows = within(board).getByRole("list");
    const chips = within(rows).getAllByRole("link");
    expect(chips).toHaveLength(NEED_CHIPS);
    expect(chips[0].className).toContain("min-h-11");
    // The same cards as the wider line's first needs, opening the same panels.
    const line = within(board).getAllByRole("link").filter((l) => !rows.contains(l) && l.getAttribute("href")?.includes("detail="));
    expect(chips.map((c) => c.getAttribute("href"))).toEqual(line.slice(0, NEED_CHIPS).map((l) => l.getAttribute("href")));
    expect(rows.parentElement!.className).toContain("sm:hidden");
  });

  it("card links read as links at rest: underlined before any hover", () => {
    draw(getDashboard());
    const board = screen.getAllByRole("article").find((a) => a.textContent?.includes("Need:"))!;
    const need = within(board).getAllByRole("link").find((l) => l.getAttribute("href")?.includes("detail="))!;
    expect(need.className).toMatch(/(^| )underline( |$)/);
    const order = within(screen.getByRole("region", { name: "Out the Door" }))
      .getAllByRole("link")
      .find((l) => !l.getAttribute("aria-hidden") && l.getAttribute("href")?.includes("detail="))!;
    expect(order.className).toMatch(/(^| )underline( |$)/);
  });
});

describe("NEO-853, NEO-912: the stat widgets beside the lead", () => {
  // happy-dom has no layout, and its window is wide: stack the page, where every widget draws unmeasured.
  // The measured fit is `TopBand.test.tsx`'s.
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const totals = (over: Partial<NonNullable<DashboardData["salesTotals"]>> = {}) => ({
    today: { cents: 4250, orders: 3, more: false },
    week: { cents: 31000, orders: 11, more: false },
    ...over,
  });
  const zero = { cents: 0, orders: 0, more: false };
  const widgets = () => {
    const list = screen.getByRole("list", { name: "Totals" });
    return within(list)
      .getAllByRole("listitem")
      .map((li) => (li.textContent ?? "").trim());
  };
  /** An account with nothing on the boards and nothing up top but what the test brings. */
  const noBoards = (): DashboardData => {
    const data = getDashboard();
    return { ...data, binders: bindersOf(data).filter((b) => !b.checklist), building: [] };
  };
  /** With no order to ship there is no problem order: a box with unlisted cards brings Needs a Look. */
  const BOX = { unlistedBoxes: [{ id: "box-show", name: "Show box", unlisted: 5 }] };
  const look = () => screen.getByRole("region", { name: "Needs a Look" });
  const hopperRegion = () => screen.getByRole("region", { name: "In the Hopper" });

  it("with an order to ship: sales today, sales this week, runs sorted this week, runs sorted today, in that order", () => {
    draw({ ...getDashboard(), salesTotals: totals(), intake: { ...getDashboard().intake, sortedThisWeek: 6, sortedToday: 2 } });
    expect(widgets()).toEqual(["$42.50 3 orders sold today", "$310.00 11 orders sold this week", "6 runs sorted this week", "2 runs sorted today"]);
  });

  it("reads one as one, and a read that stopped early as a floor", () => {
    draw({
      ...getDashboard(),
      salesTotals: totals({ today: { cents: 1000, orders: 1, more: false }, week: { cents: 99900, orders: 300, more: true } }),
      intake: { ...getDashboard().intake, sortedThisWeek: 1, sortedToday: 1 },
    });
    expect(widgets()).toEqual(["$10.00 1 order sold today", "$999.00+ 300+ orders sold this week", "1 run sorted this week", "1 run sorted today"]);
  });

  it("a widget whose number is zero is not drawn", () => {
    draw({
      ...getDashboard(),
      salesTotals: totals({ today: zero }),
      intake: { ...getDashboard().intake, sortedThisWeek: 4, sortedToday: 0 },
    });
    expect(widgets()).toEqual(["$310.00 11 orders sold this week", "4 runs sorted this week"]);
  });

  it("nothing sold and nothing sorted: no widgets at all, no list", () => {
    draw({ ...getDashboard(), salesTotals: { today: zero, week: zero }, intake: { ...getDashboard().intake, sortedThisWeek: 0, sortedToday: 0 } });
    expect(screen.queryByRole("list", { name: "Totals" })).toBeNull();
  });

  it("the side column's order: the hopper, then the widgets; Out the Door leads, Needs a Look stands above", () => {
    draw({ ...getDashboard(), salesTotals: totals() });
    const list = screen.getByRole("list", { name: "Totals" });
    const door = screen.getByRole("region", { name: "Out the Door" });
    expect(before(look(), door)).toBe(true);
    expect(before(door, hopperRegion())).toBe(true);
    expect(before(hopperRegion(), list)).toBe(true);
  });

  it("the hopper does not repeat the week's score the widget shows", () => {
    draw({ ...getDashboard(), salesTotals: totals() });
    expect(within(hopperRegion()).queryByText(/sorted this week/)).toBeNull();
    expect(screen.getAllByText(/runs sorted this week/)).toHaveLength(1);
  });

  it("with only runs sorted and nothing open, the hopper is not drawn, and the widgets carry the score", () => {
    draw({
      ...getDashboard(),
      salesTotals: totals(),
      intake: { ...NO_INTAKE, sortedThisWeek: 2, sortedToday: 1 },
    });
    expect(screen.queryByRole("region", { name: "In the Hopper" })).toBeNull();
    expect(widgets()).toEqual(["$42.50 3 orders sold today", "$310.00 11 orders sold this week", "2 runs sorted this week", "1 run sorted today"]);
  });

  it("the sales totals not answered (or never asked): no widgets, runs ones included, and the hopper still holds only its actions", () => {
    const { salesTotals: _unused, ...rest } = getDashboard();
    void _unused;
    draw(rest);
    expect(screen.queryByRole("list", { name: "Totals" })).toBeNull();
    expect(within(hopperRegion()).queryByText(/sorted this week/)).toBeNull();
  });

  it("the demo shows the widgets, its numbers in step with its orders", () => {
    const data = getDashboard();
    draw(data);
    expect(widgets()).toEqual(["$38.50 2 orders sold today", "$164.25 9 orders sold this week", "3 runs sorted this week", "1 run sorted today"]);
    const sold = data.salesTotals!;
    const orderedToday = data.sales!.unshipped.filter((o) => o.daysSinceSold === 0).length;
    expect(sold.today.orders).toBe(orderedToday);
    expect(sold.week.orders).toBeGreaterThanOrEqual(data.sales!.unshipped.length);
    expect(sold.week.cents).toBeGreaterThanOrEqual(sold.today.cents);
  });

  it("with no order to ship the boards lead and the widgets fill beside them, the hopper first", () => {
    const data = getDashboard();
    draw({ ...data, ...BOX, sales: { ...data.sales!, unshipped: [] }, salesTotals: totals() });
    expect(widgets()).toEqual(["$42.50 3 orders sold today", "$310.00 11 orders sold this week", "3 runs sorted this week", "1 run sorted today"]);
    const list = screen.getByRole("list", { name: "Totals" });
    const board = screen.getByRole("region", { name: "On the Bubble" });
    expect(before(look(), board)).toBe(true);
    expect(before(board, hopperRegion())).toBe(true);
    expect(before(hopperRegion(), list)).toBe(true);
    expect(screen.getByText("All shipped. Nice!")).toBeTruthy();
    // The hopper keeps no score of its own, with or without an order to ship.
    expect(within(hopperRegion()).queryByText(/sorted this week/)).toBeNull();
  });

  it("all shipped and no boards: the all-shipped tile leads and the widgets fill beside it", () => {
    const data = noBoards();
    draw({ ...data, ...BOX, sales: { ...data.sales!, unshipped: [] }, salesTotals: totals() });
    expect(heading("On the Bubble")).toBeNull();
    const tile = screen.getByRole("region", { name: "Out the Door" });
    expect(within(tile).getByText("All shipped. Nice!")).toBeTruthy();
    expect(widgets()).toEqual(["$42.50 3 orders sold today", "$310.00 11 orders sold this week", "3 runs sorted this week", "1 run sorted today"]);
    expect(before(look(), tile)).toBe(true);
    expect(before(tile, screen.getByRole("list", { name: "Totals" }))).toBe(true);
    // The band's columns are the all-shipped lead's: the same split as Out the Door's.
    expect(tile.parentElement?.parentElement?.className).toContain("lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]");
  });

  it("beside the boards, the column is the boards' 22rem one", () => {
    const data = getDashboard();
    draw({ ...data, sales: { ...data.sales!, unshipped: [] }, salesTotals: totals() });
    const board = screen.getByRole("region", { name: "On the Bubble" });
    expect(board.parentElement?.parentElement?.className).toContain("lg:grid-cols-[minmax(0,1fr)_22rem]");
  });

  it("an account with no sales falls through to the runs widgets, beside the boards", () => {
    const data = getDashboard();
    draw({ ...data, sales: null, salesTotals: { today: zero, week: zero } });
    expect(heading("Out the Door")).toBeNull();
    expect(widgets()).toEqual(["3 runs sorted this week", "1 run sorted today"]);
  });

  it("an account with no sales and no runs sorted draws no widgets, only what it has to do", () => {
    const data = getDashboard();
    draw({ ...data, ...BOX, sales: null, salesTotals: { today: zero, week: zero }, intake: { ...data.intake, sortedThisWeek: 0, sortedToday: 0 } });
    expect(screen.queryByRole("list", { name: "Totals" })).toBeNull();
    expect(look()).toBeTruthy();
    expect(hopperRegion()).toBeTruthy();
  });

  it("with no lead at all (no sales, no board) there is nothing to match: only the hopper, narrow, and no widgets", () => {
    const data = noBoards();
    draw({ ...data, ...BOX, sales: null, salesTotals: totals() });
    expect(screen.queryByRole("list", { name: "Totals" })).toBeNull();
    expect(screen.queryByText(/sorted this week/)).toBeNull();
    expect(before(look(), hopperRegion())).toBe(true);
    const band = hopperRegion().closest(".grid")!;
    expect(band.contains(look())).toBe(false);
    expect(band.className).toContain("max-w-2xl");
    expect(band.className).not.toContain("grid-cols");
  });

  it("a lead that settles on none leaves Needs a Look and the hopper where they are: the same elements, so a focused link keeps its focus", () => {
    const data = noBoards();
    const { rerender } = render(<DashboardScreen data={{ ...data, ...BOX, sales: { unshipped: [] }, salesTotals: totals() }} />, { wrapper });
    const lookBefore = look();
    const hopperBefore = hopperRegion();
    const link = within(hopperBefore).getAllByRole("link", { name: /Finish this run/ })[0];
    link.focus();
    expect(document.activeElement).toBe(link);
    rerender(<DashboardScreen data={{ ...data, ...BOX, sales: null, salesTotals: totals() }} />);
    expect(screen.queryByRole("region", { name: "Out the Door" })).toBeNull();
    expect(look()).toBe(lookBefore);
    expect(hopperRegion()).toBe(hopperBefore);
    expect(document.activeElement).toBe(link);
  });
});
