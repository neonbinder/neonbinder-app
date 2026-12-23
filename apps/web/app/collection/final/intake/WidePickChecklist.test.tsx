import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { getFunctionName } from "convex/server";
import { CollectionModeProvider } from "../mode";
import { DemoCollectionProvider } from "../data/demoStore";
import { PageApiContext, type PageApi } from "../pageApi";
import { MAIN_BINDER_ID, UNSORTED_BOX_ID } from "../store";
import WidePickChecklist from "./WidePickChecklist";

/**
 * NEO-939 — the list beside a wide-pick Add Cards run. The collector's shelf
 * is the demo store's; the panel's own paged reads are stood in for here.
 */
interface Feed {
  results: unknown[];
  status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
  loadMore: ReturnType<typeof vi.fn>;
}

const feeds = vi.hoisted(() => ({ current: new Map<string, unknown>(), asked: [] as string[], fail: new Set<string>() }));

function read(query: unknown, args: { variantId?: string }) {
  const name = getFunctionName(query as never).split(":")[1];
  const key = args.variantId ? `${name}:${args.variantId}` : name;
  feeds.asked.push(key);
  if (feeds.fail.has(key)) throw new Error("boom");
  return (feeds.current.get(key) ?? { results: [], status: "LoadingFirstPage", loadMore: () => {} }) as never;
}

vi.mock("convex/react", () => ({ usePaginatedQuery: (q: unknown, a: never) => read(q, a) }));
vi.mock("convex-helpers/react", () => ({ usePaginatedQuery: (q: unknown, a: never) => read(q, a) }));
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

function give(key: string, results: unknown[], status: Feed["status"] = "Exhausted") {
  const feed: Feed = { results, status, loadMore: vi.fn() };
  feeds.current.set(key, feed);
  return feed;
}

const node = (_id: string, name: string) => ({ _id, name });

const setRef = (sport = "Baseball", name = "Skyline") => ({
  _id: `set-${sport}-${name}`,
  name,
  season: "2031",
  sport: node(`sp-${sport}`, sport),
  year: node("y", "2031"),
  manufacturer: node("m", "Acme"),
});

const variantRef = (id: string, parallel?: string) => ({
  _id: id,
  level: parallel ? "insert" : "variantType",
  name: parallel ?? "Base",
  kind: parallel ? "parallel" : "base",
  variantType: parallel ? node("vt-p", "Parallels") : node(id, "Base"),
  insert: parallel ? node(id, parallel) : null,
  parallel: null,
  cardCount: null,
  baseCardCount: null,
});

const BASE = variantRef("v-base");
const GOLD = variantRef("v-gold", "Gold Foil");

const checklist = (variant = BASE, over: Record<string, unknown> = {}) => ({
  set: setRef(),
  variant,
  cards: 2,
  copies: 3,
  countCapped: false,
  ...over,
});

const card = (id: string, number: string, player: string, variant = BASE) => ({
  _id: id,
  cardNumber: number,
  sortOrder: Number(number),
  variantId: variant._id,
  features: [],
  listingTitle: `#${number}`,
  players: [{ _id: `p-${id}`, name: player }],
  teams: [],
  set: setRef(),
  variant,
});

const held = (cardId: string, homeId: string, variantId = "v-base") => ({
  _id: `copy-${cardId}-${homeId}`,
  cardId,
  variantId,
  setId: "set-Baseball-Skyline",
  homeId,
  quantity: 1,
  lastUpdated: 1,
});

const row = (id: string, number: string, player: string, variant = BASE, home = UNSORTED_BOX_ID) => ({
  card: card(id, number, player, variant),
  copies: [held(id, home, variant._id)],
});

const openCard = vi.fn();
const pageApi = { notify: vi.fn(), openCard, inform: vi.fn(), run: vi.fn() } as unknown as PageApi;

function ui(homeKind: "box" | "binder", title: string | null = "2031 Acme") {
  return (
    <Theme>
      <MemoryRouter initialEntries={["/inventory?tab=add"]}>
        <CollectionModeProvider mode="app" surface={homeKind === "box" ? "inventory" : "collection"}>
          <DemoCollectionProvider storageKey="nb-wide-pick-test">
            <PageApiContext.Provider value={pageApi}>
              <WidePickChecklist
                runId={"run1" as never}
                homeKind={homeKind}
                homeId={homeKind === "box" ? UNSORTED_BOX_ID : MAIN_BINDER_ID}
                title={title}
                selectedCardId={null}
              />
            </PageApiContext.Provider>
          </DemoCollectionProvider>
        </CollectionModeProvider>
      </MemoryRouter>
    </Theme>
  );
}

const panel = () => screen.getByRole("region", { name: "Checklist, 2031 Acme" });
const sectionButton = (name: RegExp | string) => screen.getByRole("button", { name });

