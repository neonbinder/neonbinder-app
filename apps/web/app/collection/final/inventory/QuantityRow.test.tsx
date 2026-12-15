import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { useState } from "react";
import QuantityRow, { BLANK_MESSAGE, quantityMessage } from "./QuantityRow";
import { QuickEntryProvider } from "./QuickEntry";
import { CollectionModeProvider } from "../mode";
import { PageApiContext, type PageApi } from "../pageApi";
import { useStatusLine } from "../statusLine";
import { CollectionStoreContext, type CollectionActions, type CollectionData, type CollectionStoreValue } from "../data/store";
import { REAL_CAPABILITIES, type Card, type Container, type Copy } from "../data/types";

/**
 * NEO-364 (D9-D11) — one inventory Checklists row: the quantity field, its
 * save marks, and its keyboard. The store is a stub (a shelf and a spy for
 * `setBoxQuantity`), the page API a set of spies: these tests pin what the
 * row asks for and says, not how a store answers.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

const SET = {
  id: "set1",
  name: "Topps Chrome",
  season: "2024",
  year: 2024,
  brand: { id: "b", name: "Topps" },
  sport: { id: "s", name: "Baseball" },
};
const VARIANT = {
  id: "base1",
  kind: "base" as const,
  name: null,
  insertName: null,
  displayName: null,
  insertDisplayName: null,
  printRun: null,
  order: 0,
  path: { typeId: "base1", variantId: null, subVariantId: null },
  finish: { kind: "standard" as const },
  cardCount: 3,
  baseCardCount: 3,
};
const card = (id: string, n: string, player: string): Card => ({
  id,
  set: SET,
  variant: VARIANT,
  cardNumber: n,
  players: [{ id: `p-${id}`, name: player }],
  teams: [{ id: "t", location: "Cincinnati", name: "Reds" }],
  printRun: null,
  unnumberedPrintRun: null,
  features: [],
  cardVariation: null,
  isVariation: false,
  sortOrder: Number(n),
  finish: { kind: "standard" },
});
const ELLY = card("k1", "12", "Elly De La Cruz");
const CHASE = card("k2", "13", "Chase Burns");

const SHELF: Container[] = [
  { id: "main", kind: "binder", system: "main", name: "Main", count: null },
  { id: "unsorted", kind: "box", system: "unsorted", name: "Unsorted", count: null },
  { id: "show", kind: "box", name: "Show box", count: null },
];

const line = (over: Partial<Copy> = {}): Copy => ({
  id: "line1",
  cardId: ELLY.id,
  variantId: VARIANT.id,
  setId: SET.id,
  homeId: "unsorted",
  homeKind: "box",
  homeName: "Unsorted",
  upForTrade: false,
  quantity: 2,
  acquiredAt: "2026-10-01",
  notes: "",
  ...over,
});

interface Rig {
  setBoxQuantity: ReturnType<typeof vi.fn>;
  api: { notify: ReturnType<typeof vi.fn>; inform: ReturnType<typeof vi.fn>; undoLast: ReturnType<typeof vi.fn>; openCard: ReturnType<typeof vi.fn> };
  onOpen: ReturnType<typeof vi.fn>;
  onOpenChecklist: ReturnType<typeof vi.fn>;
  /** Hands the rows new copies: what a refresh from the server (or another tab) does. */
  update: (rows: { card: Card; copies: Copy[] | undefined }[]) => void;
}

function setup(
  rows: { card: Card; copies: Copy[] | undefined }[] = [{ card: ELLY, copies: [line()] }],
  {
    shelf: shelfIn = SHELF,
    write,
    checklist = false,
    labelled = false,
  }: {
    shelf?: Container[] | null;
    write?: (card: Card, box: Container, quantity: number) => Promise<unknown>;
    checklist?: boolean;
    labelled?: boolean;
  } = {},
): Rig {
  const undo = vi.fn(async () => {});
  const setBoxQuantity = vi.fn(
    write ?? (async (_c: Card, _b: Container, quantity: number) => ({ before: 2, after: quantity, undo })),
  );
  const api = { notify: vi.fn(), inform: vi.fn(), undoLast: vi.fn(), openCard: vi.fn() };
  const onOpen = vi.fn();
  const onOpenChecklist = vi.fn();
  const pageApi: PageApi = {
    openCard: api.openCard,
    goToChecklists: vi.fn(),
    openSuggestion: vi.fn(),
    notify: api.notify,
    inform: api.inform,
    undoLast: api.undoLast,
    run: vi.fn(),
  };
  const shelf = shelfIn ?? undefined;
  const data = { useContainers: () => shelf, useDemoExtension: () => undefined, useDefaultCondition: () => "Excellent" } as unknown as CollectionData;
  const value = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    data,
    actions: { setBoxQuantity } as unknown as CollectionActions,
  } as CollectionStoreValue;
  const tree = (now: typeof rows) => (
    <Theme>
      <MemoryRouter initialEntries={["/inventory?tab=checklists"]}>
        <CollectionStoreContext.Provider value={value}>
          <CollectionModeProvider mode="app" surface="inventory">
            <PageApiContext.Provider value={pageApi}>
              <QuickEntryProvider>
                <ul data-qty-list="">
                  {now.map((r) => (
                    <QuantityRow
                      key={r.card.id}
                      card={r.card}
                      copies={r.copies}
                      onOpen={onOpen}
                      onOpenChecklist={checklist ? onOpenChecklist : undefined}
                      labelled={labelled}
                    />
                  ))}
                </ul>
              </QuickEntryProvider>
            </PageApiContext.Provider>
          </CollectionModeProvider>
        </CollectionStoreContext.Provider>
      </MemoryRouter>
    </Theme>
  );
  const { rerender } = render(tree(rows));
  // A fresh element each time: React bails out of an identical one.
  const update = (next: typeof rows) => rerender(tree(next));
  return { setBoxQuantity, api, onOpen, onOpenChecklist, update };
}

