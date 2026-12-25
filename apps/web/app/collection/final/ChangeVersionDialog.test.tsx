import { TakeDownDeclined } from "@/lib/marketplace/take-down";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import ChangeVersionDialog from "./ChangeVersionDialog";
import {
  CollectionStoreContext,
  type ChangeVersionExtension,
  type CollectionData,
  type CollectionStoreValue,
  type CopyVersions,
  type VersionCard,
  type VersionSearch,
  type VersionTarget,
} from "./data/store";
import { REAL_CAPABILITIES, type Card, type Copy, type VariantRef } from "./data/types";
import { PageApiContext, type PageApi, type WriteTicket } from "./pageApi";

/**
 * NEO-946 — the Change version dialog over a stub of the server's answers
 * (the rules themselves are `convex/copyVersion.test.ts`). Only the server's
 * `match` is ever preselected; a different name is said before the confirm; a
 * refusal is the server's words, beside the button.
 */

const variant = (id: string, name: string | null, printRun: number | null = null): VariantRef => ({
  id,
  kind: name ? "parallel" : "base",
  name,
  insertName: null,
  displayName: null,
  insertDisplayName: null,
  printRun,
  order: 0,
  path: { typeId: id, variantId: null, subVariantId: null },
  finish: { kind: "standard" },
});

const BASE = variant("base", null);
const GOLD = variant("gold", "Gold", 50);

const card = (id: string, number: string, player: string, v: VariantRef = GOLD): VersionCard => ({
  id,
  set: {
    id: "set1",
    name: "Topps Chrome",
    season: "2024",
    year: 2024,
    brand: { id: "b", name: "Topps" },
    sport: { id: "s", name: "Baseball" },
  },
  variant: v,
  cardNumber: number,
  players: [{ id: `p-${player}`, name: player }],
  teams: [{ id: "t1", name: "Reds", location: "Cincinnati" }],
  printRun: v.printRun,
  unnumberedPrintRun: null,
  features: [],
  cardVariation: null,
  isVariation: false,
  sortOrder: 1,
  finish: { kind: "standard" },
  nameMismatch: null,
});

const CURRENT = card("cur", "13", "Elly De La Cruz", BASE);

const copy = (over: Partial<Copy> = {}): Copy => ({
  id: "copy1",
  cardId: "cur",
  homeId: "main",
  homeKind: "binder",
  upForTrade: false,
  quantity: 1,
  condition: "Mint",
  acquiredAt: "2026-01-01",
  notes: "",
  ...over,
});

interface Stub {
  /** What the versions read answers, in place of the two-version set; `undefined` is loading. */
  versions?: CopyVersions | null | Error | undefined;
  /** A version listed here with `undefined` is still loading. */
  target?: Record<string, VersionTarget | null | Error | undefined>;
  search?: (variantId: string, q: string) => VersionSearch | null | Error | undefined;
  needsPrice?: boolean;
  /** The listing gate hasn't answered yet. */
  priceLoading?: boolean;
  /** The picked version's common price (dollars), when it has one. */
  priceThere?: number;
  /** The collector's common prices by checklist, as the drawer reads them. */
  prices?: Record<string, number> | undefined;
  change?: ChangeVersionExtension["change"];
}

const VERSIONS: CopyVersions = {
  currentCardId: "cur",
  versions: [
    { variant: BASE, current: true },
    { variant: GOLD, current: false },
  ],
  truncated: false,
};

const NOTHING: VersionTarget = { match: null, sameNumber: [], moreSameNumber: false };

function setup(
  stub: Stub = {},
  over: Partial<Copy> = {},
  kind: "demo" | "convex" = "demo",
  fallbackFocus?: () => HTMLElement | null,
) {
  const searched = vi.fn();
  const change = vi.fn(stub.change ?? (async () => ({ copyId: "copy1", merged: false })));
  const ext: ChangeVersionExtension = {
    useVersions: () => ("versions" in stub ? stub.versions : VERSIONS),
    useTargetCard: (_copy, _set, v) =>
      !v ? undefined : stub.target && v.id in stub.target ? stub.target[v.id] : NOTHING,
    useSearchCards: (_copy, _set, v, q) => {
      if (!v) return undefined;
      searched(v.id, q);
      return stub.search ? stub.search(v.id, q) : { cards: [], truncated: false };
    },
    useCommonPriceGate: (homeId) =>
      homeId === null
        ? { needed: false, price: null }
        : stub.priceLoading
          ? undefined
          : { needed: !!stub.needsPrice, price: stub.needsPrice ? null : (stub.priceThere ?? null) },
    change,
  };
  const ticket: WriteTicket = { done: vi.fn(), refused: vi.fn(), refusedElsewhere: vi.fn(), declined: vi.fn() };
  const pageApi = {
    notify: vi.fn(),
    beginWrite: () => ticket,
  } as unknown as PageApi;
  const store = {
    kind,
    capabilities: REAL_CAPABILITIES,
    data: { useCommonPrices: () => ("prices" in stub ? stub.prices : {}) } as unknown as CollectionData,
    actions: {},
  } as unknown as CollectionStoreValue;
  const onClose = vi.fn();
  const onChanged = vi.fn();
  const view = render(
    <Theme>
      <CollectionStoreContext.Provider value={store}>
        <PageApiContext.Provider value={pageApi}>
          <ChangeVersionDialog
            ext={ext}
            copy={copy(over)}
            line="Raw, Mint · Main"
            card={CURRENT}
            onClose={onClose}
            onChanged={onChanged}
            fallbackFocus={fallbackFocus}
          />
        </PageApiContext.Provider>
      </CollectionStoreContext.Provider>
    </Theme>,
  );
  const dialog = screen.getByRole("dialog", { name: "Change version" });
  return { dialog, change, ticket, onClose, onChanged, searched, view };
}