beforeEach(() => {
  feeds.current.clear();
  feeds.fail.clear();
  feeds.asked.length = 0;
  window.sessionStorage.clear();
  window.localStorage.clear();
  openCard.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WidePickChecklist on a box run", () => {
  /** Sections wait to be opened: nothing comes near by itself. */
  let near: (() => void)[] = [];
  beforeEach(() => {
    near = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
        observe() {
          near.push(() => this.tell([{ isIntersecting: true }]));
        }
        disconnect() {}
      },
    );
  });

  it("shows In stock locked on: one group, unavailable, and no key or press moves it", () => {
    give("stockChecklists", [checklist()]);
    render(ui("box"));
    const group = within(panel()).getByRole("radiogroup", { name: "Show" });
    expect(group.closest("[aria-disabled='true']")).not.toBeNull();
    const inStock = within(group).getByRole("radio", { name: "In stock" });
    expect(inStock.getAttribute("aria-checked")).toBe("true");
    expect(inStock.getAttribute("tabindex")).toBe("0");
    fireEvent.click(within(group).getByRole("radio", { name: "All" }));
    inStock.focus();
    fireEvent.keyDown(inStock, { key: "ArrowRight" });
    fireEvent.keyDown(inStock, { key: "Home" });
    expect(inStock.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(inStock);
  });

  it("lists the checklists in stock, Base first, with what each holds, and reads no cards yet", () => {
    give("stockChecklists", [
      checklist(GOLD, { cards: 1, copies: 1 }),
      checklist(BASE, { cards: 500, copies: 640, countCapped: true }),
    ]);
    render(ui("box"));
    const buttons = screen.getAllByRole("button", { name: /^2031 Skyline/ });
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "2031 Skyline, Baseball, Acme",
      "2031 Skyline Gold Foil, Baseball, Acme",
    ]);
    expect(buttons.every((b) => b.getAttribute("aria-expanded") === "false")).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("2 checklists in stock");
    expect(within(panel()).getByText("At least 500 cards, 640 copies")).toBeTruthy();
    expect(within(panel()).getByText("1 card, 1 copy")).toBeTruthy();
    expect(feeds.asked.some((key) => key.startsWith("stockSectionCards"))).toBe(false);
  });

  it("keeps asking when a page comes back empty and not done", () => {
    const feed = give("stockChecklists", [], "CanLoadMore");
    render(ui("box"));
    expect(feed.loadMore).toHaveBeenCalledWith(20);
    expect(screen.getByRole("status").textContent).toBe("Dealing out the checklists…");
  });

  it("says so when nothing from the pick is in stock", () => {
    give("stockChecklists", []);
    render(ui("box"));
    expect(screen.getByRole("status").textContent).toBe("Nothing from this pick is in stock yet.");
  });

  it("reads a section's cards when it is scrolled near, or opened by hand", () => {
    give("stockChecklists", [checklist(), checklist(GOLD)]);
    give("stockSectionCards:v-base", [row("c2", "2", "Pat Example"), row("c1", "1", "Sam Sample")]);
    give("stockSectionCards:v-gold", [row("g1", "1", "Sam Sample", GOLD)]);
    render(ui("box"));

    act(() => near[0]());
    const list = screen.getByRole("list", { name: "Quantities, 2031 Skyline" });
    // Checklist order, and each row named in full.
    expect(within(list).getAllByRole("textbox").map((field) => field.getAttribute("aria-label"))).toEqual([
      "Quantity of 2031 Skyline #1 Sam Sample",
      "Quantity of 2031 Skyline #2 Pat Example",
    ]);
    expect(feeds.asked).not.toContain("stockSectionCards:v-gold");

    const gold = sectionButton("2031 Skyline Gold Foil, Baseball, Acme");
    fireEvent.click(gold);
    expect(gold.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("list", { name: "Quantities, 2031 Skyline Gold Foil" })).toBeTruthy();
    fireEvent.click(gold);
    expect(screen.queryByRole("list", { name: "Quantities, 2031 Skyline Gold Foil" })).toBeNull();
  });

  it("asks for every page of a section before drawing its rows", () => {
    give("stockChecklists", [checklist()]);
    const feed = give("stockSectionCards:v-base", [], "CanLoadMore");
    render(ui("box"));
    fireEvent.click(sectionButton(/^2031 Skyline, /));
    expect(feed.loadMore).toHaveBeenCalledWith(50);
    expect(within(panel()).getByText("Dealing out the checklist…")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Quantities, 2031 Skyline" })).toBeNull();
  });

  it("a section with nothing left says so", () => {
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", []);
    render(ui("box"));
    fireEvent.click(sectionButton(/^2031 Skyline, /));
    expect(within(panel()).getByText("Nothing from this checklist is in stock yet.")).toBeTruthy();
  });

  it("opens a card with its own section's cards to step through", () => {
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample"), row("c2", "2", "Pat Example")]);
    render(ui("box"));
    fireEvent.click(sectionButton(/^2031 Skyline, /));
    fireEvent.click(screen.getByRole("button", { name: "Details for 2031 Skyline #1 Sam Sample" }));
    expect(openCard).toHaveBeenCalledWith("c1", expect.objectContaining({ list: ["c1", "c2"] }));
  });

  it("keeps the keyboard when a row leaves, then when its section does", () => {
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample"), row("c2", "2", "Pat Example")]);
    const view = render(ui("box"));
    const toggle = sectionButton(/^2031 Skyline, /);
    fireEvent.click(toggle);

    screen.getByRole("textbox", { name: "Quantity of 2031 Skyline #2 Pat Example" }).focus();
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample")]);
    view.rerender(ui("box"));
    expect(document.activeElement).toBe(toggle);

    screen.getByRole("textbox", { name: "Quantity of 2031 Skyline #1 Sam Sample" }).focus();
    give("stockChecklists", []);
    view.rerender(ui("box"));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Checklist, 2031 Acme" }));
  });

  it("a section that can't be read says so and offers another go, leaving the list up", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    give("stockChecklists", [checklist(), checklist(GOLD)]);
    feeds.fail.add("stockSectionCards:v-base");
    render(ui("box"));
    fireEvent.click(sectionButton("2031 Skyline, Baseball, Acme"));
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load the cards in 2031 Skyline.");
    expect(sectionButton("2031 Skyline Gold Foil, Baseball, Acme")).toBeTruthy();

    feeds.fail.clear();
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample")]);
    fireEvent.click(screen.getByRole("button", { name: "Try again to load 2031 Skyline" }));
    expect(screen.getByRole("list", { name: "Quantities, 2031 Skyline" })).toBeTruthy();
    quiet.mockRestore();
  });

  it("two sports with one title are told apart", () => {
    give("stockChecklists", [checklist(), checklist(variantRef("v-other"), { set: setRef("Football") })]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample")]);
    render(ui("box"));
    fireEvent.click(sectionButton("2031 Skyline, Baseball, Acme"));
    expect(screen.getByRole("list", { name: "Quantities, 2031 Skyline, Baseball, Acme" })).toBeTruthy();
  });
});