const field = (name = /^Quantity of /) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const fields = () => screen.getAllByRole("textbox", { name: /^Quantity of / }) as HTMLInputElement[];
const type = (el: HTMLInputElement, text: string) => fireEvent.change(el, { target: { value: text } });
const flush = () => act(async () => {});

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the field's number", () => {
  it("is every copy of the card in the target box, named for the card and the box", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "l2", quantity: 3, slot: 1 })] }]);
    expect(field().value).toBe("5");
    expect(field().getAttribute("aria-label")).toBe("Quantity of #12 Elly De La Cruz in Unsorted");
  });

  it("counts a card in no line as 0, and never counts another box's copies", () => {
    setup([{ card: ELLY, copies: [line({ homeId: "show", quantity: 4 })] }]);
    expect(field().value).toBe("0");
  });

  it("counts a graded or noted copy too: 2 plain and 1 PSA 9 read 3", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "slab", quantity: 1, graded: { grader: "PSA", grade: "9" } })] }]);
    expect(field().value).toBe("3");
    const others = screen.getByText("1 PSA 9");
    // The field is described by it.
    expect(field().getAttribute("aria-describedby")?.split(" ")).toContain(others.id);
  });

  it("a card with only a graded and a noted copy in the box reads 2, each named by what sets it apart", () => {
    setup([{ card: ELLY, copies: [line({ id: "slab", quantity: 1, graded: { grader: "PSA", grade: "9" } }), line({ id: "nm", condition: "Near Mint" })] }]);
    expect(field().value).toBe("3");
    expect(screen.getByText("1 PSA 9, 2 Raw Near Mint")).toBeTruthy();
  });

  it("NEO-431: a copy added with a photo is a plain copy: counted, with nothing said about it", () => {
    setup([{ card: ELLY, copies: [line({ id: "photo", quantity: 1, hasPhotos: true })] }]);
    expect(field().value).toBe("1");
    expect(screen.queryByText(/with a|has a/)).toBeNull();
    expect(field().getAttribute("aria-describedby")).toBeNull();
  });

  it("NEO-431: a copy with a photo and another detail is named by that detail alone", () => {
    setup([{ card: ELLY, copies: [line({ id: "noted", quantity: 1, hasPhotos: true, notes: "ding" })] }]);
    expect(field().value).toBe("1");
    const others = screen.getByText("has a note");
    expect(field().getAttribute("aria-describedby")?.split(" ")).toContain(others.id);
  });

  it("with every copy plain, says nothing beside the field and describes it by nothing", () => {
    setup();
    expect(screen.queryByText(/with a|has a|in Show/)).toBeNull();
    expect(field().getAttribute("aria-describedby")).toBeNull();
  });

  it("waits, read-only and empty, until the shelf and the copies are in", () => {
    setup([{ card: ELLY, copies: undefined }]);
    expect(field().value).toBe("");
    expect(field().readOnly).toBe(true);
  });

  it("waits for the shelf too", () => {
    setup([{ card: ELLY, copies: [line()] }], { shelf: null });
    expect(field().readOnly).toBe(true);
  });

  it("takes digits only, four at most (one past the cap, so 1000 is never cut to 100)", () => {
    setup();
    type(field(), "1a2b3c4d5");
    expect(field().value).toBe("1234");
  });

  it("is a numeric field with a Next key on a phone", () => {
    setup();
    expect(field().getAttribute("inputmode")).toBe("numeric");
    expect(field().getAttribute("enterkeyhint")).toBe("next");
  });
});

