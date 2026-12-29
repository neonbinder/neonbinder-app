import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { getFunctionName } from "convex/server";
import { CollectionModeProvider } from "../mode";
import { DemoCollectionProvider } from "../data/demoStore";
import { PageApiContext, type PageApi } from "../pageApi";
import { MAIN_BINDER_ID, UNSORTED_BOX_ID } from "../store";
import WidePickChecklist, { checklistName, WATCHED_CARDS, type SavedRow } from "./WidePickChecklist";

/**
 * NEO-939 — the list beside a wide-pick Add Cards run. The collector's shelf
 * is the demo store's; the panel's one-off reads and the watched cards' own
 * lines are stood in for here.
 */
interface Args {
  variantId?: string;
  cardId?: string;
  pairId?: string;
  paginationOpts?: { numItems: number; cursor: string | null };
}

const server = vi.hoisted(() => ({
  /** Read by name, or name and the id it is asked about. */
  answers: new Map<string, (args: unknown) => Promise<unknown>>(),
  asked: [] as string[],
  /** `copiesOf` by card; a card with no entry is still loading. */
  lines: new Map<string, unknown[]>(),
  watched: new Set<string>(),
}));

vi.mock("convex/react", () => {
  const convex = {
    query: (query: never, args: Args) => {
      const name = getFunctionName(query).split(":")[1];
      const id = args.variantId ?? args.cardId ?? args.pairId;
      const key = id ? `${name}:${id}` : name;
      server.asked.push(key);
      return server.answers.get(key)?.(args) ?? new Promise(() => {});
    },
  };
  return { useConvex: () => convex };
});
vi.mock("../data/store", async (original) => ({
  ...(await original<typeof import("../data/store")>()),
  useCopiesOf: (cardId: string) => {
    server.watched.add(cardId);
    return server.lines.get(cardId);
  },
}));
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

/** A paged read's answer, over as many pages as given. */
function give(key: string, ...pages: unknown[][]) {
  server.answers.set(key, async (args) => {
    const at = Number((args as Args).paginationOpts?.cursor ?? 0);
    return { page: pages[at] ?? [], isDone: at >= pages.length - 1, continueCursor: String(at + 1), state: "ok" };
  });
}
/** A read of one thing again. */
function answer(key: string, value: Record<string, unknown>) {
  server.answers.set(key, async () => ({ state: "ok", ...value }));
}
/** A read that waits until the test says. */
function hold(key: string) {
  let resolve: (value: unknown) => void = () => {};
  server.answers.set(key, () => new Promise((done) => (resolve = done)));
  return (value: unknown) => act(async () => resolve(value));
}
function fail(key: string) {
  server.answers.set(key, async () => {
    throw new Error("boom");
  });
}
const asked = (key: string) => server.asked.filter((one) => one === key).length;
/** Lets every read that has been asked for answer. */
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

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

const saved = (pair: string, cardId: string, checklistId = "v-base", savedAt = 1) =>
  ({ pairId: pair, cardId, checklistId, savedAt }) as unknown as SavedRow;

/** A watched card's line, as the store reads it. */
const line = (cardId: string, over: Record<string, unknown> = {}) => ({
  id: `copy-${cardId}-${UNSORTED_BOX_ID}`,
  cardId,
  variantId: "v-base",
  setId: "set-Baseball-Skyline",
  homeId: UNSORTED_BOX_ID,
  homeKind: "box",
  quantity: 1,
  upForTrade: false,
  acquiredAt: "",
  notes: "",
  ...over,
});

const openCard = vi.fn();
const pageApi = { notify: vi.fn(), openCard, inform: vi.fn(), run: vi.fn() } as unknown as PageApi;

interface Shown {
  title?: string | null;
  savedRows?: SavedRow[];
  selectedCardId?: string | null;
}

function ui(homeKind: "box" | "binder", { title = "2031 Acme", savedRows = [], selectedCardId = null }: Shown = {}) {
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
                selectedCardId={selectedCardId}
                savedRows={savedRows}
              />
            </PageApiContext.Provider>
          </DemoCollectionProvider>
        </CollectionModeProvider>
      </MemoryRouter>
    </Theme>
  );
}

async function show(homeKind: "box" | "binder", over: Shown = {}) {
  const view = render(ui(homeKind, over));
  await settle();
  return {
    ...view,
    again: async (next: Shown = over) => {
      view.rerender(ui(homeKind, next));
      await settle();
    },
  };
}