describe("WidePickChecklist on a binder run", () => {
  it("lists only what this run saved, by checklist, with the run's binder's lines", () => {
    give("savedRunCards", [
      { card: card("g1", "1", "Sam Sample", GOLD), copies: [held("g1", MAIN_BINDER_ID, "v-gold")] },
      // A line in another binder is not this run's.
      {
        card: card("c2", "2", "Pat Example"),
        copies: [held("c2", MAIN_BINDER_ID), held("c2", "binder-elsewhere")],
      },
    ]);
    render(ui("binder"));
    expect(screen.getByRole("status").textContent).toBe("2 cards saved in this run");
    expect(screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
      "2031 SkylineBaseball, Acme",
      "2031 Skyline Gold FoilBaseball, Acme",
    ]);
    const base = screen.getByRole("list", { name: "Saved cards, 2031 Skyline" });
    expect(within(base).getAllByRole("button", { name: /^Have 2031 Skyline #2 Pat Example/ })).toHaveLength(1);
    expect(screen.getByRole("list", { name: "Saved cards, 2031 Skyline Gold Foil" })).toBeTruthy();
    // No stock filter on a binder run.
    expect(screen.queryByRole("radiogroup", { name: "Show" })).toBeNull();
  });

  it("loading, then empty", () => {
    give("savedRunCards", [], "LoadingFirstPage");
    const view = render(ui("binder"));
    expect(screen.getByRole("status").textContent).toBe("Dealing out the saved cards…");
    give("savedRunCards", []);
    view.rerender(ui("binder"));
    expect(screen.getByRole("status").textContent).toBe("No cards saved from this run yet.");
  });

  it("keeps the keyboard when a saved card leaves", () => {
    const both = [
      { card: card("c1", "1", "Sam Sample"), copies: [held("c1", MAIN_BINDER_ID)] },
      { card: card("c2", "2", "Pat Example"), copies: [held("c2", MAIN_BINDER_ID)] },
    ];
    give("savedRunCards", both);
    const view = render(ui("binder"));
    screen.getByRole("button", { name: "Details for 2031 Skyline #2 Pat Example" }).focus();
    give("savedRunCards", [both[0]]);
    view.rerender(ui("binder"));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 4, name: /^2031 Skyline/ }));
  });

  it("a list that can't be read says so under the heading", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    feeds.fail.add("savedRunCards");
    render(ui("binder"));
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load this list.");
    expect(screen.getByRole("button", { name: "Try again to load this list" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Checklist, 2031 Acme" })).toBeTruthy();
    quiet.mockRestore();
  });
});