describe("committing", () => {
  it("leaving the field writes the new number once, into the target box", async () => {
    const rig = setup();
    type(field(), "5");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted", name: "Unsorted" }), 5);
  });

  it("says what changed on the status line with the write's Undo, and shows the check", async () => {
    const undo = vi.fn(async () => {});
    const rig = setup(undefined, { write: async (_c, _b, q) => ({ before: 2, after: q, undo }) });
    type(field(), "5");
    fireEvent.blur(field());
    await flush();
    expect(rig.api.notify).toHaveBeenCalledWith("Boxed 3 more of #12 Elly De La Cruz. 5 in Unsorted.", undo);
    expect(screen.getByText("Saved")).toBeTruthy();
  });

  it("says a lowering as pulled copies", async () => {
    const rig = setup(undefined, { write: async (_c, _b, q) => ({ before: 2, after: q, undo: async () => {} }) });
    type(field(), "0");
    fireEvent.blur(field());
    await flush();
    expect(rig.api.notify).toHaveBeenCalledWith("Pulled 2 of #12 Elly De La Cruz from Unsorted. 0 left.", expect.any(Function));
  });

  it("the same number writes nothing and says nothing", async () => {
    const rig = setup();
    type(field(), "2");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(rig.api.notify).not.toHaveBeenCalled();
    expect(field().value).toBe("2");
  });

  it("clicking in and out of the field untouched writes nothing", async () => {
    const rig = setup();
    field().focus();
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
  });

  it("a blank field puts its number back, writes nothing, and says so once on the status line", async () => {
    const rig = setup();
    type(field(), "");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("2");
    // An aside, never a notice: it must not replace a live Undo.
    expect(rig.api.notify).not.toHaveBeenCalled();
    expect(rig.api.inform).toHaveBeenCalledTimes(1);
    expect(rig.api.inform).toHaveBeenCalledWith(BLANK_MESSAGE);
  });

  it("a number past the cap is refused in the server's words: nothing written, the number put back", async () => {
    const rig = setup();
    type(field(), "1000");
    expect(field().value).toBe("1000");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("2");
    expect(screen.getByText("Didn't save: Quantity is a whole number from 0 to 999. Back to 2.")).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(rig.api.notify).toHaveBeenCalledTimes(1);
    expect(rig.api.notify).toHaveBeenCalledWith("#12 Elly De La Cruz didn't change. Quantity is a whole number from 0 to 999.");
    // The cap itself still writes.
    type(field(), "999");
    expect(field().getAttribute("aria-invalid")).toBeNull();
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(999);
  });

  it("shows a dot while the write is on its way, and holds the typed number until it lands", async () => {
    let land!: () => void;
    const rig = setup(undefined, {
      write: (_c, _b, q) => new Promise((resolve) => (land = () => resolve({ before: 2, after: q, undo: async () => {} }))),
    });
    type(field(), "4");
    fireEvent.blur(field());
    await flush();
    expect(screen.getByText("Saving")).toBeTruthy();
    expect(field().value).toBe("4");
    await act(async () => land());
    expect(screen.queryByText("Saving")).toBeNull();
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(rig.api.notify).toHaveBeenCalled();
  });

  it("a refusal shows the reason on the row, puts the old number back, and says it on the status line", async () => {
    const rig = setup(undefined, { write: async () => Promise.reject(new Error("That box is gone.")) });
    type(field(), "7");
    fireEvent.blur(field());
    await flush();
    expect(field().value).toBe("2");
    expect(screen.getByText(/Didn't save:.*That box is gone\..*Back to 2\./)).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(rig.api.notify).toHaveBeenCalledWith(expect.stringContaining("didn't change"));
    // Typing again clears the complaint.
    type(field(), "3");
    expect(field().getAttribute("aria-invalid")).toBeNull();
  });

  it("two quick commits go out in the order they were made, the second never passing the first", async () => {
    const order: number[] = [];
    let first!: () => void;
    const rig = setup(undefined, {
      write: (_c, _b, q) => {
        order.push(q);
        if (order.length === 1) return new Promise((resolve) => (first = () => resolve({ before: 2, after: q, undo: async () => {} })));
        return Promise.resolve({ before: order[0], after: q, undo: async () => {} });
      },
    });
    type(field(), "5");
    fireEvent.blur(field());
    type(field(), "8");
    fireEvent.blur(field());
    await flush();
    // The queue holds the second behind the first.
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    await act(async () => first());
    await flush();
    expect(order).toEqual([5, 8]);
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(2);
  });

  it("a failed write does not stall the one queued behind it", async () => {
    let n = 0;
    const rig = setup(
      [
        { card: ELLY, copies: [line()] },
        { card: CHASE, copies: [line({ id: "c2", cardId: CHASE.id })] },
      ],
      {
        write: async (_c, _b, q) => {
          n += 1;
          if (n === 1) throw new Error("nope");
          return { before: 2, after: q, undo: async () => {} };
        },
      },
    );
    const [a, b] = fields();
    type(a, "5");
    fireEvent.blur(a);
    type(b, "6");
    fireEvent.blur(b);
    await flush();
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(2);
    expect(rig.setBoxQuantity.mock.calls[1].slice(0, 1)).toEqual([CHASE]);
    expect(rig.setBoxQuantity.mock.calls[1][2]).toBe(6);
  });
});

describe("the keyboard", () => {
  const rows = () => [
    { card: ELLY, copies: [line()] },
    { card: CHASE, copies: [line({ id: "c2", cardId: CHASE.id, quantity: 4 })] },
  ];

  it("Enter commits the field and moves to the next row's field", async () => {
    const rig = setup(rows());
    const [a, b] = fields();
    a.focus();
    type(a, "9");
    fireEvent.keyDown(a, { key: "Enter" });
    expect(document.activeElement).toBe(b);
    // Moving the focus is what blurs it in a browser.
    fireEvent.blur(a);
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.anything(), 9);
  });

  it("Shift+Enter moves to the row above", () => {
    setup(rows());
    const [a, b] = fields();
    b.focus();
    fireEvent.keyDown(b, { key: "Enter", shiftKey: true });
    expect(document.activeElement).toBe(a);
  });

  it("Enter on the last row commits in place, with nowhere to go", async () => {
    const rig = setup(rows());
    const [, b] = fields();
    b.focus();
    type(b, "6");
    fireEvent.keyDown(b, { key: "Enter" });
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledWith(CHASE, expect.anything(), 6);
  });

  it("Escape puts back what was there, in place, and writes nothing", async () => {
    const rig = setup();
    field().focus();
    type(field(), "9");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field().value).toBe("2");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
  });

  it("Ctrl/Cmd+Z with nothing typed takes back the last count; with something typed it stays the field's own undo", () => {
    const rig = setup();
    field().focus();
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(rig.api.undoLast).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(field(), { key: "z", metaKey: true });
    expect(rig.api.undoLast).toHaveBeenCalledTimes(2);
    type(field(), "9");
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true });
    expect(rig.api.undoLast).toHaveBeenCalledTimes(2);
  });

  it("Ctrl+Shift+Z is not an undo", () => {
    const rig = setup();
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true, shiftKey: true });
    expect(rig.api.undoLast).not.toHaveBeenCalled();
  });

  it("the field is the row's only Tab stop: Details and Checklist are reached with the arrows", () => {
    setup(undefined, { checklist: true });
    expect(field().tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: /^Details for / }).tabIndex).toBe(-1);
    expect(screen.getByRole("button", { name: /^Open the checklist for / }).tabIndex).toBe(-1);
  });

  it("→ at the end of the field moves to Details, and ← comes back", () => {
    setup();
    const details = screen.getByRole("button", { name: /^Details for / });
    field().focus();
    field().setSelectionRange(1, 1);
    fireEvent.keyDown(field(), { key: "ArrowRight" });
    expect(document.activeElement).toBe(details);
    fireEvent.keyDown(details, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(field());
  });

  it("→ in the middle of a typed number moves the caret, not the focus", () => {
    setup();
    type(field(), "12");
    field().focus();
    field().setSelectionRange(0, 0);
    fireEvent.keyDown(field(), { key: "ArrowRight" });
    expect(document.activeElement).toBe(field());
  });

  it("→ walks field, then Checklist, then Details; ← walks back, and the ends stay put", () => {
    setup(undefined, { checklist: true });
    const checklist = screen.getByRole("button", { name: /^Open the checklist for / });
    const details = screen.getByRole("button", { name: /^Details for / });
    field().focus();
    field().setSelectionRange(1, 1);
    fireEvent.keyDown(field(), { key: "ArrowRight" });
    expect(document.activeElement).toBe(checklist);
    fireEvent.keyDown(checklist, { key: "ArrowRight" });
    expect(document.activeElement).toBe(details);
    fireEvent.keyDown(details, { key: "ArrowRight" });
    expect(document.activeElement).toBe(details);
    fireEvent.keyDown(details, { key: "ArrowLeft" });
    fireEvent.keyDown(checklist, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(field());
    fireEvent.keyDown(field(), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(field());
  });
});

describe("the + beside the field", () => {
  const plus = (name: string | RegExp = /^Add one /) => screen.getByRole("button", { name }) as HTMLButtonElement;
  /** What Tab walks, in document order: what a browser's sequential focus visits. */
  const tabbable = () =>
    [...document.querySelectorAll<HTMLElement>("input, button, select, textarea, a[href], [tabindex]")].filter(
      (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
    );

  it("is named for the card and the box, as the field is", () => {
    setup();
    expect(plus().getAttribute("aria-label")).toBe("Add one #12 Elly De La Cruz to Unsorted");
    // No title: it would be read again as the button's description.
    expect(plus().hasAttribute("title")).toBe(false);
    // Right after the field, before what else the box holds and Details.
    const details = screen.getByRole("button", { name: /^Details for / });
    expect(field().compareDocumentPosition(plus()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(plus().compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("boxes one more through the field's own write, shows the new number, and says it on the status line with Undo", async () => {
    let land!: () => void;
    const undo = vi.fn(async () => {});
    const rig = setup(undefined, {
      write: (_c, _b, q) => new Promise((resolve) => (land = () => resolve({ before: 2, after: q, undo }))),
    });
    fireEvent.click(plus());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 3);
    expect(field().value).toBe("3");
    expect(screen.getByText("Saving")).toBeTruthy();
    await act(async () => land());
    expect(rig.api.notify).toHaveBeenCalledWith("Boxed 1 more of #12 Elly De La Cruz. 3 in Unsorted.", undo);
    expect(screen.getByText("Saved")).toBeTruthy();
  });

  it("two quick clicks make two more: the second builds on the first while it is still on its way", async () => {
    const lands: (() => void)[] = [];
    const rig = setup(undefined, {
      write: (_c, _b, q) => new Promise((resolve) => lands.push(() => resolve({ before: q - 1, after: q, undo: async () => {} }))),
    });
    fireEvent.click(plus());
    fireEvent.click(plus());
    await flush();
    expect(field().value).toBe("4");
    // The queue holds the second behind the first.
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    await act(async () => lands[0]());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(2);
    expect(rig.setBoxQuantity.mock.calls.map((c) => c[2])).toEqual([3, 4]);
    await act(async () => lands[1]());
    expect(rig.api.notify).toHaveBeenLastCalledWith("Boxed 1 more of #12 Elly De La Cruz. 4 in Unsorted.", expect.any(Function));
  });

  it("writes a typed number first, then one more on top of it", async () => {
    const rig = setup();
    type(field(), "5");
    fireEvent.click(plus());
    await flush();
    expect(rig.setBoxQuantity.mock.calls.map((c) => c[2])).toEqual([5, 6]);
  });

  it("at 999 refuses in the cap's words and writes nothing", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 999 })] }]);
    fireEvent.click(plus());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("999");
    expect(screen.getByText("Didn't save: Quantity is a whole number from 0 to 999. Back to 999.")).toBeTruthy();
    expect(rig.api.notify).toHaveBeenCalledWith("#12 Elly De La Cruz didn't change. Quantity is a whole number from 0 to 999.");
  });

  it("adds nothing to a typed number the cap refused", async () => {
    const rig = setup();
    type(field(), "1000");
    fireEvent.click(plus());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("2");
    expect(rig.api.notify).toHaveBeenCalledTimes(1);
  });

  it("is never a Tab stop: Tab from one field lands on the next row's field", () => {
    setup([
      { card: ELLY, copies: [line()] },
      { card: CHASE, copies: [line({ id: "c2", cardId: CHASE.id })] },
    ]);
    const [a, b] = fields();
    expect(plus(/^Add one #12 /).tabIndex).toBe(-1);
    expect(tabbable()).toEqual([a, b]);
  });

  it("is not on the row's arrows: → from the field still reaches Details", () => {
    setup();
    field().focus();
    field().setSelectionRange(1, 1);
    fireEvent.keyDown(field(), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Details for / }));
  });

  it("keeps the focus where it was: pressing it never pulls the focus off a field", () => {
    setup();
    field().focus();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    plus().dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it("waits, like the field, until the shelf and the copies are in", () => {
    setup([{ card: ELLY, copies: undefined }]);
    expect(plus().disabled).toBe(true);
  });
});

describe("the row's other controls", () => {
  it("Details opens the card editing the row's first line in the box (when it is the card's only line)", () => {
    const rig = setup([{ card: ELLY, copies: [line({ id: "first" }), line({ id: "second", slot: 2 })] }]);
    fireEvent.click(screen.getByRole("button", { name: "Details for #12 Elly De La Cruz" }));
    expect(rig.onOpen).toHaveBeenCalledWith("first", true);
  });

  it("Details with no line in the box opens the card on no line", () => {
    const rig = setup([{ card: ELLY, copies: [] }]);
    fireEvent.click(screen.getByRole("button", { name: /^Details for / }));
    expect(rig.onOpen).toHaveBeenCalledWith(undefined);
  });

  it("clicking the row puts the caret in its field", () => {
    setup();
    const row = field().closest("li")!;
    // The number shows twice in the DOM: its own column from sm up, and on
    // the player's line on a phone (CSS hides one). Either is the row's body.
    fireEvent.click(within(row).getAllByText("#12")[0]);
    expect(document.activeElement).toBe(field());
  });

  it("Checklist (a search hit) opens the card's checklist without touching the field", () => {
    const rig = setup(undefined, { checklist: true });
    fireEvent.click(screen.getByRole("button", { name: /^Open the checklist for / }));
    expect(rig.onOpenChecklist).toHaveBeenCalledTimes(1);
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
  });
});

describe("the status line's words", () => {
  const unsorted = { name: "Unsorted" };
  it("says a raise, a lowering and no change", () => {
    expect(quantityMessage("#1 A", unsorted, { before: 0, after: 3 })).toBe("Boxed 3 more of #1 A. 3 in Unsorted.");
    expect(quantityMessage("#1 A", unsorted, { before: 5, after: 2 })).toBe("Pulled 3 of #1 A from Unsorted. 2 left.");
    expect(quantityMessage("#1 A", unsorted, { before: 2, after: 2 })).toBe("#1 A stays at 2 in Unsorted.");
  });

  it("says when a line's photos went with the count", () => {
    expect(quantityMessage("#1 A", unsorted, { before: 2, after: 0, tookPhotos: true })).toBe(
      "Pulled 2 of #1 A from Unsorted, with its photos. 0 left.",
    );
    expect(quantityMessage("#1 A", unsorted, { before: 2, after: 0, tookPhotos: false })).toBe("Pulled 2 of #1 A from Unsorted. 0 left.");
  });
});

describe("a row that outlives its own commit", () => {
  it("keeps the typed number for the box it was typed for when the target box changes", () => {
    function Harness() {
      const [copies] = useState([line({ quantity: 2 })]);
      return <QuantityRow card={ELLY} copies={copies} onOpen={() => {}} />;
    }
    const undo = vi.fn();
    void undo;
    // The target is the URL's box: a row mounted for `show` reads that box's copies, not Unsorted's.
    render(
      <Theme>
        <MemoryRouter initialEntries={["/inventory?tab=checklists&box=show"]}>
          <CollectionStoreContext.Provider
            value={
              {
                kind: "convex",
                capabilities: REAL_CAPABILITIES,
                data: { useContainers: () => SHELF, useDemoExtension: () => undefined, useDefaultCondition: () => "Excellent" },
                actions: { setBoxQuantity: vi.fn() },
              } as unknown as CollectionStoreValue
            }
          >
            <CollectionModeProvider mode="app" surface="inventory">
              <PageApiContext.Provider
                value={{ openCard: vi.fn(), goToChecklists: vi.fn(), openSuggestion: vi.fn(), notify: vi.fn(), inform: vi.fn(), undoLast: vi.fn(), run: vi.fn() }}
              >
                <QuickEntryProvider>
                  <ul>
                    <Harness />
                  </ul>
                </QuickEntryProvider>
              </PageApiContext.Provider>
            </CollectionModeProvider>
          </CollectionStoreContext.Provider>
        </MemoryRouter>
      </Theme>,
    );
    // The card's 2 copies are in Unsorted; the target is the Show box, so the field reads 0.
    expect(field().value).toBe("0");
    expect(field().getAttribute("aria-label")).toBe("Quantity of #12 Elly De La Cruz in Show box");
  });
});

/**
 * NEO-460 — through a real `useStatusLine`: a send starts a write on the line,
 * so the earlier write's Undo is gone while this one saves.
 */
describe("the status line while a quantity saves (NEO-460)", () => {
  function Line({ children }: { children: React.ReactNode }) {
    const line = useStatusLine();
    const pageApi: PageApi = {
      openCard: vi.fn(),
      goToChecklists: vi.fn(),
      openSuggestion: vi.fn(),
      notify: line.notify,
      inform: line.inform,
      undoLast: line.undoLast,
      run: line.run,
      beginWrite: line.beginWrite,
    };
    return (
      <PageApiContext.Provider value={pageApi}>
        {children}
        <div role="status">{line.notice?.message}</div>
        {line.notice?.undo ? (
          <button type="button" onClick={line.undo}>
            Undo
          </button>
        ) : null}
        <button type="button" onClick={line.undoLast}>
          Press Ctrl+Z
        </button>
      </PageApiContext.Provider>
    );
  }

  function live(write: (card: Card, box: Container, quantity: number) => Promise<unknown>) {
    const setBoxQuantity = vi.fn(write);
    const data = { useContainers: () => SHELF, useDemoExtension: () => undefined, useDefaultCondition: () => "Excellent" } as unknown as CollectionData;
    const value = { kind: "convex", capabilities: REAL_CAPABILITIES, data, actions: { setBoxQuantity } as unknown as CollectionActions } as CollectionStoreValue;
    render(
      <Theme>
        <MemoryRouter initialEntries={["/inventory?tab=checklists"]}>
          <CollectionStoreContext.Provider value={value}>
            <CollectionModeProvider mode="app" surface="inventory">
              <Line>
                <QuickEntryProvider>
                  <ul data-qty-list="">
                    <QuantityRow card={ELLY} copies={[line()]} onOpen={vi.fn()} />
                  </ul>
                </QuickEntryProvider>
              </Line>
            </CollectionModeProvider>
          </CollectionStoreContext.Provider>
        </MemoryRouter>
      </Theme>,
    );
    return setBoxQuantity;
  }

  it("drops the previous write's Undo while the next quantity saves, and brings the new one when it lands", async () => {
    const firstUndo = vi.fn(async () => {});
    const secondUndo = vi.fn(async () => {});
    let finish!: (r: unknown) => void;
    let calls = 0;
    live((_c, _b, quantity) => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ before: 2, after: quantity, undo: firstUndo });
      return new Promise((r) => (finish = r));
    });
    type(field(), "3");
    fireEvent.keyDown(field(), { key: "Enter" });
    await flush();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    const words = screen.getByRole("status").textContent;

    type(field(), "4");
    fireEvent.keyDown(field(), { key: "Enter" });
    await flush();
    // The second write is still saving: no Undo, the words stay, and Ctrl+Z
    // only says "Still saving." (NEO-529: `statusLine.test`), leaving them up.
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(words);
    fireEvent.click(screen.getByRole("button", { name: "Press Ctrl+Z" }));
    expect(screen.getByRole("status").textContent).toBe(words);
    expect(firstUndo).not.toHaveBeenCalled();

    await act(async () => finish({ before: 3, after: 4, undo: secondUndo }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await flush();
    expect(secondUndo).toHaveBeenCalledTimes(1);
    expect(firstUndo).not.toHaveBeenCalled();
  });

  it("a refused quantity says why on the line, with no Undo left from the write before", async () => {
    const firstUndo = vi.fn(async () => {});
    let calls = 0;
    live((_c, _b, quantity) => {
      calls += 1;
      return calls === 1 ? Promise.resolve({ before: 2, after: quantity, undo: firstUndo }) : Promise.reject(new Error("Not today."));
    });
    type(field(), "3");
    fireEvent.keyDown(field(), { key: "Enter" });
    await flush();
    type(field(), "4");
    fireEvent.keyDown(field(), { key: "Enter" });
    await flush();
    expect(screen.getByRole("status").textContent).toMatch(/didn't change\. .*Not today/);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(firstUndo).not.toHaveBeenCalled();
  });
});

/** NEO-844 — the number that leads the row: every copy, every box. */
describe("in stock", () => {
  const MONSTER = { homeId: "monster", homeKind: "box" as const, homeName: "Monster Box" };
  const inStock = (n: number) => screen.getByText(`${n} in stock`);

  it("is every copy of the card in every box, read apart from the box field", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "show", homeId: "show", homeName: "Show box", quantity: 1 }), line({ id: "far", quantity: 3, ...MONSTER })] }]);
    expect(inStock(6)).toBeTruthy();
    expect(field().value).toBe("2");
  });

  it("counts a graded and a noted copy, and reads aloud as '3 in stock'", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "slab", quantity: 1, graded: { grader: "PSA", grade: "9" } })] }]);
    expect(inStock(3)).toBeTruthy();
  });

  it("leads the row: before the name and the field", () => {
    setup();
    const row = field().closest("li")!;
    const stock = within(row).getByText("2 in stock");
    const first = (el: Element) => el.compareDocumentPosition(stock) & Node.DOCUMENT_POSITION_PRECEDING;
    expect(first(within(row).getByText("Elly De La Cruz", { exact: false }))).toBeTruthy();
    expect(first(field())).toBeTruthy();
  });

  it("is bold and full ink when owned, and the name stays full ink", () => {
    setup();
    const number = inStock(2).previousElementSibling as HTMLElement;
    expect(number.textContent).toBe("2");
    expect(number.className).toContain("font-bold");
    expect(number.className).toContain("text-ink");
    expect(number.className).not.toContain("text-ink-3");
    expect(screen.getByText(/Elly De La Cruz/).classList.contains("text-ink")).toBe(true);
  });

  it("not owned: a muted 0 and a muted name, the number still saying it", () => {
    setup([{ card: ELLY, copies: [] }]);
    const number = inStock(0).previousElementSibling as HTMLElement;
    expect(number.textContent).toBe("0");
    expect(number.className).toContain("text-ink-3");
    expect(number.className).not.toContain("font-bold");
    expect(screen.getByText(/Elly De La Cruz/).className).toContain("text-ink-3");
  });

  it("shows no false 0 while the copies load", () => {
    setup([{ card: ELLY, copies: undefined }]);
    expect(screen.queryByText("0 in stock")).toBeNull();
    expect(screen.getByText("Loading stock")).toBeTruthy();
  });

  it("carries no column label of its own in a list that has a header", () => {
    setup();
    expect(screen.queryByText("In stock")).toBeNull();
    expect(screen.queryByText("In Unsorted")).toBeNull();
  });

  it("a search hit names its own columns: In stock, and In <box> over the field", () => {
    setup(undefined, { labelled: true });
    expect(screen.getByText("In stock")).toBeTruthy();
    expect(screen.getByText("In Unsorted")).toBeTruthy();
  });
});