const panel = () => screen.getByRole("region", { name: "Checklist, 2031 Acme" });
const sectionButton = (name: RegExp | string) => screen.getByRole("button", { name });
const open = async (name: RegExp | string) => {
  fireEvent.click(sectionButton(name));
  await settle();
};
const BASE_NAME = "2031 Skyline Base, Baseball, Acme";
const GOLD_NAME = "2031 Skyline Gold Foil, Baseball, Acme";
const quantities = () =>
  within(screen.getByRole("list", { name: "Quantities, 2031 Skyline Base" }))
    .getAllByRole("textbox")
    .map((field) => [field.getAttribute("aria-label"), (field as HTMLInputElement).value]);
const field = (who: string) => screen.getByRole("textbox", { name: `Quantity of 2031 Skyline ${who}` }) as HTMLInputElement;

beforeEach(() => {
  server.answers.clear();
  server.lines.clear();
  server.watched.clear();
  server.asked.length = 0;
  window.sessionStorage.clear();
  window.localStorage.clear();
  openCard.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("checklistName", () => {
  it("names a checklist as its matched tiles do, Base included", () => {
    expect(checklistName({ set: setRef() as never, variant: BASE as never }).title).toBe("2031 Skyline Base");
    expect(checklistName({ set: setRef() as never, variant: GOLD as never }).title).toBe("2031 Skyline Gold Foil");
  });

  it("takes the server's title when it sends one", () => {
    const named = checklistName({ set: setRef() as never, variant: GOLD as never, title: "2031 Skyline Foil (Gold)" });
    expect(named.title).toBe("2031 Skyline Foil (Gold)");
  });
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

  it("shows In stock locked on: the group and its radios say so, and no key or press moves it", async () => {
    give("stockChecklists", [checklist()]);
    await show("box");
    const group = within(panel()).getByRole("radiogroup", { name: "Show" });
    expect(group.getAttribute("aria-disabled")).toBe("true");
    for (const radio of within(group).getAllByRole("radio")) expect(radio.getAttribute("aria-disabled")).toBe("true");
    const inStock = within(group).getByRole("radio", { name: "In stock" });
    expect(inStock.getAttribute("aria-checked")).toBe("true");
    expect(inStock.getAttribute("tabindex")).toBe("0");
    expect(inStock.className).toContain("bg-button-neutral");
    fireEvent.click(within(group).getByRole("radio", { name: "All" }));
    inStock.focus();
    expect(fireEvent.keyDown(inStock, { key: "ArrowRight" })).toBe(false);
    expect(fireEvent.keyDown(inStock, { key: "Home" })).toBe(false);
    expect(inStock.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(inStock);
  });

  it("lists the checklists in stock, Base first, with what each holds, and reads no cards yet", async () => {
    give("stockChecklists", [
      checklist(GOLD, { cards: 1, copies: 1 }),
      checklist(BASE, { cards: 500, copies: 640, countCapped: true }),
    ]);
    await show("box");
    const buttons = screen.getAllByRole("button", { name: /^2031 Skyline/ });
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([BASE_NAME, GOLD_NAME]);
    expect(buttons.every((b) => b.getAttribute("aria-expanded") === "false")).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("2 checklists in stock");
    expect(within(panel()).getByText("At least 500 cards, 640 copies")).toBeTruthy();
    expect(within(panel()).getByText("1 card, 1 copy")).toBeTruthy();
    expect(server.asked).toEqual(["stockChecklists"]);
  });

  it("reads page after page, an empty one too, and shows nothing until the last is in", async () => {
    const release = hold("stockChecklists");
    await show("box");
    expect(screen.getByRole("status").textContent).toBe("Dealing out the checklists…");
    await release({ page: [], isDone: false, continueCursor: "1" });
    await release({ page: [checklist()], isDone: false, continueCursor: "2" });
    expect(screen.queryByRole("button", { name: BASE_NAME })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Dealing out the checklists…");
    await release({ page: [checklist(GOLD)], isDone: true, continueCursor: "3" });
    expect(screen.getByRole("status").textContent).toBe("2 checklists in stock");
    expect(asked("stockChecklists")).toBe(3);
  });

  it("says so when nothing from the pick is in stock", async () => {
    give("stockChecklists", []);
    await show("box");
    expect(screen.getByRole("status").textContent).toBe("Nothing from this pick is in stock yet.");
  });

  it("reads a section's cards once, when it is scrolled near or opened by hand", async () => {
    give("stockChecklists", [checklist(), checklist(GOLD)]);
    give("stockSectionCards:v-base", [row("c2", "2", "Pat Example")], [row("c1", "1", "Sam Sample")]);
    give("stockSectionCards:v-gold", [row("g1", "1", "Sam Sample", GOLD)]);
    const view = await show("box");

    await act(async () => near[0]());
    await settle();
    // Checklist order, and each row named in full.
    expect(quantities().map(([name]) => name)).toEqual([
      "Quantity of 2031 Skyline #1 Sam Sample",
      "Quantity of 2031 Skyline #2 Pat Example",
    ]);
    await view.again();
    expect(asked("stockSectionCards:v-base")).toBe(2);
    expect(asked("stockSectionCards:v-gold")).toBe(0);

    await open(GOLD_NAME);
    expect(sectionButton(GOLD_NAME).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("list", { name: "Quantities, 2031 Skyline Gold Foil" })).toBeTruthy();
    await open(GOLD_NAME);
    expect(screen.queryByRole("list", { name: "Quantities, 2031 Skyline Gold Foil" })).toBeNull();
  });

  it("asks for every page of a section before drawing its rows", async () => {
    give("stockChecklists", [checklist()]);
    const release = hold("stockSectionCards:v-base");
    await show("box");
    await open(BASE_NAME);
    await release({ page: [row("c1", "1", "Sam Sample")], isDone: false, continueCursor: "1" });
    expect(within(panel()).getByText("Dealing out the checklist…")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Quantities, 2031 Skyline Base" })).toBeNull();
    await release({ page: [], isDone: true, continueCursor: "2" });
    expect(quantities()).toHaveLength(1);
  });

  it("a section with nothing left says so", async () => {
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", []);
    await show("box");
    await open(BASE_NAME);
    expect(within(panel()).getByText("Nothing from this checklist is in stock yet.")).toBeTruthy();
  });

  it("opens a card with its own section's cards to step through", async () => {
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample"), row("c2", "2", "Pat Example")]);
    await show("box");
    await open(BASE_NAME);
    fireEvent.click(screen.getByRole("button", { name: "Details for 2031 Skyline #1 Sam Sample" }));
    expect(openCard).toHaveBeenCalledWith("c1", expect.objectContaining({ list: ["c1", "c2"] }));
  });

  it("a row worked in reads its own lines, shows a change at once, and takes a refused one back", async () => {
    give("stockChecklists", [checklist(BASE, { cards: 2, copies: 2 })]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample"), row("c2", "2", "Pat Example")]);
    const view = await show("box");
    await open(BASE_NAME);
    expect(server.watched.size).toBe(0);

    server.lines.set("c1", [line("c1")]);
    act(() => field("#1 Sam Sample").focus());
    expect([...server.watched]).toEqual(["c1"]);

    server.lines.set("c1", [line("c1", { quantity: 4 }), line("c1", { id: "in-a-binder", homeKind: "binder" })]);
    await view.again();
    expect(field("#1 Sam Sample").value).toBe("4");
    expect(within(panel()).getByText("2 cards, 5 copies")).toBeTruthy();

    server.lines.set("c1", [line("c1")]);
    await view.again();
    expect(field("#1 Sam Sample").value).toBe("1");
    expect(within(panel()).getByText("2 cards, 2 copies")).toBeTruthy();
    // No list is read again for it.
    expect(asked("stockChecklists")).toBe(1);
    expect(asked("stockSectionCards:v-base")).toBe(1);
    expect(asked("stockChecklist:v-base")).toBe(0);
  });

  it("the card whose drawer is open reads its own lines too", async () => {
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample")]);
    const view = await show("box");
    await open(BASE_NAME);
    server.lines.set("c1", [line("c1", { quantity: 3 })]);
    await view.again({ selectedCardId: "c1" });
    expect(field("#1 Sam Sample").value).toBe("3");
  });

  it("watches only the cards last worked in", async () => {
    const many = Array.from({ length: WATCHED_CARDS + 1 }, (_, i) => row(`c${i + 1}`, String(i + 1), "Sam Sample"));
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", many);
    const view = await show("box");
    await open(BASE_NAME);
    for (const input of screen.getAllByRole("textbox", { name: /^Quantity of/ })) act(() => input.focus());
    server.watched.clear();
    await view.again();
    expect(server.watched.size).toBe(WATCHED_CARDS);
    expect(server.watched.has("c1")).toBe(false);
  });

  it("keeps what was counted when a section is shut, and reads it again when opened", async () => {
    give("stockChecklists", [checklist(BASE, { cards: 1, copies: 1 })]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample")]);
    const view = await show("box");
    await open(BASE_NAME);
    server.lines.set("c1", [line("c1", { quantity: 3 })]);
    act(() => field("#1 Sam Sample").focus());
    await view.again();
    await open(BASE_NAME);
    expect(within(panel()).getByText("1 card, 3 copies")).toBeTruthy();
    await open(BASE_NAME);
    expect(asked("stockSectionCards:v-base")).toBe(2);
    expect(field("#1 Sam Sample").value).toBe("3");
  });

  it("keeps the keyboard when a row leaves, then when its section does", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    give("stockChecklists", [checklist()]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample"), row("c2", "2", "Pat Example")]);
    server.lines.set("c1", [line("c1")]);
    server.lines.set("c2", [line("c2")]);
    const view = await show("box");
    await open(BASE_NAME);
    const toggle = sectionButton(BASE_NAME);

    act(() => field("#2 Pat Example").focus());
    server.lines.set("c2", []);
    await view.again();
    expect(document.activeElement).toBe(toggle);
    // The list scrolls with the page, so where focus lands is brought into view.
    expect(scrolled.mock.contexts).toContain(toggle);

    act(() => field("#1 Sam Sample").focus());
    server.lines.set("c1", []);
    await view.again();
    expect(screen.queryByRole("button", { name: BASE_NAME })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Checklist, 2031 Acme" }));

    // Taken back (Undo): the card and its checklist come back.
    server.lines.set("c1", [line("c1")]);
    await view.again();
    expect(sectionButton(BASE_NAME)).toBeTruthy();
  });

  it("NEO-1073: a line raised since (the same pair, a later save) is read again", async () => {
    give("stockChecklists", [checklist(BASE, { cards: 1, copies: 1 })]);
    give("stockSectionCards:v-base", [row("c2", "2", "Pat Example")]);
    const view = await show("box", { savedRows: [saved("p0", "c2")] });
    server.asked.length = 0;
    answer("stockChecklist:v-base", { entry: checklist(BASE, { cards: 1, copies: 2 }) });
    answer("stockCard:c2", { row: row("c2", "2", "Pat Example") });
    await view.again({ savedRows: [saved("p0", "c2", "v-base", 2)] });
    expect(server.asked).toContain("stockChecklist:v-base");
  });

  it("a save reads only its checklist, and its card where the section is open, in the server's order", async () => {
    give("stockChecklists", [checklist(BASE, { cards: 1, copies: 1 }), checklist(GOLD, { cards: 1, copies: 1 })]);
    give("stockSectionCards:v-base", [row("c2", "2", "Pat Example")]);
    const before = [saved("p0", "c2")];
    const view = await show("box", { savedRows: before });
    await open(BASE_NAME);
    expect(asked("stockChecklist:v-base")).toBe(0);
    server.asked.length = 0;

    answer("stockChecklist:v-base", { entry: checklist(BASE, { cards: 2, copies: 2 }) });
    answer("stockCard:c1", { row: row("c1", "1", "Sam Sample") });
    await view.again({ savedRows: [...before, saved("p1", "c1")] });
    expect(server.asked).toEqual(["stockChecklist:v-base", "stockCard:c1"]);
    expect(quantities().map(([name]) => name)).toEqual([
      "Quantity of 2031 Skyline #1 Sam Sample",
      "Quantity of 2031 Skyline #2 Pat Example",
    ]);
    expect(within(panel()).getByText("2 cards, 2 copies")).toBeTruthy();

    // A section not open is only counted again.
    server.asked.length = 0;
    answer("stockChecklist:v-gold", { entry: checklist(GOLD, { cards: 2, copies: 2 }) });
    await view.again({ savedRows: [...before, saved("p1", "c1"), saved("p2", "g9", "v-gold")] });
    expect(server.asked).toEqual(["stockChecklist:v-gold"]);
  });

  it("a new checklist count is plain text; only the first answer and the empty line are announced", async () => {
    give("stockChecklists", [checklist()]);
    const view = await show("box");
    expect(screen.getByRole("status").textContent).toBe("1 checklist in stock");
    answer("stockChecklist:v-gold", { entry: checklist(GOLD) });
    await view.again({ savedRows: [saved("p1", "g1", "v-gold")] });
    expect(screen.getByRole("status").textContent).toBe("");
    expect(within(panel()).getByText("2 checklists in stock")).toBeTruthy();
  });

  it("a save landing while the first reads are under way is neither lost nor doubled", async () => {
    const list = hold("stockChecklists");
    answer("stockChecklist:v-gold", { entry: checklist(GOLD, { cards: 1, copies: 1 }) });
    const view = await show("box");
    await view.again({ savedRows: [saved("p1", "g1", "v-gold")] });
    await list({ page: [checklist()], isDone: true, continueCursor: "1" });
    expect(screen.getAllByRole("button", { name: /^2031 Skyline/ })).toHaveLength(2);

    const section = hold("stockSectionCards:v-base");
    await open(BASE_NAME);
    answer("stockChecklist:v-base", { entry: checklist() });
    answer("stockCard:c2", { row: row("c2", "2", "Pat Example") });
    await view.again({ savedRows: [saved("p1", "g1", "v-gold"), saved("p2", "c2")] });
    await section({ page: [row("c1", "1", "Sam Sample"), row("c2", "2", "Pat Example")], isDone: true, continueCursor: "1" });
    expect(quantities()).toHaveLength(2);
  });

  it("a new pick starts afresh and drops the old one's late answer", async () => {
    const first = hold("stockChecklists");
    const view = await show("box");
    give("stockChecklists", [checklist(GOLD)]);
    await view.again({ title: "2031 Other" });
    await first({ page: [checklist()], isDone: true, continueCursor: "1" });
    expect(screen.queryByRole("button", { name: BASE_NAME })).toBeNull();
    expect(sectionButton(GOLD_NAME)).toBeTruthy();
  });

  it("a list that can't be read says so, and Try again reads it again", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    fail("stockChecklists");
    await show("box");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load this list.");
    give("stockChecklists", [checklist()]);
    fireEvent.click(screen.getByRole("button", { name: "Try again to load this list" }));
    await settle();
    expect(sectionButton(BASE_NAME)).toBeTruthy();
    quiet.mockRestore();
  });

  it("a section that can't be read says so and offers another go, leaving the list up", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    give("stockChecklists", [checklist(), checklist(GOLD)]);
    fail("stockSectionCards:v-base");
    await show("box");
    await open(BASE_NAME);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load the cards in 2031 Skyline Base.");
    expect(sectionButton(GOLD_NAME)).toBeTruthy();

    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample")]);
    fireEvent.click(screen.getByRole("button", { name: "Try again to load 2031 Skyline Base" }));
    await settle();
    expect(quantities()).toHaveLength(1);
    quiet.mockRestore();
  });

  it("two sports with one title are told apart", async () => {
    give("stockChecklists", [checklist(), checklist(variantRef("v-other"), { set: setRef("Football") })]);
    give("stockSectionCards:v-base", [row("c1", "1", "Sam Sample")]);
    await show("box");
    await open(BASE_NAME);
    expect(screen.getByRole("list", { name: `Quantities, ${BASE_NAME}` })).toBeTruthy();
  });
});

describe("WidePickChecklist on a binder run", () => {
  const binderCard = (id: string, number: string, player: string) => ({
    card: card(id, number, player),
    copies: [held(id, MAIN_BINDER_ID)],
  });
  /** The same line the list was read with, live. */
  const binderLine = (cardId: string) =>
    line(cardId, { id: `copy-${cardId}-${MAIN_BINDER_ID}`, homeId: MAIN_BINDER_ID, homeKind: "binder" });
  const titles = () => screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent);

  it("lists only what this run saved, by checklist, with the run's binder's lines, wrapping its sublines", async () => {
    give("savedRunCards", [
      { card: card("g1", "1", "Sam Sample", GOLD), copies: [held("g1", MAIN_BINDER_ID, "v-gold")] },
      // A line in another binder is not this run's.
      {
        card: card("c2", "2", "Pat Example"),
        copies: [held("c2", MAIN_BINDER_ID), held("c2", "binder-elsewhere")],
      },
    ]);
    await show("binder");
    expect(screen.getByRole("status").textContent).toBe("2 cards saved in this run");
    expect(titles()).toEqual(["2031 Skyline BaseBaseball, Acme", "2031 Skyline Gold FoilBaseball, Acme"]);
    const base = screen.getByRole("list", { name: "Saved cards, 2031 Skyline Base" });
    expect(within(base).getAllByRole("button", { name: /^Have 2031 Skyline #2 Pat Example/ })).toHaveLength(1);
    expect(base.className).toContain("[&_[class*=truncate]]:whitespace-normal");
    expect(screen.getByRole("list", { name: "Saved cards, 2031 Skyline Gold Foil" })).toBeTruthy();
    // No stock filter on a binder run.
    expect(screen.queryByRole("radiogroup", { name: "Show" })).toBeNull();
  });

  it("heads a checklist with the title its saved card carries", async () => {
    give("savedRunCards", [{ ...binderCard("c1", "1", "Sam Sample"), title: "2031 Skyline Flagship" }]);
    await show("binder");
    expect(screen.getByRole("list", { name: "Saved cards, 2031 Skyline Flagship" })).toBeTruthy();
  });

  it("loading, then empty, then a count that is plain text", async () => {
    const release = hold("savedRunCards");
    const view = await show("binder");
    expect(screen.getByRole("status").textContent).toBe("Dealing out the saved cards…");
    await release({ page: [], isDone: true, continueCursor: "1" });
    expect(screen.getByRole("status").textContent).toBe("No cards saved from this run yet.");

    answer("savedRunCard:p1", { row: binderCard("c1", "1", "Sam Sample") });
    await view.again({ savedRows: [saved("p1", "c1")] });
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.getByText("1 card saved in this run")).toBeTruthy();
    expect(server.asked).toEqual(["savedRunCards", "savedRunCard:p1"]);
  });

  it("says so when none of the run's saved cards are in a binder any more", async () => {
    give("savedRunCards", []);
    const view = await show("binder", { savedRows: [saved("p1", "c1")] });
    expect(screen.getByRole("status").textContent).toBe("None of this run's cards are in a binder now.");

    // Undone: nothing is saved in the run at all.
    await view.again({ savedRows: [] });
    expect(screen.getByRole("status").textContent).toBe("No cards saved from this run yet.");
  });

  it("says so once the last listed card leaves its binder", async () => {
    give("savedRunCards", [binderCard("c1", "1", "Sam Sample")]);
    server.lines.set("c1", [binderLine("c1")]);
    const view = await show("binder", { savedRows: [saved("p1", "c1")] });
    act(() => screen.getByRole("button", { name: "Details for 2031 Skyline #1 Sam Sample" }).focus());
    server.lines.set("c1", []);
    await view.again();
    expect(screen.getByRole("status").textContent).toBe("None of this run's cards are in a binder now.");
  });

  it("does not call a card gone from the binder while it is still being read", async () => {
    give("savedRunCards", []);
    const read = hold("savedRunCard:p1");
    const view = await show("binder");
    await view.again({ savedRows: [saved("p1", "c1")] });
    expect(screen.getByRole("status").textContent).toBe("No cards saved from this run yet.");
    await read({ state: "ok", row: binderCard("c1", "1", "Sam Sample") });
    expect(screen.getByText("1 card saved in this run")).toBeTruthy();
    expect(screen.queryByText(/are in a binder now/)).toBeNull();
  });

  it("a second copy of a card already listed reads that card once and lists it once", async () => {
    give("savedRunCards", [binderCard("c1", "1", "Sam Sample")]);
    answer("savedRunCard:p2", { row: binderCard("c1", "1", "Sam Sample") });
    const view = await show("binder", { savedRows: [saved("p1", "c1")] });
    await view.again({ savedRows: [saved("p1", "c1"), saved("p2", "c1")] });
    expect(server.asked).toEqual(["savedRunCards", "savedRunCard:p2"]);
    expect(screen.getAllByRole("button", { name: /^Details for 2031 Skyline #1/ })).toHaveLength(1);
  });

  it("keeps the keyboard when a saved card leaves", async () => {
    give("savedRunCards", [binderCard("c1", "1", "Sam Sample"), binderCard("c2", "2", "Pat Example")]);
    server.lines.set("c2", [binderLine("c2")]);
    const view = await show("binder");
    act(() => screen.getByRole("button", { name: "Details for 2031 Skyline #2 Pat Example" }).focus());
    server.lines.set("c2", []);
    await view.again();
    expect(screen.queryByRole("button", { name: "Details for 2031 Skyline #2 Pat Example" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 4, name: /^2031 Skyline/ }));
  });

  it("a list that can't be read says so under the heading", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    fail("savedRunCards");
    await show("binder");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load this list.");
    expect(screen.getByRole("button", { name: "Try again to load this list" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Checklist, 2031 Acme" })).toBeTruthy();
    quiet.mockRestore();
  });
});
