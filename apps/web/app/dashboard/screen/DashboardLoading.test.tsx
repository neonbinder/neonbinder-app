/**
 * NEO-845 — the dashboard fills in section by section. `data.loading` names
 * the sections still waiting on their data; each draws a quiet skeleton and
 * nothing of its content (never "Nothing to ship.", "All shipped" or a count of
 * 0), the greeting draws at once, one lead skeleton holds the band's place
 * until the lead rule can be decided, and an empty answer simply removes the
 * skeleton. The demo has no `loading`, so it is untouched (`DashboardScreen.test.tsx`).
 */

import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDashboard, type DashboardData, type DashSection } from "../fake-data";
import { CrewProvider, type Crew } from "./crew";
import DashboardScreen from "./DashboardScreen";
import { MlbReviewProvider, type MlbReviewCounts } from "./mlbReview";
import { SetsToBuildProvider } from "./setsToBuild";

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={["/dashboard"]}>{children}</MemoryRouter>;
}

function draw(loading: DashSection[], over: Partial<DashboardData> = {}) {
  return render(<DashboardScreen data={{ ...getDashboard(), ...over, loading: new Set(loading) }} />, { wrapper });
}

const heading = (name: string) => screen.queryByRole("heading", { name, level: 2 });
const ALL: DashSection[] = [
  "summary",
  "sync",
  "sales",
  "boards",
  "hopper",
  "look",
  "binders",
  "couldFit",
  "chase",
  "pulls",
  "listings",
  "rail",
  "news",
];

afterEach(cleanup);