describe("typing sets the box total (NEO-844)", () => {
  const slab = (over: Partial<Copy> = {}) => line({ id: "slab", quantity: 1, graded: { grader: "PSA", grade: "9" }, ...over });
  const noted = (quantity = 1) => line({ id: "noted", quantity, notes: "ding", slot: 5 });

  /** A write that answers as the server does: plain counts. */
  const plainWrite = (before: number) => async (_c: Card, _b: Container, q: number) => ({ before, after: q, undo: async () => {} });

  it("sends the typed total less the detailed copies: 2 plain + 1 PSA 9, typed 5, writes 4 plain", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), slab()] }], { write: plainWrite(2) });
    expect(field().value).toBe("3");
    type(field(), "5");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(4);
    // The status line speaks in box totals, not the server's plain counts.
    expect(rig.api.notify).toHaveBeenCalledWith("Boxed 2 more of #12 Elly De La Cruz. 5 in Unsorted.", expect.any(Function));
  });

  it("lowering removes only plain copies: typed 1 beside a PSA 9 writes 0 plain", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), slab()] }], { write: plainWrite(2) });
    type(field(), "1");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(0);
    expect(rig.api.notify).toHaveBeenCalledWith("Pulled 2 of #12 Elly De La Cruz from Unsorted. 1 left.", expect.any(Function));
  });

  it("a total equal to the detailed copies is allowed (it clears the plain ones)", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), noted(2)] }], { write: plainWrite(2) });
    type(field(), "2");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(0);
  });

  it("a total below the detailed copies is refused: nothing written, the old number back, the reason given", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), noted(3)] }]);
    expect(field().value).toBe("5");
    type(field(), "2");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("5");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Didn't save: 3 have a note. Remove them in Details. Back to 5.")).toBeTruthy();
    expect(rig.api.notify).toHaveBeenCalledWith("#12 Elly De La Cruz didn't change. 3 have a note. Remove them in Details.");
  });

  it("names a single copy in the singular, and a slab by its grade", async () => {
    const rig = setup([{ card: ELLY, copies: [noted(1)] }]);
    type(field(), "0");
    fireEvent.blur(field());
    await flush();
    expect(screen.getByText("Didn't save: 1 has a note. Remove it in Details. Back to 1.")).toBeTruthy();
    cleanup();
    setup([{ card: ELLY, copies: [slab()] }]);
    type(field(), "0");
    fireEvent.blur(field());
    await flush();
    expect(screen.getByText("Didn't save: 1 is PSA 9. Remove it in Details. Back to 1.")).toBeTruthy();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
  });

  it("the + adds one plain copy to the total", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), slab()] }], { write: plainWrite(2) });
    fireEvent.click(screen.getByRole("button", { name: /^Add one / }));
    await flush();
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(3);
    expect(rig.api.notify).toHaveBeenCalledWith("Boxed 1 more of #12 Elly De La Cruz. 4 in Unsorted.", expect.any(Function));
  });

  it("rapid + builds on the total still on its way", async () => {
    const lands: (() => void)[] = [];
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), slab()] }], {
      write: (_c, _b, q) => new Promise((resolve) => lands.push(() => resolve({ before: q - 1, after: q, undo: async () => {} }))),
    });
    fireEvent.click(screen.getByRole("button", { name: /^Add one / }));
    fireEvent.click(screen.getByRole("button", { name: /^Add one / }));
    await flush();
    expect(field().value).toBe("5");
    await act(async () => lands[0]());
    await flush();
    await act(async () => lands[1]());
    expect(rig.setBoxQuantity.mock.calls.map((c) => c[2])).toEqual([3, 4]);
    expect(rig.api.notify).toHaveBeenLastCalledWith("Boxed 1 more of #12 Elly De La Cruz. 5 in Unsorted.", expect.any(Function));
  });

  it("the cap is on the total: 999 writes (less the detailed copy), 1000 is refused", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), slab()] }], { write: plainWrite(2) });
    type(field(), "1000");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(screen.getByText("Didn't save: Quantity is a whole number from 0 to 999. Back to 3.")).toBeTruthy();
    type(field(), "999");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(998);
  });

  it("the + at a total of 999 is refused in the cap's words", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 998 }), slab()] }]);
    fireEvent.click(screen.getByRole("button", { name: /^Add one / }));
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(screen.getByText("Didn't save: Quantity is a whole number from 0 to 999. Back to 999.")).toBeTruthy();
  });
});