const field = () => screen.getByRole("combobox", { name: "Version" });
function pickVersion(name: RegExp) {
  act(() => field().focus());
  fireEvent.mouseDown(within(screen.getByRole("listbox", { name: "Version suggestions" })).getByRole("option", { name }));
}
const result = () => screen.queryByRole("group", { name: "Will be filed as" });
const confirm = () => screen.getByRole("button", { name: /^(Change version|Change to .+|Changing…)$/ });
const picker = () => screen.getByRole("group", { name: "Which card is yours?" });
const radios = () => within(picker()).queryAllByRole("radio") as HTMLInputElement[];
/** The pinned block: the warning, a refusal and the two buttons. */
const footer = () => screen.getByRole("button", { name: "Cancel" }).parentElement!.parentElement!;
/** A match for the Gold version, ready to confirm. */
const matched = (match = card("g13", "13", "Elly De La Cruz")): Stub["target"] => ({
  gold: { match, sameNumber: [match], moreSameNumber: false },
});
const statuses = () => screen.getAllByRole("status").map((s) => s.textContent);
const describedBy = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "");

afterEach(cleanup);

describe("ChangeVersionDialog", () => {
  it("opens with what the copy is filed as, nothing picked, the confirm waiting on a version", () => {
    const { dialog, change } = setup();
    const filed = within(dialog).getByRole("group", { name: "Filed as" });
    expect(filed.textContent).toContain("#13 Elly De La Cruz");
    expect(filed.textContent).toContain("2024 Topps Chrome Base");
    expect(filed.textContent).toContain("Raw, Mint · Main");
    expect(field()).toHaveProperty("value", "");
    expect(result()).toBeNull();
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    expect(change).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
  });

  it("lists the versions with print runs, marks the current one, and filters by what is typed", () => {
    setup();
    act(() => field().focus());
    const options = () =>
      within(screen.getByRole("listbox", { name: "Version suggestions" }))
        .getAllByRole("option")
        .map((o) => o.textContent);
    expect(options()).toEqual(["BaseFiled here", "Gold/50"]);
    fireEvent.change(field(), { target: { value: "gol" } });
    expect(options()).toEqual(["Gold/50"]);
  });

  it("preselects the server's match and names it on the confirm", async () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const { change, ticket, onChanged } = setup({
      target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
    });
    pickVersion(/^Gold/);
    expect(result()!.textContent).toContain("#13 Elly De La Cruz");
    expect(result()!.textContent).toContain("2024 Topps Chrome Gold /50");
    expect(screen.queryByText(/^Different name!/)).toBeNull();
    expect(screen.queryByRole("group", { name: "Which card is yours?" })).toBeNull();
    expect(confirm().textContent).toBe("Change to Gold #13");
    expect(confirm().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(confirm());
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ id: "copy1" }), match);
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ copyId: "copy1", merged: false }, match));
    expect(ticket.done).toHaveBeenCalledWith("Moved from 2024 Topps Chrome Base #13 to 2024 Topps Chrome Gold #13.");
  });

  it("moves nothing when Enter submits a version field still being typed in", () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const { change } = setup({ target: { gold: { match, sameNumber: [match], moreSameNumber: false } } });
    pickVersion(/^Gold/);
    fireEvent.change(field(), { target: { value: "zzz" } });
    // With nothing to highlight the key is left to the form, which submits on it.
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
    fireEvent.submit(field().closest("form")!);
    expect(change).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
  });

  it("Escape clears the card search first, and closes the dialog the second time", () => {
    const { onClose, searched } = setup();
    pickVersion(/^Gold/);
    const search = screen.getByRole("searchbox", { name: "Search for your card" }) as HTMLInputElement;
    fireEvent.change(search, { target: { value: "judge" } });
    expect(fireEvent.keyDown(search, { key: "Escape" })).toBe(false);
    expect(search.value).toBe("");
    expect(searched).toHaveBeenLastCalledWith("gold", "");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a press on the visible Version label goes to the field", () => {
    const { dialog } = setup();
    fireEvent.click(within(dialog).getByText("Version"));
    expect(document.activeElement).toBe(field());
  });

  it.each([
    ["no answer for this copy", null],
    ["a refused read", new Error("nope")],
  ])("sends the keyboard to the version field on %s", (_why, answer) => {
    const { change } = setup({ target: { gold: answer } });
    pickVersion(/^Gold/);
    act(() => screen.getByRole("button", { name: "Cancel" }).focus());
    fireEvent.click(confirm());
    expect(change).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
  });

  it("gives the keyboard the fallback home when nothing opened it", () => {
    const home = document.body.appendChild(document.createElement("h2"));
    home.tabIndex = -1;
    const { view } = setup({}, {}, "demo", () => home);
    view.unmount();
    expect(document.activeElement).toBe(home);
    home.remove();
  });

  it("says so when the match is a different player, and offers another card", () => {
    const match = {
      ...card("g13", "13", "Jackson Holliday"),
      nameMismatch: { yours: "Elly De La Cruz", theirs: "Jackson Holliday" },
    };
    const other = card("g77", "77", "Elly De La Cruz");
    setup({
      target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
      search: () => ({ cards: [match, other], truncated: false }),
    });
    pickVersion(/^Gold/);
    expect(footer().textContent).toContain("Different name! Yours is Elly De La Cruz, this card is Jackson Holliday.");
    const said = screen.getAllByRole("status").map((s) => s.textContent);
    expect(said).toContain("Will be filed as #13 Jackson Holliday, 2024 Topps Chrome Gold. Different name from yours.");
    expect(describedBy(confirm())).toEqual([
      "Different name! Yours is Elly De La Cruz, this card is Jackson Holliday.",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Pick a different card" }));
    const picker = screen.getByRole("group", { name: "Which card is yours?" });
    expect(document.activeElement).toBe(within(picker).getByRole("searchbox", { name: "Search for your card" }));
    fireEvent.click(within(picker).getByRole("radio", { name: /^#77 Elly De La Cruz/ }));
    expect(result()!.textContent).toContain("#77 Elly De La Cruz");
    expect(screen.queryByText(/^Different name!/)).toBeNull();
    expect(describedBy(confirm())).toEqual([]);
    expect(confirm().textContent).toBe("Change to Gold #77");
  });

  it("with several cards at the number, preselects none and disables the current card", () => {
    const sliding = { ...card("b13s", "13", "Elly De La Cruz", BASE), cardVariation: "Sliding" };
    const { change, searched } = setup({
      target: { base: { match: null, sameNumber: [CURRENT, sliding], moreSameNumber: false } },
    });
    pickVersion(/^Base/);
    const picker = screen.getByRole("group", { name: "Which card is yours?" });
    // The copy is filed on this version, and the picker says so.
    const already = "Already in Base. Pick a different card if yours is a variation.";
    expect(picker.textContent).toContain(already);
    const radios = within(picker).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([false, false]);
    // The dialog says the picker's opening line, and the search is described by it.
    expect(statuses()).toContain(already);
    expect(statuses()).toContain("2 cards listed. ");
    expect(describedBy(within(picker).getByRole("searchbox", { name: "Search for your card" }))).toEqual([already]);
    expect(radios[0].disabled).toBe(true);
    expect(radios[1].disabled).toBe(false);
    // The number list is the server's answer: the checklist isn't read for it.
    expect(searched).not.toHaveBeenCalled();
    expect(result()).toBeNull();
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    expect(change).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(within(picker).getByRole("searchbox", { name: "Search for your card" }));
    fireEvent.click(radios[1]);
    expect(result()!.textContent).toContain("#13 Elly De La Cruz, Sliding variation");
    expect(confirm().getAttribute("aria-disabled")).toBeNull();
  });

  it("with no card at the number, lists the checklist and takes a search", () => {
    const one = card("g1", "1", "Shohei Ohtani");
    const two = card("g2", "2", "Aaron Judge");
    const { searched } = setup({
      search: (_v, q) => ({ cards: q === "" ? [one, two] : q === "judge" ? [two] : [], truncated: q === "" }),
    });
    pickVersion(/^Gold/);
    const picker = screen.getByRole("group", { name: "Which card is yours?" });
    expect(picker.textContent).toContain("No #13 on that checklist. Find your card.");
    expect(picker.textContent).toContain("More cards than fit. Type a number or name.");
    expect(within(picker).getAllByRole("radio")).toHaveLength(2);
    expect((within(picker).getAllByRole("radio") as HTMLInputElement[]).some((r) => r.checked)).toBe(false);
    const search = within(picker).getByRole("searchbox", { name: "Search for your card" });
    fireEvent.change(search, { target: { value: "judge" } });
    expect(searched).toHaveBeenLastCalledWith("gold", "judge");
    expect(within(picker).getAllByRole("radio")).toHaveLength(1);
    // Enter in the search field never confirms.
    expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(picker.textContent).toContain('No card matches "zzz" there.');
  });

  it("waits for typing to stop before it searches the real catalog", () => {
    vi.useFakeTimers();
    try {
      const { searched } = setup({ search: () => ({ cards: [], truncated: false }) }, {}, "convex");
      pickVersion(/^Gold/);
      searched.mockClear();
      const search = screen.getByRole("searchbox", { name: "Search for your card" });
      for (const value of ["j", "ju", "jud"]) fireEvent.change(search, { target: { value } });
      expect(searched.mock.calls.map((c) => c[1])).not.toContain("j");
      expect(searched.mock.calls.map((c) => c[1])).not.toContain("jud");
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(searched).toHaveBeenLastCalledWith("gold", "jud");
      expect(searched.mock.calls.map((c) => c[1])).not.toContain("ju");
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds a boxed copy until the checklist has a common price, and shows the copy's own price", () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const stub: Stub = { target: matched(match), needsPrice: true };
    const { change, dialog } = setup(stub, { homeKind: "box", homeId: "box1", minPrice: 0.5, quantity: 3 });
    expect(dialog.textContent).toContain("All 3 copies on this line move together.");
    expect(dialog.textContent).toContain("Your price of $0.50 stays on these copies.");
    pickVersion(/^Gold/);
    const note = screen.getByRole("group", { name: "Price tag first" });
    expect(note.textContent).toContain(
      "Price tag first! 2024 Topps Chrome Gold has no common price yet. Set one to keep them in the box.",
    );
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    expect(change).not.toHaveBeenCalled();
    expect(note.contains(document.activeElement)).toBe(true);
    const filedAs = "Will be filed as #13 Elly De La Cruz, 2024 Topps Chrome Gold.";
    expect(statuses()).toContain(`${filedAs} Set a common price first.`);
    // The price lands: the next render says so.
    stub.needsPrice = false;
    fireEvent.change(field(), { target: { value: "g" } });
    expect(statuses()).toContain(`${filedAs} Price set.`);
  });

  it("stops saying the price was set once another card is picked", () => {
    const one = card("g1", "1", "Shohei Ohtani");
    const two = card("g2", "2", "Aaron Judge");
    const stub: Stub = { search: () => ({ cards: [one, two], truncated: false }), needsPrice: true };
    setup(stub, { homeKind: "box", homeId: "box1" });
    pickVersion(/^Gold/);
    fireEvent.click(screen.getByRole("radio", { name: /^#1 Shohei Ohtani/ }));
    stub.needsPrice = false;
    fireEvent.change(field(), { target: { value: "g" } });
    expect(statuses()).toContain("Will be filed as #1 Shohei Ohtani, 2024 Topps Chrome Gold. Price set.");
    fireEvent.click(screen.getByRole("radio", { name: /^#2 Aaron Judge/ }));
    expect(statuses()).toContain("Will be filed as #2 Aaron Judge, 2024 Topps Chrome Gold.");
    expect(statuses().join(" ")).not.toContain("Price set.");
  });

  it.each([
    ["a version that won't do", null, "That version won't work for this copy. Pick another."],
    ["a target read that fails", new Error("x"), ""],
  ])("describes the Version field by the alert for %s", (_why, answer, words) => {
    setup({ target: { gold: answer } });
    expect(describedBy(field())).toEqual([]);
    pickVersion(/^Gold/);
    const said = screen.getAllByRole("alert").map((a) => a.textContent).filter(Boolean);
    if (words) expect(said).toEqual([words]);
    expect(describedBy(field())).toEqual(said);
    // Another version that does work takes the description away with the alert.
    act(() => field().blur());
    pickVersion(/^Base/);
    expect(describedBy(field())).toEqual([]);
  });

  it("asks nothing about price for a binder copy", () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const { dialog } = setup({
      target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
      needsPrice: true,
    });
    pickVersion(/^Gold/);
    expect(screen.queryByRole("group", { name: "Price tag first" })).toBeNull();
    expect(dialog.textContent).not.toContain("Your price of");
    expect(confirm().getAttribute("aria-disabled")).toBeNull();
  });

  it("says a merge on the status line", async () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const { ticket, onChanged } = setup({
      target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
      change: async () => ({ copyId: "twin", merged: true }),
    });
    pickVersion(/^Gold/);
    fireEvent.click(confirm());
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ copyId: "twin", merged: true }, match));
    expect(ticket.done).toHaveBeenCalledWith(
      "Moved from 2024 Topps Chrome Base #13 to 2024 Topps Chrome Gold #13. It joined your matching line.",
    );
  });

  it("NEO-973: a no at the take-down warning says nothing and keeps the picks", async () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const { dialog, ticket, onChanged, onClose } = setup({
      target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
      change: async () => {
        throw new TakeDownDeclined();
      },
    });
    pickVersion(/^Gold/);
    await act(async () => {
      fireEvent.click(confirm());
    });
    expect(ticket.declined).toHaveBeenCalledTimes(1);
    expect(ticket.done).not.toHaveBeenCalled();
    expect(ticket.refused).not.toHaveBeenCalled();
    expect(within(dialog).queryAllByRole("alert").map((a) => a.textContent).join("")).toBe("");
    expect(field()).toHaveProperty("value", "Gold");
    expect(confirm().textContent).toBe("Change to Gold #13");
    expect(confirm().getAttribute("aria-disabled")).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows the server's refusal beside the button and stays open", async () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const { ticket, onChanged, onClose } = setup({
      target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
      change: async () => {
        throw Object.assign(new Error("x"), { data: { code: "INVALID", message: "Pick a card from that set." } });
      },
    });
    pickVersion(/^Gold/);
    fireEvent.click(confirm());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Pick a card from that set."));
    expect(ticket.refusedElsewhere).toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(confirm().getAttribute("aria-disabled")).toBeNull();
  });

  it("can't be closed or sent twice while it saves", async () => {
    const match = card("g13", "13", "Elly De La Cruz");
    let land: (r: { copyId: string; merged: boolean }) => void = () => {};
    const { change, onClose, onChanged, dialog } = setup({
      target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
      change: () => new Promise((resolve) => (land = resolve)),
    });
    pickVersion(/^Gold/);
    fireEvent.click(confirm());
    // Both labels stay in one cell so the button keeps its size; only "Changing…" is its name.
    expect(screen.getByRole("button", { name: "Changing…" })).toBe(confirm());
    const resting = within(confirm()).getByText("Change to Gold #13");
    expect(resting.getAttribute("aria-hidden")).toBe("true");
    expect(resting.className).toContain("invisible");
    fireEvent.click(confirm());
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(dialog, { key: "Escape" });
    // Nor does the pick move under the save.
    fireEvent.click(field());
    fireEvent.mouseDown(screen.getByRole("option", { name: /^Base/ }));
    expect(field()).toHaveProperty("value", "Gold");
    fireEvent.change(field(), { target: { value: "ba" } });
    expect(field()).toHaveProperty("value", "Gold");
    expect(result()!.textContent).toContain("#13 Elly De La Cruz");
    expect(change).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => land({ copyId: "copy1", merged: false }));
    expect(onChanged).toHaveBeenCalled();
  });

  it("says the versions are loading, with no confirm yet, and can still be closed", () => {
    const { dialog, onClose } = setup({ versions: undefined });
    expect(dialog.textContent).toContain("Loading versions…");
    expect(screen.queryByRole("combobox", { name: "Version" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^Change/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a copy with no versions", null, "This copy can't switch versions."],
    [
      "a refused versions read",
      Object.assign(new Error("x"), { data: { code: "INVALID", message: "Sign in again." } }),
      "Sign in again.",
    ],
  ])("says why for %s, and offers only Cancel", (_why, versions, words) => {
    const { dialog } = setup({ versions }, { quantity: 3 });
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toContain(words);
    expect(screen.queryByRole("combobox", { name: "Version" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^Change/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
    // Nothing moves, so nothing is said about the line's copies moving together.
    expect(dialog.textContent).not.toContain("move together");
  });

  it("says when the set has more versions than are listed", () => {
    const { dialog } = setup({ versions: { ...VERSIONS, truncated: true } });
    expect(dialog.textContent).toContain("This set has more versions than fit here.");
  });

  it("waits on the picked version's card without offering one", () => {
    const { change } = setup({ target: { gold: undefined } });
    pickVersion(/^Gold/);
    expect(statuses()).toContain("Finding your card…");
    expect(screen.queryByRole("group", { name: "Which card is yours?" })).toBeNull();
    expect(result()).toBeNull();
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    ["is still loading", () => undefined, "Searching…"],
    ["has no cards", () => ({ cards: [], truncated: false }), "No cards on that checklist yet."],
    ["can't be searched", () => null, "That checklist can't be searched for this copy."],
    [
      "is refused",
      () => Object.assign(new Error("x"), { data: { code: "INVALID", message: "Search is off." } }),
      "Search is off.",
    ],
  ])("says so in the picker when the checklist %s", (_why, search, words) => {
    setup({ search });
    pickVersion(/^Gold/);
    const picker = screen.getByRole("group", { name: "Which card is yours?" });
    expect(within(picker).getByRole("status").textContent).toBe(words);
    expect(within(picker).queryAllByRole("radio")).toHaveLength(0);
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
  });

  it("says more cards share the number than are listed", () => {
    const a = card("g13a", "13", "Elly De La Cruz");
    const b = card("g13b", "13", "Jackson Holliday");
    setup({ target: { gold: { match: null, sameNumber: [a, b], moreSameNumber: true } } });
    pickVersion(/^Gold/);
    const picker = screen.getByRole("group", { name: "Which card is yours?" });
    expect(picker.textContent).toContain("More than one card is #13 there. Pick yours.");
    expect(picker.textContent).toContain("There are more #13 cards. Search to find yours.");
    expect((within(picker).getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked)).toEqual([false, false]);
  });

  it("holds a boxed copy while the price gate is still loading, without saying a price is missing", () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const { change } = setup(
      { target: { gold: { match, sameNumber: [match], moreSameNumber: false } }, priceLoading: true },
      { homeKind: "box", homeId: "box1" },
    );
    pickVersion(/^Gold/);
    expect(screen.queryByRole("group", { name: "Price tag first" })).toBeNull();
    expect(statuses().join(" ")).not.toMatch(/Set a common price|Price set/);
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    expect(change).not.toHaveBeenCalled();
  });

  describe("an answer arriving after the dialog is gone", () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const pressThenClose = () => {
      let land!: (r: { copyId: string; merged: boolean }) => void;
      let refuse!: (e: unknown) => void;
      const made = setup({
        target: { gold: { match, sameNumber: [match], moreSameNumber: false } },
        change: () =>
          new Promise((resolve, reject) => {
            land = resolve;
            refuse = reject;
          }),
      });
      pickVersion(/^Gold/);
      fireEvent.click(confirm());
      made.view.unmount();
      return { ...made, land, refuse };
    };

    it("says a refusal on the page's status line", async () => {
      const { refuse, ticket } = pressThenClose();
      await act(async () =>
        refuse(Object.assign(new Error("x"), { data: { code: "INVALID", message: "Pick a card from that set." } })),
      );
      expect(ticket.refused).toHaveBeenCalledWith("Pick a card from that set.");
      expect(ticket.refusedElsewhere).not.toHaveBeenCalled();
    });

    it("still says the move landed, and reopens nothing", async () => {
      const { land, ticket, onChanged } = pressThenClose();
      await act(async () => land({ copyId: "copy1", merged: false }));
      expect(ticket.done).toHaveBeenCalledWith("Moved from 2024 Topps Chrome Base #13 to 2024 Topps Chrome Gold #13.");
      expect(onChanged).not.toHaveBeenCalled();
    });
  });

  it("closes on Cancel and Escape", () => {
    const { onClose, dialog } = setup();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("pins the warning, a refusal and both buttons in one block at the bottom", async () => {
    const match = {
      ...card("g13", "13", "Jackson Holliday"),
      nameMismatch: { yours: "Elly De La Cruz", theirs: "Jackson Holliday" },
    };
    setup({
      target: matched(match),
      change: async () => {
        throw Object.assign(new Error("x"), { data: { code: "INVALID", message: "Pick a card from that set." } });
      },
    });
    pickVersion(/^Gold/);
    // Pinned only where the screen is tall enough, and the room under it likewise.
    expect([...footer().classList]).toContain("[@media(min-height:30rem)]:sticky");
    expect([...footer().classList]).not.toContain("sticky");
    expect(within(footer()).getByText(/^Different name!/)).toBeTruthy();
    expect(within(result()!).queryByText(/^Different name!/)).toBeNull();
    fireEvent.click(confirm());
    await waitFor(() => expect(within(footer()).getByRole("alert").textContent).toBe("Pick a card from that set."));
    expect([...screen.getByRole("dialog").classList]).toContain("[@media(min-height:30rem)]:scroll-pb-48");
  });

  it("keeps the last results up while the next search loads, and lets none of them be picked", () => {
    const one = card("g1", "1", "Shohei Ohtani");
    const two = card("g2", "2", "Aaron Judge");
    const stub: Stub = {
      search: (_v, q) =>
        q === "" ? { cards: [one, two], truncated: false } : stub.target ? { cards: [two], truncated: false } : undefined,
    };
    const { change } = setup(stub);
    pickVersion(/^Gold/);
    const search = () => screen.getByRole("searchbox", { name: "Search for your card" });
    fireEvent.change(search(), { target: { value: "judge" } });
    // Still the whole checklist, none of it an answer to "judge" yet.
    expect(radios()).toHaveLength(2);
    expect(radios().map((r) => r.disabled)).toEqual([true, true]);
    fireEvent.click(radios()[0]);
    expect(result()).toBeNull();
    expect(change).not.toHaveBeenCalled();
    expect(within(picker()).getByRole("status").textContent).toBe("Searching…");
    // The answer lands: it replaces them, and can be picked.
    stub.target = {};
    fireEvent.change(search(), { target: { value: "judge " } });
    expect(radios()).toHaveLength(1);
    expect(radios()[0].disabled).toBe(false);
    expect(within(picker()).getByRole("status").textContent).toBe("1 card listed. ");
  });

  it("waits out the typing pause with the old results listed but not pickable", () => {
    vi.useFakeTimers();
    try {
      setup({ search: () => ({ cards: [card("g1", "1", "Shohei Ohtani")], truncated: false }) }, {}, "convex");
      pickVersion(/^Gold/);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(radios()[0].disabled).toBe(false);
      fireEvent.change(screen.getByRole("searchbox", { name: "Search for your card" }), { target: { value: "jud" } });
      expect(radios()[0].disabled).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(radios()[0].disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reserves the results' room until a card is chosen", () => {
    setup({ search: () => ({ cards: [card("g1", "1", "Shohei Ohtani")], truncated: false }) });
    pickVersion(/^Gold/);
    const room = () => within(picker()).getByRole("status").parentElement!;
    expect(room().className).toContain("min-h-66 max-sm:min-h-50");
    fireEvent.click(radios()[0]);
    expect(room().className).not.toContain("min-h");
  });

  it("names a card with no linked player by its subject, everywhere in the dialog", () => {
    const leaders = { ...card("g13", "13", "x"), players: [], cardName: "Reds Leaders" };
    const bare = { ...card("g14", "13", "x"), players: [] };
    setup({ target: { gold: { match: null, sameNumber: [leaders, bare], moreSameNumber: false } } });
    pickVersion(/^Gold/);
    expect(radios().map((r) => r.closest("label")!.textContent)).toEqual(["#13 Reds LeadersReds · /50", "#13Reds · /50"]);
    fireEvent.click(radios()[0]);
    expect(result()!.textContent).toContain("#13 Reds Leaders");
    expect(statuses()).toContain("Will be filed as #13 Reds Leaders, 2024 Topps Chrome Gold.");
  });

  it("drops the picker's opening line when the server has the match, and describes the search by nothing", () => {
    setup({ target: matched(), search: () => ({ cards: [], truncated: false }) });
    pickVersion(/^Gold/);
    fireEvent.click(screen.getByRole("button", { name: "Pick a different card" }));
    expect(picker().textContent).not.toContain("Find your card.");
    expect(within(picker()).getByRole("searchbox", { name: "Search for your card" }).hasAttribute("aria-describedby")).toBe(
      false,
    );
  });

  it("opens the list at the chosen card when another is asked for", () => {
    const match = card("g13", "13", "Elly De La Cruz");
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: this.tagName === "LI" ? 500 : 100 } as DOMRect;
    });
    try {
      setup({
        target: matched(match),
        search: () => ({ cards: [card("g1", "1", "Shohei Ohtani"), match], truncated: false }),
      });
      pickVersion(/^Gold/);
      fireEvent.click(screen.getByRole("button", { name: "Pick a different card" }));
      expect(within(picker()).getByRole("list").scrollTop).toBe(400);
    } finally {
      rect.mockRestore();
    }
  });

  it("leaves the list where it is when the chosen card isn't among its rows", () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: this.tagName === "LI" ? 500 : 100 } as DOMRect;
    });
    try {
      setup({
        target: matched(),
        search: () => ({ cards: [card("g1", "1", "Shohei Ohtani")], truncated: true }),
      });
      pickVersion(/^Gold/);
      fireEvent.click(screen.getByRole("button", { name: "Pick a different card" }));
      expect(within(picker()).getByRole("list").scrollTop).toBe(0);
    } finally {
      rect.mockRestore();
    }
  });

  it.each([
    [2, "Both copies on this line move together."],
    [3, "All 3 copies on this line move together."],
  ])("counts a line of %i", (quantity, words) => {
    const { dialog } = setup({}, { quantity });
    expect(dialog.textContent).toContain(words);
  });

  describe("a boxed copy's price after the move", () => {
    const boxed: Partial<Copy> = { homeKind: "box", homeId: "box1" };
    const sells = /sell at your common price there/;
    const pickGold = (stub: Stub, over: Partial<Copy> = boxed) => {
      const made = setup({ target: matched(), ...stub }, over);
      pickVersion(/^Gold/);
      return made;
    };

    it("says the new price on screen, to the confirm and in a status of its own, when it differs", () => {
      pickGold({ priceThere: 0.25, prices: { base: 0.18 } });
      const words = "It'll sell at your common price there, $0.25.";
      expect(describedBy(confirm())).toEqual([words]);
      expect(statuses()).toContain("Will be filed as #13 Elly De La Cruz, 2024 Topps Chrome Gold.");
      expect(statuses().filter((said) => said === words)).toHaveLength(1);
      // In the dialog once, so reading through it says it once.
      expect(screen.getByRole("dialog").textContent!.split(words)).toHaveLength(2);
    });

    it("says only the price when it arrives after the card was said", () => {
      const late: Stub = { target: matched(), priceThere: 0.25, prices: undefined };
      setup(late, boxed);
      pickVersion(/^Gold/);
      const before = statuses();
      late.prices = { base: 0.18 };
      fireEvent.change(field(), { target: { value: "g" } });
      expect(statuses().filter((said, i) => said !== before[i])).toEqual([
        "It'll sell at your common price there, $0.25.",
      ]);
    });

    it("says nothing about price until a card is chosen", () => {
      setup(
        { priceThere: 0.25, prices: { base: 0.18 }, search: () => ({ cards: [card("g1", "1", "A B")], truncated: false }) },
        boxed,
      );
      pickVersion(/^Gold/);
      expect(screen.getByRole("dialog").textContent).not.toMatch(sells);
      fireEvent.click(radios()[0]);
      expect(describedBy(confirm()).join(" ")).toMatch(sells);
    });

    it("speaks of a stack as they, and counts a checklist with no price as a change", () => {
      pickGold({ priceThere: 0.99, prices: {} }, { ...boxed, quantity: 2 });
      expect(describedBy(confirm())).toEqual([
        "Both copies on this line move together. They'll sell at your common price there, $0.99.",
      ]);
    });

    it.each<[string, Stub, Partial<Copy>]>([
      ["the price is the same", { priceThere: 0.25, prices: { base: 0.25 } }, boxed],
      ["the copy has a price of its own", { priceThere: 0.25, prices: { base: 0.18 } }, { ...boxed, minPrice: 2 }],
      ["the old price is still loading", { priceThere: 0.25, prices: undefined }, boxed],
      ["the new version has no price", { needsPrice: true, prices: { base: 0.18 } }, boxed],
      ["the gate is loading", { priceLoading: true, prices: { base: 0.18 } }, boxed],
      ["the copy is in a binder", { priceThere: 0.25, prices: { base: 0.18 } }, {}],
    ])("says nothing when %s", (_why, stub, over) => {
      const { dialog } = pickGold(stub, over);
      expect(dialog.textContent).not.toMatch(sells);
      expect(statuses().join(" ")).not.toMatch(sells);
    });
  });

  it("holds nothing until a card is chosen, and a press goes to the search", () => {
    const one = card("g1", "1", "Shohei Ohtani");
    const { change } = setup(
      { search: () => ({ cards: [one], truncated: false }), needsPrice: true },
      { homeKind: "box", homeId: "box1" },
    );
    pickVersion(/^Gold/);
    expect(screen.queryByRole("group", { name: "Price tag first" })).toBeNull();
    expect(statuses().join(" ")).not.toContain("Set a common price first.");
    fireEvent.click(confirm());
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search for your card" }));
    fireEvent.click(radios()[0]);
    expect(screen.getByRole("group", { name: "Price tag first" })).toBeTruthy();
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    [1, "Set one to keep it in the box."],
    [2, "Set one to keep them in the box."],
  ])("asks for the price of a line of %i in its own words", (quantity, words) => {
    setup({ target: matched(), needsPrice: true }, { homeKind: "box", homeId: "box1", quantity });
    pickVersion(/^Gold/);
    expect(screen.getByRole("group", { name: "Price tag first" }).textContent).toContain(words);
  });

  describe("keeping things on screen", () => {
    /** Every `ResizeObserver` made, so the dialog's can be fired by hand. */
    function observers() {
      const made: { fire: () => void; observed: Element[]; disconnect: ReturnType<typeof vi.fn> }[] = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observed: Element[] = [];
          disconnect = vi.fn();
          constructor(callback: () => void) {
            const observed = this.observed;
            made.push({ fire: () => callback(), observed, disconnect: this.disconnect });
          }
          observe(el: Element) {
            this.observed.push(el);
          }
          unobserve() {}
        },
      );
      return () => made.filter((o) => o.observed.includes(screen.getByRole("dialog")));
    }
    /** What was scrolled into view, in order. */
    function scrolls() {
      const seen: { el: Element; how: unknown; padding: string }[] = [];
      vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement, how) {
        // The Version list keeps its own active row in view; that isn't the dialog's doing.
        if (this.getAttribute("role") === "option") return;
        seen.push({ el: this, how, padding: screen.getByRole("dialog").style.scrollPaddingBottom });
      });
      return seen;
    }
    /** The block as a tall screen has it: pinned, `height` pixels. */
    const block = (height: number, position = "sticky") => {
      footer().style.position = position;
      Object.defineProperty(footer(), "offsetHeight", { configurable: true, value: height });
    };
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it("pads the scroll area by the pinned block's height, only while it is pinned, and stops on close", () => {
      const measuring = observers();
      const { view } = setup();
      const dialog = screen.getByRole("dialog");
      expect(measuring()).toHaveLength(1);
      const [observer] = measuring();
      expect(observer.observed).toContain(footer());
      block(120);
      observer.fire();
      expect(dialog.style.scrollPaddingBottom).toBe("128px");
      block(120, "static");
      observer.fire();
      expect(dialog.style.scrollPaddingBottom).toBe("");
      view.unmount();
      expect(observer.disconnect).toHaveBeenCalled();
    });

    it("brings the focused radio's row back when the block grows over it", () => {
      const measuring = observers();
      const seen = scrolls();
      setup({ search: () => ({ cards: [card("g1", "1", "Shohei Ohtani")], truncated: false }) });
      pickVersion(/^Gold/);
      const [observer] = measuring();
      act(() => radios()[0].focus());
      block(60);
      observer.fire();
      const row = radios()[0].closest("label")!;
      expect(seen.map((s) => s.el)).toEqual([row]);
      expect(seen[0]).toMatchObject({ how: { block: "nearest" }, padding: "68px" });
      // Not grown: left alone. Focus in the block itself, or nothing pinned: the same.
      observer.fire();
      act(() => screen.getByRole("button", { name: "Cancel" }).focus());
      block(160);
      observer.fire();
      act(() => radios()[0].focus());
      block(200, "static");
      observer.fire();
      expect(seen).toHaveLength(1);
    });

    it("brings the button in hand back when an unpinned block grows above it, and leaves other controls alone", () => {
      const measuring = observers();
      const seen = scrolls();
      setup();
      const [observer] = measuring();
      const cancel = screen.getByRole("button", { name: "Cancel" });
      act(() => cancel.focus());
      block(60, "static");
      observer.fire();
      expect(seen.map((s) => s.el)).toEqual([cancel]);
      expect(seen[0].how).toEqual({ block: "nearest" });
      // Not grown, or the focus is elsewhere: left alone.
      observer.fire();
      act(() => field().focus());
      block(120, "static");
      observer.fire();
      expect(seen).toHaveLength(1);
    });

    it("brings an appearing price hold into view once, above the block, then keeps the control in hand", () => {
      const seen = scrolls();
      setup({ target: matched(), needsPrice: true }, { homeKind: "box", homeId: "box1" });
      block(100);
      act(() => field().focus());
      pickVersion(/^Gold/);
      const hold = screen.getByRole("group", { name: "Price tag first" }).parentElement!;
      expect(seen.map((s) => s.el)).toEqual([hold, field()]);
      expect(seen[0]).toMatchObject({ how: { block: "nearest" }, padding: "108px" });
      expect(document.activeElement).toBe(field());
      // Later renders leave the collector's scroll alone.
      fireEvent.change(field(), { target: { value: "g" } });
      expect(seen).toHaveLength(2);
    });

    it("waits for the price choices before bringing the hold into view", () => {
      const seen = scrolls();
      const stub: Stub = { target: matched(), needsPrice: true, prices: undefined };
      setup(stub, { homeKind: "box", homeId: "box1" });
      pickVersion(/^Gold/);
      expect(seen).toHaveLength(0);
      stub.prices = {};
      fireEvent.change(field(), { target: { value: "g" } });
      expect(seen.map((s) => s.el)).toContain(screen.getByRole("group", { name: "Price tag first" }).parentElement);
    });
  });

  it("ends a long picked version in an ellipsis in the field", () => {
    setup();
    expect(field().className).toContain("text-ellipsis");
  });
});