describe("DashboardScreen while sections load", () => {
  it("draws the greeting at once, one polite status for the page, and no section's content", () => {
    draw(ALL);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back, slugger." })).toBeTruthy();
    const status = screen.getAllByRole("status");
    expect(status).toHaveLength(1);
    expect(status[0]!.textContent).toBe("Loading your dashboard.");
    for (const name of ["Out the Door", "On the Bubble", "The Chase", "Fresh Pulls", "New Listings", "Odds and Ends", "New on NeonBinder", "Sync status"]) {
      expect(heading(name), name).toBeNull();
    }
    // The binders are certain to show, so their own heading stands over the blank spines, the section marked busy.
    expect(heading("Your binders and boxes")).not.toBeNull();
    expect(screen.getByRole("region", { name: "Your binders and boxes" }).getAttribute("aria-busy")).toBe("true");
  });

  it("never reads as empty while it loads: no 'Nothing to ship.', 'All shipped' or 0 for the sales, the boards or the summary", () => {
    const { container } = draw(ALL, { sales: null, building: [], wantList: [], binders: [] });
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Nothing to ship/);
    expect(text).not.toMatch(/All shipped/);
    expect(text).not.toMatch(/right where you left them/);
  });

  it("the status line says it once while anything loads, and goes quiet when nothing does", () => {
    draw(["chase"]);
    expect(screen.getAllByText("Loading your dashboard.")).toHaveLength(1);
    cleanup();
    draw([]);
    expect(screen.queryByText("Loading your dashboard.")).toBeNull();
  });

  it("one slow section leaves every other filled: the chase pending, the rest drawn", () => {
    draw(["chase"]);
    expect(heading("The Chase")).toBeNull();
    for (const name of ["Out the Door", "On the Bubble", "Fresh Pulls", "New Listings", "Odds and Ends", "New on NeonBinder", "Your binders and boxes"]) {
      expect(heading(name), name).not.toBeNull();
    }
  });

  it("each of the other sections held pending alone leaves the rest drawn", () => {
    const names: Array<[DashSection, string]> = [
      ["pulls", "Fresh Pulls"],
      ["listings", "New Listings"],
      ["rail", "Odds and Ends"],
      ["news", "New on NeonBinder"],
      ["sync", "Sync status"],
      ["boards", "On the Bubble"],
      ["hopper", "In the Hopper"],
    ];
    for (const [section, own] of names) {
      const { unmount } = draw([section]);
      expect(heading(own), `${section} hides ${own}`).toBeNull();
      expect(heading("The Chase"), `${section} keeps the chase`).not.toBeNull();
      expect(heading("Your binders and boxes"), `${section} keeps the binders`).not.toBeNull();
      unmount();
    }
  });

  it("sales pending shows neither 'Nothing to ship.' nor Out the Door, only a lead skeleton; the summary waits too", () => {
    const { container } = draw(["sales", "summary", "look"], { sales: { unshipped: [] } });
    expect(heading("Out the Door")).toBeNull();
    expect(container.textContent).not.toMatch(/Nothing to ship/);
    expect(heading("On the Bubble")).toBeNull();
  });

  it("an answer of nothing removes the skeleton and draws nothing in its place", () => {
    const { container } = draw([], { newListings: [], additions: [], sales: null });
    expect(container.querySelector("[aria-hidden='true'].bg-raised")).toBeNull();
    expect(heading("New Listings")).toBeNull();
    expect(heading("Fresh Pulls")).toBeNull();
    expect(heading("Out the Door")).toBeNull();
  });

  it("with orders to ship the sales lead once they have answered, the boards still loading below", () => {
    draw(["boards"]);
    expect(heading("Out the Door")).not.toBeNull();
    expect(heading("On the Bubble")).toBeNull();
  });

  it("New on NeonBinder does not lead until everything up top has answered", () => {
    const empty: Partial<DashboardData> = {
      sales: null,
      building: [],
      syncStatus: null,
      intake: { total: 0, needsYou: 0, unidentified: 0, uploads: [], sortedThisWeek: 0, sortedToday: 0 },
      unlistedBoxes: [],
      // No board either: a smart binder's checklist is a board.
      binders: (getDashboard().binders ?? []).map((b) => ({ ...b, checklist: null })),
    };
    const waiting = draw(["sales"], empty);
    expect(heading("New on NeonBinder")).not.toBeNull();
    const news = heading("New on NeonBinder")!;
    const binders = heading("Your binders and boxes")!;
    // Undecided: the news keeps its place below, never above the binders, so nothing drawn swaps places.
    expect(news.compareDocumentPosition(binders) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    waiting.unmount();
    draw([], empty);
    const leading = heading("New on NeonBinder")!;
    expect(leading.compareDocumentPosition(heading("Your binders and boxes")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the one status also counts an admin's tiles: it stays until the MLB review counts and the sets-to-build count have answered", () => {
    const mlb = (loading: boolean): MlbReviewCounts => ({ players: undefined, teams: undefined, loading });
    const tree = (m: MlbReviewCounts, sets: { loading: true } | { count: number; truncated: boolean }) => (
      <MemoryRouter initialEntries={["/dashboard"]}>
        <MlbReviewProvider value={m}>
          <SetsToBuildProvider value={sets}>
            <DashboardScreen data={{ ...getDashboard(), loading: new Set<DashSection>() }} />
          </SetsToBuildProvider>
        </MlbReviewProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree(mlb(true), { loading: true }));
    expect(screen.getAllByRole("status").filter((el) => el.textContent === "Loading your dashboard.")).toHaveLength(1);
    // The MLB counts answered, the sets-to-build count has not.
    rerender(tree(mlb(false), { loading: true }));
    expect(screen.getAllByText("Loading your dashboard.")).toHaveLength(1);
    // The sets-to-build count answered, the MLB counts have not.
    rerender(tree(mlb(true), { count: 3, truncated: false }));
    expect(screen.getAllByText("Loading your dashboard.")).toHaveLength(1);
    rerender(tree(mlb(false), { count: 3, truncated: false }));
    expect(screen.queryByText("Loading your dashboard.")).toBeNull();
  });

  it("the binders region is the same element before and after the load: aria-busy goes, the heading stays", () => {
    const { rerender } = render(<DashboardScreen data={{ ...getDashboard(), loading: new Set<DashSection>(["binders"]) }} />, { wrapper });
    const before = screen.getByRole("region", { name: "Your binders and boxes" });
    const headingBefore = heading("Your binders and boxes");
    expect(before.getAttribute("aria-busy")).toBe("true");
    rerender(<DashboardScreen data={{ ...getDashboard(), loading: new Set<DashSection>() }} />);
    const after = screen.getByRole("region", { name: "Your binders and boxes" });
    expect(after).toBe(before);
    expect(after.hasAttribute("aria-busy")).toBe(false);
    expect(heading("Your binders and boxes")).toBe(headingBefore);
  });

  it("Sync status waits for what is open with the crew, so a set already reported never offers the report again", () => {
    const crew = (desk: Crew["desk"]): Crew => ({
      desk,
      openReportOf: () => null,
      awaitingOf: () => null,
      report: async () => ({ error: "" }),
      withdraw: async () => null,
    });
    const tree = (c: Crew) => (
      <MemoryRouter initialEntries={["/dashboard"]}>
        <CrewProvider value={c}>
          <DashboardScreen data={{ ...getDashboard(), loading: new Set<DashSection>() }} />
        </CrewProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree(crew(undefined)));
    expect(heading("Sync status")).toBeNull();
    expect(screen.getAllByText("Loading your dashboard.")).toHaveLength(1);
    rerender(tree(crew({ mine: [], mineOpen: 0, mineMore: 0, waiting: null, waitingMore: false })));
    expect(heading("Sync status")).not.toBeNull();
    expect(screen.queryByText("Loading your dashboard.")).toBeNull();
  });

  it("an account with no binders draws no binders region once loaded", () => {
    draw([], { binders: [] });
    expect(screen.queryByRole("region", { name: /Your binders/ })).toBeNull();
  });
});

describe("NEO-912: the side column while its parts load", () => {
  // happy-dom has no layout, and its window is wide: stack the page, where every widget draws unmeasured.
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const totals = (week = 31000) => ({ today: { cents: 0, orders: 0, more: false }, week: { cents: week, orders: week > 0 ? 11 : 0, more: false } });
  const NO_INTAKE = { total: 0, needsYou: 0, unidentified: 0, uploads: [], sortedThisWeek: 2, sortedToday: 0 };
  /** Boards lead (nothing to ship), and nothing needs a look or sits in the hopper: no actions. */
  const BOARDS_ONLY: Partial<DashboardData> = { sales: { unshipped: [] }, intake: NO_INTAKE, unlistedBoxes: [] };
  const COLUMNS_22 = "lg:grid-cols-[minmax(0,1fr)_22rem]";
  const COLUMNS_SHIP = "lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]";
  /** The band (the one `relative grid`; another grid lower on the page uses the same columns). */
  const band = (container: HTMLElement, columns: string) => container.querySelector(`.relative.grid[class*='${columns}']`);
  const totalsList = () => screen.queryByRole("list", { name: "Totals" });

  it("the stat widgets draw once the hopper has answered, and not before", () => {
    draw([]);
    expect(totalsList()).not.toBeNull();
    cleanup();
    draw(["hopper"]);
    expect(totalsList()).toBeNull();
    cleanup();
    // NEO-982: Needs a Look is above the band, so it can push no widget out and holds none back.
    draw(["look"]);
    expect(totalsList()).not.toBeNull();
    cleanup();
    draw(["hopper", "look"]);
    expect(totalsList()).toBeNull();
  });

  it("NEO-982: Needs a Look holds no place while it loads, then arrives first after the greeting with the band untouched", () => {
    const data = { ...getDashboard(), loading: new Set<DashSection>(["look"]) };
    const { rerender, container } = render(<DashboardScreen data={data} />, { wrapper });
    expect(screen.queryByRole("region", { name: "Needs a Look" })).toBeNull();
    expect(container.querySelector("[aria-hidden='true'].bg-raised")).toBeNull();
    const door = screen.getByRole("region", { name: "Out the Door" });
    rerender(<DashboardScreen data={{ ...data, loading: new Set<DashSection>() }} />);
    expect(container.querySelector("header")!.nextElementSibling).toBe(screen.getByRole("region", { name: "Needs a Look" }));
    expect(screen.getByRole("region", { name: "Out the Door" })).toBe(door);
  });

  it("a hopper that answers last brings its runs without pushing a drawn widget out: the widgets wait for it", () => {
    const data = { ...getDashboard(), loading: new Set<DashSection>(["hopper"]) };
    const { rerender } = render(<DashboardScreen data={data} />, { wrapper });
    expect(totalsList()).toBeNull();
    rerender(<DashboardScreen data={{ ...data, loading: new Set<DashSection>() }} />);
    const list = within(totalsList()!);
    expect(list.getAllByRole("listitem").length).toBeGreaterThan(0);
  });

  it("boards leading, the totals unanswered, no actions: the side column is reserved; it ends when the totals answer with nothing to show", () => {
    const { rerender, container } = render(<DashboardScreen data={{ ...getDashboard(), ...BOARDS_ONLY, salesTotals: undefined, loading: new Set<DashSection>() }} />, { wrapper });
    expect(screen.queryByRole("region", { name: "In the Hopper" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Needs a Look" })).toBeNull();
    const held = band(container, COLUMNS_22);
    expect(held).not.toBeNull();
    expect(totalsList()).toBeNull();
    // The totals answer: nothing sold, and the intake offers nothing either way, so no widgets are on offer and the boards widen.
    rerender(
      <DashboardScreen
        data={{ ...getDashboard(), ...BOARDS_ONLY, intake: { ...NO_INTAKE, sortedThisWeek: 0 }, salesTotals: totals(0), loading: new Set<DashSection>() }}
      />,
    );
    expect(band(container, COLUMNS_22)).toBeNull();
    expect(totalsList()).toBeNull();
  });

  it("the demo has no loading, so nothing is held: no totals, no hold", () => {
    const { container } = render(<DashboardScreen data={{ ...getDashboard(), ...BOARDS_ONLY, intake: { ...NO_INTAKE, sortedThisWeek: 0 }, salesTotals: undefined }} />, { wrapper });
    expect(band(container, COLUMNS_22)).toBeNull();
  });

  it("the boards answering last with widgets on offer: the lead skeleton already stands beside the column, and the band is the same element after", () => {
    const base = { ...getDashboard(), ...BOARDS_ONLY, salesTotals: totals() };
    const { rerender, container } = render(<DashboardScreen data={{ ...base, loading: new Set<DashSection>(["boards"]) }} />, { wrapper });
    // The skeleton leads, ordered as a ship lead until the boards decide.
    const skeletonBand = band(container, COLUMNS_SHIP);
    expect(skeletonBand).not.toBeNull();
    expect(totalsList()).toBeNull();
    rerender(<DashboardScreen data={{ ...base, loading: new Set<DashSection>() }} />);
    // The boards lead with their own column; the widgets fill beside them.
    expect(band(container, COLUMNS_22)).toBe(skeletonBand);
    expect(totalsList()).not.toBeNull();
  });
});