describe("what sets copies apart (NEO-844)", () => {
  const only = (over: Partial<Copy>) => setup([{ card: ELLY, copies: [line({ quantity: 1, ...over })] }]);
  const apart = () => document.getElementById(field().getAttribute("aria-describedby")!.split(" ")[0])!;

  it.each([
    ["a note", { notes: "ding" }, "has a note"],
    ["a cost", { costBasis: 2.5 }, "has a cost"],
    ["a cost of nothing", { costBasis: 0 }, "has a cost"],
    ["a minimum price", { minPrice: 4 }, "has a minimum price"],
    ["a location", { location: "Row 2" }, "has a location"],
    ["a note and a cost", { notes: "ding", costBasis: 2 }, "has a note and a cost"],
    ["every detail", { notes: "ding", costBasis: 2, minPrice: 4, location: "Row 2" }, "has a note, a cost, a minimum price and a location"],
    ["a location and a cost", { location: "Row 2", costBasis: 2 }, "has a cost and a location"],
  ] as [string, Partial<Copy>, string][])("the only copy in the box with %s reads %j", (_n, over, text) => {
    only(over);
    expect(apart().textContent).toBe(text);
  });

  it("says 'note' only when there is a note", () => {
    only({ costBasis: 2, location: "Row 2" });
    expect(apart().textContent).not.toMatch(/note/);
  });

  it.each([
    ["graded", { graded: { grader: "PSA", grade: "9" } }, "1 PSA 9"],
    ["serialled", { serialNumber: "23/50" }, "1 23/50"],
    ["up for trade", { upForTrade: true }, "1 for trade"],
    ["not in the default condition", { condition: "Mint" as const }, "1 Raw Mint"],
    ["graded with a note: the grade wins", { graded: { grader: "BGS", grade: "9.5" }, notes: "ding" }, "1 BGS 9.5"],
  ] as [string, Partial<Copy>, string][])("a copy that is %s is described by that, counted", (_n, over, text) => {
    only(over);
    expect(apart().textContent).toBe(text);
  });

  it("counts copies that share details, and counts each kind apart", () => {
    setup([
      {
        card: ELLY,
        copies: [
          line({ quantity: 2 }),
          line({ id: "n1", quantity: 1, notes: "a", slot: 1 }),
          line({ id: "n2", quantity: 1, notes: "b", slot: 2 }),
          line({ id: "slab", quantity: 1, graded: { grader: "PSA", grade: "9" } }),
          line({ id: "cost", quantity: 3, costBasis: 1, slot: 3 }),
        ],
      },
    ]);
    expect(apart().textContent).toBe("2 with a note, 1 PSA 9, 3 with a cost");
  });

  it("a single noted copy beside plain ones is counted, not the 'has' sentence", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "n", quantity: 1, notes: "a", slot: 1 })] }]);
    expect(apart().textContent).toBe("1 with a note");
  });

  it("a noted line of two copies is counted too", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2, notes: "a" })] }]);
    expect(apart().textContent).toBe("2 with a note");
  });

  it("names the copies in other boxes, per box, and puts this box's first", () => {
    setup([
      {
        card: ELLY,
        copies: [
          line({ quantity: 1, graded: { grader: "PSA", grade: "9" }, id: "slab" }),
          line({ id: "show1", homeId: "show", homeName: "Show box", quantity: 2 }),
          line({ id: "show2", homeId: "show", homeName: "Show box", quantity: 1, notes: "x", slot: 2 }),
          line({ id: "far", homeId: "monster", homeName: "Monster Box", quantity: 3 }),
        ],
      },
    ]);
    expect(apart().textContent).toBe("1 PSA 9, 3 in Show box, 3 in Monster Box");
  });

  it("a card held only in another box: 3 in stock, the field 0, '3 in Monster Box'", () => {
    setup([{ card: ELLY, copies: [line({ homeId: "monster", homeName: "Monster Box", quantity: 3 })] }]);
    expect(field().value).toBe("0");
    expect(screen.getByText("3 in stock")).toBeTruthy();
    expect(apart().textContent).toBe("3 in Monster Box");
  });

  it("never uses 'plain', 'other' or 'with notes' on screen", () => {
    setup([
      {
        card: ELLY,
        copies: [
          line({ quantity: 2 }),
          line({ id: "n", quantity: 1, notes: "x", slot: 1 }),
          line({ id: "far", homeId: "monster", homeName: "Monster Box", quantity: 1 }),
        ],
      },
    ]);
    expect(document.body.textContent).not.toMatch(/plain|other|with notes|also here/i);
  });

  it("wraps and is never clipped", () => {
    only({ notes: "ding" });
    expect(apart().className).toContain("wrap-anywhere");
    expect(apart().className).not.toMatch(/truncate|overflow-hidden/);
  });
});

/** NEO-844 — the check beside the field, about two seconds after the last save. */
describe("the Saved mark (NEO-844)", () => {
  const saved = () => screen.queryByText("Saved");
  const typeAndLeave = async (text: string) => {
    type(field(), text);
    fireEvent.blur(field());
    await flush();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  it("shows when the save lands and clears about 2 seconds later", async () => {
    setup();
    await typeAndLeave("5");
    expect(saved()).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(1999));
    expect(saved()).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(1));
    expect(saved()).toBeNull();
  });

  it("is never beside the in-stock number: it sits with the field", async () => {
    setup();
    await typeAndLeave("5");
    const mark = saved()!;
    expect(mark.closest("li")!.contains(mark)).toBe(true);
    const stock = screen.getByText("2 in stock").parentElement!;
    expect(stock.contains(mark)).toBe(false);
    expect(field().parentElement!.contains(mark)).toBe(true);
  });

  it("the save's own refresh of the copies does not clear it", async () => {
    const rig = setup();
    await typeAndLeave("5");
    rig.update([{ card: ELLY, copies: [line({ quantity: 5 })] }]);
    await flush();
    expect(saved()).toBeTruthy();
  });

  it("a refresh that lands before the save settles does not clear it either", async () => {
    let land!: () => void;
    const rig = setup(undefined, {
      write: (_c, _b, q) => new Promise((resolve) => (land = () => resolve({ before: 2, after: q, undo: async () => {} }))),
    });
    await typeAndLeave("5");
    rig.update([{ card: ELLY, copies: [line({ quantity: 5 })] }]);
    await flush();
    await act(async () => land());
    expect(saved()).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(2000));
    expect(saved()).toBeNull();
  });

  it("clears at once when the copies change from somewhere else", async () => {
    const rig = setup();
    await typeAndLeave("5");
    rig.update([{ card: ELLY, copies: [line({ quantity: 5 })] }]);
    await flush();
    expect(saved()).toBeTruthy();
    // Someone adds a copy in another box: the stock no longer reads what the save left.
    rig.update([{ card: ELLY, copies: [line({ quantity: 5 }), line({ id: "far", homeId: "show", homeName: "Show box", quantity: 1 })] }]);
    await flush();
    expect(saved()).toBeNull();
  });

  it("clears at once when the box's own count changes from somewhere else", async () => {
    const rig = setup();
    await typeAndLeave("5");
    rig.update([{ card: ELLY, copies: [line({ quantity: 9 })] }]);
    await flush();
    expect(saved()).toBeNull();
  });

  it("clears sooner on an edit", async () => {
    setup();
    await typeAndLeave("5");
    expect(saved()).toBeTruthy();
    type(field(), "6");
    expect(saved()).toBeNull();
  });

  it("a new save restarts the two seconds from the last one landing", async () => {
    setup();
    await typeAndLeave("5");
    await act(async () => void vi.advanceTimersByTime(1500));
    await typeAndLeave("6");
    await act(async () => void vi.advanceTimersByTime(1500));
    expect(saved()).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(500));
    expect(saved()).toBeNull();
  });

  it("an error stays until the next edit, however long it waits", async () => {
    setup(undefined, { write: async () => Promise.reject(new Error("That box is gone.")) });
    await typeAndLeave("5");
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(screen.getByText(/Didn't save:.*That box is gone/)).toBeTruthy();
    type(field(), "6");
    expect(field().getAttribute("aria-invalid")).toBeNull();
  });

  it("cleans up its timer when the row goes away", async () => {
    setup();
    await typeAndLeave("5");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the status line's words, in box totals (NEO-844)", () => {
  const unsorted = { name: "Unsorted" };
  it("adds the detailed copies to the server's plain counts", () => {
    expect(quantityMessage("#1 A", unsorted, { before: 2, after: 4 }, 1)).toBe("Boxed 2 more of #1 A. 5 in Unsorted.");
    expect(quantityMessage("#1 A", unsorted, { before: 2, after: 0 }, 1)).toBe("Pulled 2 of #1 A from Unsorted. 1 left.");
    expect(quantityMessage("#1 A", unsorted, { before: 2, after: 2 }, 3)).toBe("#1 A stays at 5 in Unsorted.");
  });
});
