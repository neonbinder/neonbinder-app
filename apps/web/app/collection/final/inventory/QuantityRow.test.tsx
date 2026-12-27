import { TakeDownDeclined } from "@/lib/marketplace/take-down";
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
 * NEO-364 (D9-D11), NEO-844 — one inventory Checklists row: the graded chips,
 * the raw copies' price, the raw quantity field (which record it changes), its
 * save marks, and its keyboard. The store is a stub (a shelf and spies for the
 * writes), the page API a set of spies: these tests pin what the row asks for
 * and says, not how a store answers.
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

const SERIAL_REFUSAL = "A card with a cert or serial number is one of a kind, so its quantity is 1.";

interface Rig {
  setBoxQuantity: ReturnType<typeof vi.fn>;
  updateCopy: ReturnType<typeof vi.fn>;
  removeCopy: ReturnType<typeof vi.fn>;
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
    commonPrice,
    raiseHeld,
    writeCopy,
    removeWrite,
  }: {
    commonPrice?: number | null;
    raiseHeld?: { noteId?: string; message: string };
    shelf?: Container[] | null;
    write?: (card: Card, box: Container, quantity: number) => Promise<unknown>;
    /** `updateCopy`'s answer (default: it lands with its own undo). */
    writeCopy?: (copy: Copy, patch: Partial<Copy>) => Promise<unknown>;
    /** `removeCopy`'s answer. */
    removeWrite?: (copy: Copy) => Promise<unknown>;
    checklist?: boolean;
    labelled?: boolean;
  } = {},
): Rig {
  const undo = vi.fn(async () => {});
  const setBoxQuantity = vi.fn(
    write ?? (async (_c: Card, _b: Container, quantity: number) => ({ before: 2, after: quantity, undo })),
  );
  // The server's own refusal: a copy with a serial number is one of a kind, so its quantity is 1.
  const updateCopy = vi.fn(
    writeCopy ??
      (async (copy: Copy, patch: Partial<Copy>) => {
        if (copy.serialNumber && patch.quantity !== undefined && patch.quantity !== 1) throw new Error(SERIAL_REFUSAL);
        return { undo };
      }),
  );
  const removeCopy = vi.fn(removeWrite ?? (async (copy: Copy) => ({ removed: copy, undo })));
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
    actions: { setBoxQuantity, updateCopy, removeCopy } as unknown as CollectionActions,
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
                      commonPrice={commonPrice}
                      raiseHeld={raiseHeld}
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
  return { setBoxQuantity, updateCopy, removeCopy, api, onOpen, onOpenChecklist, update };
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
  it("is every raw copy of the card, named for the card alone", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "l2", quantity: 3, slot: 1 })] }]);
    expect(field().value).toBe("5");
    expect(field().getAttribute("aria-label")).toBe("Quantity of #12 Elly De La Cruz");
  });

  it("counts a card in no line as 0", () => {
    setup([{ card: ELLY, copies: [] }]);
    expect(field().value).toBe("0");
    expect(field().readOnly).toBe(false);
  });

  it("counts a raw copy in any box, not the target's alone", () => {
    setup([{ card: ELLY, copies: [line({ homeId: "show", homeName: "Show box", quantity: 4 })] }]);
    expect(field().value).toBe("4");
  });

  it("leaves a graded copy out: 2 raw and 1 PSA 9 read 2", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "slab", quantity: 1, graded: { grader: "PSA", grade: "9" } })] }]);
    expect(field().value).toBe("2");
  });

  it("a card with only graded copies reads 0 and stays editable", () => {
    setup([{ card: ELLY, copies: [line({ id: "slab", quantity: 2, graded: { grader: "PSA", grade: "9" } })] }]);
    expect(field().value).toBe("0");
    expect(field().readOnly).toBe(false);
  });

  it("NEO-431: a copy added with a photo is a plain copy: counted, with nothing said about it", () => {
    setup([{ card: ELLY, copies: [line({ id: "photo", quantity: 1, hasPhotos: true })] }]);
    expect(field().value).toBe("1");
    expect(field().getAttribute("aria-describedby")).toBeNull();
  });

  it("with every copy plain, describes the field by nothing", () => {
    setup();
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
  const details = () => screen.getByRole("button", { name: /^Details for / });

  it("Details opens the card editing the card's one line in the box", () => {
    const rig = setup([{ card: ELLY, copies: [line({ id: "only" })] }]);
    fireEvent.click(details());
    expect(rig.onOpen).toHaveBeenCalledWith("only", true);
  });

  it("Details with several lines in the box highlights the first and edits none", () => {
    const rig = setup([{ card: ELLY, copies: [line({ id: "first" }), line({ id: "second", slot: 2 })] }]);
    fireEvent.click(details());
    expect(rig.onOpen).toHaveBeenCalledWith("first");
  });

  it("Details with no line in the box opens the card on no line", () => {
    const rig = setup([{ card: ELLY, copies: [] }]);
    fireEvent.click(details());
    expect(rig.onOpen).toHaveBeenCalledWith(undefined);
  });

  it("Details is a quiet icon at every width: no word, the same name", () => {
    setup();
    expect(details().textContent).toBe("");
    expect(details().querySelector("svg")).toBeTruthy();
    expect(details().getAttribute("aria-label")).toBe("Details for #12 Elly De La Cruz");
  });

  it("clicking the row opens Details, exactly as the icon does, and never puts the caret in the field", () => {
    const rig = setup([{ card: ELLY, copies: [line({ id: "only" })] }]);
    const row = field().closest("li")!;
    fireEvent.click(within(row).getAllByText("#12")[0]);
    expect(rig.onOpen).toHaveBeenCalledTimes(1);
    expect(rig.onOpen).toHaveBeenCalledWith("only", true);
    expect(document.activeElement).not.toBe(field());
  });

  it("the row's click is the icon's: the same call for a card with no copies", () => {
    const rig = setup([{ card: ELLY, copies: [] }]);
    fireEvent.click(within(field().closest("li")!).getAllByText("#12")[0]);
    expect(rig.onOpen).toHaveBeenCalledWith(undefined);
  });

  it("selecting text in the row does not open it", () => {
    const rig = setup();
    const row = field().closest("li")!;
    const name = within(row).getByText(/Elly De La Cruz/);
    const range = document.createRange();
    range.selectNodeContents(name);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.click(name);
    expect(rig.onOpen).not.toHaveBeenCalled();
    selection.removeAllRanges();
  });

  it("a click on the field, the + or the Details icon opens Details once at most, never twice", async () => {
    const rig = setup();
    fireEvent.click(field());
    fireEvent.click(screen.getByRole("button", { name: /^Add one / }));
    await flush();
    expect(rig.onOpen).not.toHaveBeenCalled();
    fireEvent.click(details());
    expect(rig.onOpen).toHaveBeenCalledTimes(1);
  });

  it("a click on the cell around the field and + does not open Details", () => {
    const rig = setup();
    fireEvent.click(field().closest("span[class*='w-24']")!);
    expect(rig.onOpen).not.toHaveBeenCalled();
  });

  it("the row shows the pointer", () => {
    setup();
    expect(field().closest("li")!.querySelector(".cursor-pointer")).toBeTruthy();
  });

  it("Checklist (a search hit) opens the card's checklist without opening Details or touching the field", () => {
    const rig = setup(undefined, { checklist: true });
    fireEvent.click(screen.getByRole("button", { name: /^Open the checklist for / }));
    expect(rig.onOpenChecklist).toHaveBeenCalledTimes(1);
    expect(rig.onOpen).not.toHaveBeenCalled();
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
  it("reads the raw copies in every box, so a target box that holds none still shows them", () => {
    function Harness() {
      const [copies] = useState([line({ quantity: 2 })]);
      return <QuantityRow card={ELLY} copies={copies} onOpen={() => {}} />;
    }
    // The target is the URL's box (Show box); the card's 2 copies are in Unsorted, its one record.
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
    expect(field().value).toBe("2");
    expect(field().getAttribute("aria-label")).toBe("Quantity of #12 Elly De La Cruz");
    // ...and its + names the box the picked "Adding to" is, which a raise goes to.
    expect(screen.getByRole("button", { name: /^Add one / }).getAttribute("aria-label")).toBe("Add one #12 Elly De La Cruz to Show box");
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

const MONSTER = { homeId: "monster", homeKind: "box" as const, homeName: "Monster Box" };
const SLAB = { grader: "PSA" as const, grade: "9" };
const plus = () => screen.getByRole("button", { name: /^(Add one|Open details to add one) / }) as HTMLButtonElement;
/** A server answer for a box write: the box's plain copies before and after. */
const boxWrite = (before: number) => async (_c: Card, _b: Container, q: number) => ({ before, after: q, undo: async () => {} });

/**
 * NEO-844 — with one record or none a RAISE adds plain copies to the picked
 * box and never touches a detailed copy; a LOWER changes the one record in
 * place, wherever it sits.
 */
describe("one record, or none: a raise adds plain copies, a lower edits in place", () => {
  /** A box write the server answers: the box's plain copies before and after. */
  const plainBox = (before: number, undo = vi.fn(async () => {})) => async (_c: Card, _b: Container, q: number) => ({ before, after: q, undo });

  it("no record: typing writes the picked box, and the + names it", async () => {
    const rig = setup([{ card: ELLY, copies: [] }], { write: boxWrite(0) });
    expect(plus().getAttribute("aria-label")).toBe("Add one #12 Elly De La Cruz to Unsorted");
    type(field(), "3");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 3);
    expect(rig.updateCopy).not.toHaveBeenCalled();
  });

  it("a graded copy never lowers what a typed raw number writes: 1 PSA 9 and typed 2 writes 2", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ id: "slab", graded: SLAB })] }], { write: boxWrite(0) });
    expect(field().value).toBe("0");
    type(field(), "2");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(2);
    expect(rig.api.notify).toHaveBeenCalledWith("Boxed 2 more of #12 Elly De La Cruz. 2 in Unsorted.", expect.any(Function));
  });

  describe("one plain record in another box", () => {
    const far = () => [{ card: ELLY, copies: [line({ id: "far", quantity: 3, ...MONSTER })] }];

    it("a typed raise adds plain copies to the picked box and leaves that box alone, saying so, with the write's Undo", async () => {
      const undo = vi.fn(async () => {});
      const rig = setup(far(), { write: plainBox(0, undo) });
      expect(field().value).toBe("3");
      expect(plus().getAttribute("aria-label")).toBe("Add one #12 Elly De La Cruz to Unsorted");
      type(field(), "5");
      fireEvent.blur(field());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted", name: "Unsorted" }), 2);
      expect(rig.updateCopy).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenCalledWith("Boxed 2 more of #12 Elly De La Cruz. 2 in Unsorted.", undo);
    });

    it("the + adds one plain copy to the picked box, and once the card has two records it opens Details", async () => {
      const rig = setup(far(), { write: plainBox(0) });
      fireEvent.click(plus());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 1);
      // The save's own refresh lands: two records now, so the + and the field send edits to Details.
      rig.update([{ card: ELLY, copies: [line({ id: "far", quantity: 3, ...MONSTER }), line({ id: "new", quantity: 1 })] }]);
      expect(field().value).toBe("4");
      expect(plus().getAttribute("aria-label")).toBe("Open details to add one #12 Elly De La Cruz");
      fireEvent.click(plus());
      expect(rig.onOpen).toHaveBeenCalledWith(undefined);
      expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    });

    it("a typed lower changes that record in place, in its own box, with its Undo", async () => {
      const undo = vi.fn(async () => {});
      const rig = setup(far(), { write: plainBox(3, undo) });
      type(field(), "1");
      fireEvent.blur(field());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "monster", name: "Monster Box", kind: "box" }), 1);
      expect(rig.api.notify).toHaveBeenCalledWith("Pulled 2 of #12 Elly De La Cruz from Monster Box. 1 left.", undo);
    });
  });

  it("a plain record in the picked box merges: the box's plain count plus the raise", async () => {
    const rig = setup(undefined, { write: plainBox(2) });
    type(field(), "5");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 5);
    expect(rig.api.notify).toHaveBeenCalledWith("Boxed 3 more of #12 Elly De La Cruz. 5 in Unsorted.", expect.any(Function));
  });

  it("plain lines of two acquired dates, a photo and a row in one box stay one editable record", async () => {
    const rig = setup(
      [
        {
          card: ELLY,
          copies: [
            line({ id: "a", quantity: 2, acquiredAt: "2026-09-01" }),
            line({ id: "b", quantity: 3, acquiredAt: "2026-11-02", slot: 4 }),
            line({ id: "c", quantity: 1, acquiredAt: "2026-11-03", hasPhotos: true }),
          ],
        },
      ],
      { write: boxWrite(6) },
    );
    expect(field().value).toBe("6");
    expect(field().readOnly).toBe(false);
    expect(plus().disabled).toBe(false);
    type(field(), "4");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 4);
  });

  describe("one detailed copy (a note, a price, a serial...)", () => {
    const noted = (over: Partial<Copy> = {}) => line({ id: "noted", quantity: 2, notes: "ding", ...over });
    const undoCopy = vi.fn(async () => {});

    it("a typed raise adds plain copies to the picked box and never clones or changes the copy", async () => {
      const copy = noted();
      const undo = vi.fn(async () => {});
      const rig = setup([{ card: ELLY, copies: [copy] }], { write: plainBox(0, undo) });
      type(field(), "5");
      fireEvent.blur(field());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 3);
      expect(rig.updateCopy).not.toHaveBeenCalled();
      expect(rig.removeCopy).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenCalledWith("Boxed 3 more of #12 Elly De La Cruz. 3 in Unsorted.", undo);
    });

    it("a serial-numbered copy: the + adds a plain copy, since the copy itself can only be 1", async () => {
      const copy = line({ id: "serial", quantity: 1, serialNumber: "3/10" });
      const rig = setup([{ card: ELLY, copies: [copy] }], { write: plainBox(0) });
      expect(field().value).toBe("1");
      fireEvent.click(plus());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 1);
      expect(rig.updateCopy).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenCalledWith("Boxed 1 more of #12 Elly De La Cruz. 1 in Unsorted.", expect.any(Function));
      // No error was shown: nothing the server refuses was asked.
      expect(screen.queryByText(/Didn't save/)).toBeNull();
    });

    it("a serial-numbered copy typed up goes the same way, and its mock refuses what the server refuses", async () => {
      const copy = line({ id: "serial", quantity: 1, serialNumber: "3/10" });
      const rig = setup([{ card: ELLY, copies: [copy] }], { write: plainBox(0) });
      await expect((rig.updateCopy as unknown as (c: Copy, p: Partial<Copy>) => Promise<unknown>)(copy, { quantity: 2 })).rejects.toThrow(SERIAL_REFUSAL);
      rig.updateCopy.mockClear();
      type(field(), "3");
      fireEvent.blur(field());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 2);
      expect(rig.updateCopy).not.toHaveBeenCalled();
    });

    it("a copy with its own price is not cloned with it: the + adds a plain copy", async () => {
      const rig = setup([{ card: ELLY, copies: [line({ id: "priced", quantity: 1, minPrice: 5 })] }], { write: plainBox(0) });
      fireEvent.click(plus());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 1);
      expect(rig.updateCopy).not.toHaveBeenCalled();
    });

    it("lowered: that copy's own quantity, said as pulled copies, with its Undo", async () => {
      const copy = noted();
      const rig = setup([{ card: ELLY, copies: [copy] }], { writeCopy: async () => ({ undo: undoCopy }) });
      type(field(), "1");
      fireEvent.blur(field());
      await flush();
      expect(rig.updateCopy).toHaveBeenCalledWith(copy, { quantity: 1 });
      expect(rig.setBoxQuantity).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenCalledWith("Pulled 1 of #12 Elly De La Cruz from Unsorted. 1 left.", undoCopy);
    });

    it("zeroed: it is removed through the store's removal, with its Undo", async () => {
      const copy = noted();
      const removeUndo = vi.fn(async () => {});
      const rig = setup([{ card: ELLY, copies: [copy] }], { removeWrite: async (c) => ({ removed: c, undo: removeUndo }) });
      type(field(), "0");
      fireEvent.blur(field());
      await flush();
      expect(rig.removeCopy).toHaveBeenCalledWith(copy);
      expect(rig.updateCopy).not.toHaveBeenCalled();
      expect(rig.setBoxQuantity).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenCalledWith("Pulled 2 of #12 Elly De La Cruz from Unsorted. 0 left.", removeUndo);
    });

    it("a copy with its own price, a trade flag, another condition, a cost or a location lowers in place too", async () => {
      for (const over of [{ minPrice: 4 }, { upForTrade: true }, { condition: "Mint" as const }, { costBasis: 1 }, { location: "Row 2" }]) {
        cleanup();
        const copy = line({ id: "one", quantity: 2, ...over });
        const rig = setup([{ card: ELLY, copies: [copy] }]);
        type(field(), "1");
        fireEvent.blur(field());
        await flush();
        expect(rig.updateCopy).toHaveBeenCalledWith(copy, { quantity: 1 });
      }
    });

    it("a serial copy is lowered (to 0) by removing it", async () => {
      const copy = line({ id: "serial", quantity: 1, serialNumber: "3/10" });
      const rig = setup([{ card: ELLY, copies: [copy] }]);
      type(field(), "0");
      fireEvent.blur(field());
      await flush();
      expect(rig.removeCopy).toHaveBeenCalledWith(copy);
    });

    it("sitting in another box: a raise still goes to the picked box, a lower stays in that box, and each says its own", async () => {
      const copy = noted({ ...MONSTER });
      const rig = setup([{ card: ELLY, copies: [copy] }], { write: plainBox(0) });
      expect(plus().getAttribute("aria-label")).toBe("Add one #12 Elly De La Cruz to Unsorted");
      type(field(), "3");
      fireEvent.blur(field());
      await flush();
      expect(rig.setBoxQuantity).toHaveBeenCalledWith(ELLY, expect.objectContaining({ id: "unsorted" }), 1);
      expect(rig.updateCopy).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenCalledWith("Boxed 1 more of #12 Elly De La Cruz. 1 in Unsorted.", expect.any(Function));
      cleanup();
      const rig2 = setup([{ card: ELLY, copies: [copy] }]);
      type(field(), "1");
      fireEvent.blur(field());
      await flush();
      expect(rig2.updateCopy).toHaveBeenCalledWith(copy, { quantity: 1 });
      expect(rig2.api.notify).toHaveBeenCalledWith("Pulled 1 of #12 Elly De La Cruz from Monster Box. 1 left.", expect.any(Function));
    });

    it("the + adds one plain copy each time, and rapid clicks lose no count", async () => {
      const copy = noted();
      const lands: (() => void)[] = [];
      const rig = setup([{ card: ELLY, copies: [copy] }], {
        write: (_c, _b, q) => new Promise((resolve) => lands.push(() => resolve({ before: q - 1, after: q, undo: async () => {} }))),
      });
      fireEvent.click(plus());
      fireEvent.click(plus());
      await flush();
      expect(field().value).toBe("4");
      expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
      await act(async () => lands[0]());
      await flush();
      await act(async () => lands[1]());
      expect(rig.setBoxQuantity.mock.calls.map((c) => c[2])).toEqual([1, 2]);
      expect(rig.updateCopy).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenLastCalledWith("Boxed 1 more of #12 Elly De La Cruz. 2 in Unsorted.", expect.any(Function));
    });

    it("a lower typed while a raise is still on its way is left to Details: the raise made a second record", async () => {
      const copy = noted();
      const lands: (() => void)[] = [];
      const rig = setup([{ card: ELLY, copies: [copy] }], {
        write: (_c, _b, q) => new Promise((resolve) => lands.push(() => resolve({ before: 0, after: q, undo: async () => {} }))),
      });
      fireEvent.click(plus());
      await flush();
      type(field(), "1");
      fireEvent.blur(field());
      await flush();
      expect(rig.updateCopy).not.toHaveBeenCalled();
      expect(rig.removeCopy).not.toHaveBeenCalled();
      expect(rig.api.notify).toHaveBeenCalledWith(expect.stringContaining("Open Details to change it."));
      await act(async () => lands[0]());
    });

    it("shows what the server refuses on a lower, in its words, and puts the number back", async () => {
      const rig = setup([{ card: ELLY, copies: [noted()] }], { writeCopy: async () => Promise.reject(new Error("That copy is gone.")) });
      type(field(), "1");
      fireEvent.blur(field());
      await flush();
      expect(field().value).toBe("2");
      expect(screen.getByText(/Didn't save:.*That copy is gone\..*Back to 2\./)).toBeTruthy();
      expect(rig.api.notify).toHaveBeenCalledWith(expect.stringContaining("didn't change"));
    });

    it("shows what the server refuses on a raise too", async () => {
      setup([{ card: ELLY, copies: [noted()] }], { write: async () => Promise.reject(new Error("That box is full.")) });
      type(field(), "4");
      fireEvent.blur(field());
      await flush();
      expect(field().value).toBe("2");
      expect(screen.getByText(/Didn't save:.*That box is full\..*Back to 2\./)).toBeTruthy();
    });
  });

  it("a card with a graded copy and one plain record still edits that record", async () => {
    const rig = setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "slab", graded: SLAB })] }], { write: boxWrite(2) });
    type(field(), "4");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(4);
  });
});

describe("two records or more: the field opens Details", () => {
  const split = () => [{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "far", quantity: 2, ...MONSTER })] }];
  const noteSplit = () => [{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "n", quantity: 1, notes: "ding", slot: 3 })] }];

  it("shows the sum, looks like any field, and is not disabled or dimmed", () => {
    setup(split());
    expect(field().value).toBe("4");
    expect(field().getAttribute("aria-disabled")).toBeNull();
    expect(field().className).not.toMatch(/opacity/);
    expect(field().tabIndex).toBe(0);
  });

  it("plain and non-plain lines in one box are two records too", () => {
    setup(noteSplit());
    expect(field().value).toBe("3");
    fireEvent.click(field());
  });

  it("is read as opening details, with the reason as its title and its description", () => {
    setup(split());
    expect(field().readOnly).toBe(true);
    expect(field().getAttribute("aria-roledescription")).toBe("details opener");
    expect(field().title).toBe("Split across more than one record. Open Details to change it.");
    const reason = document.getElementById(field().getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(reason.className).toContain("sr-only");
    expect(reason.textContent).toBe("Split across more than one record. Open Details to change it.");
  });

  it("a click on the field opens the card's copies and writes nothing", async () => {
    const rig = setup(split());
    fireEvent.click(field());
    await flush();
    expect(rig.onOpen).toHaveBeenCalledTimes(1);
    expect(rig.onOpen).toHaveBeenCalledWith(undefined);
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(rig.updateCopy).not.toHaveBeenCalled();
    expect(rig.removeCopy).not.toHaveBeenCalled();
  });

  it("a click on the + does the same, enabled and named for what it does", async () => {
    const rig = setup(split());
    expect(plus().disabled).toBe(false);
    expect(plus().getAttribute("aria-label")).toBe("Open details to add one #12 Elly De La Cruz");
    fireEvent.click(plus());
    await flush();
    expect(rig.onOpen).toHaveBeenCalledTimes(1);
    expect(rig.onOpen).toHaveBeenCalledWith(undefined);
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(rig.api.notify).not.toHaveBeenCalled();
  });

  it("focus alone opens nothing, and a text change cannot happen", () => {
    const rig = setup(split());
    field().focus();
    expect(rig.onOpen).not.toHaveBeenCalled();
    type(field(), "9");
    expect(field().value).toBe("4");
  });

  it("Enter opens it, and so does a digit; other keys do not", () => {
    const rig = setup(split());
    field().focus();
    fireEvent.keyDown(field(), { key: "Escape" });
    fireEvent.keyDown(field(), { key: "a" });
    fireEvent.keyDown(field(), { key: "Tab" });
    expect(rig.onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(rig.onOpen).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(field(), { key: "7" });
    expect(rig.onOpen).toHaveBeenCalledTimes(2);
    expect(rig.onOpen).toHaveBeenLastCalledWith(undefined);
  });

  it("opens even where raising is held: nothing is being added", () => {
    const rig = setup(split(), { raiseHeld: { message: "Set a common price first to box more." } });
    expect(plus().disabled).toBe(false);
    fireEvent.click(plus());
    fireEvent.click(field());
    expect(rig.onOpen).toHaveBeenCalledTimes(2);
  });

  it("→ and ← still walk the row's controls", () => {
    setup(split());
    field().focus();
    field().setSelectionRange(1, 1);
    fireEvent.keyDown(field(), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Details for / }));
  });

  it("a lone raw record is not split: the field is editable", () => {
    setup([{ card: ELLY, copies: [line(), line({ id: "slab", graded: SLAB })] }]);
    expect(field().readOnly).toBe(false);
    expect(field().getAttribute("aria-roledescription")).toBeNull();
  });
});

describe("the common price holds a raise (NEO-844)", () => {
  const held = { noteId: "note-1", message: "Set a common price first to box more." };

  it("refuses a typed raise, with the number back and the reason said, and writes nothing", async () => {
    const rig = setup(undefined, { raiseHeld: held });
    type(field(), "5");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("2");
    expect(screen.getByText(/Didn't save: Set a common price first to box more\. Back to 2\./)).toBeTruthy();
  });

  it("turns the + off, pointing at the note and carrying the reason as its title", () => {
    setup(undefined, { raiseHeld: held });
    expect(plus().disabled).toBe(true);
    expect(plus().getAttribute("aria-describedby")).toBe("note-1");
    expect(plus().title).toBe(held.message);
  });

  it("a row with no note of its own carries the reason itself for a reader", () => {
    setup(undefined, { raiseHeld: { message: "Set a common price on this card's checklist first to box more." } });
    const reason = document.getElementById(plus().getAttribute("aria-describedby")!)!;
    expect(reason.textContent).toBe("Set a common price on this card's checklist first to box more.");
    expect(reason.className).toContain("sr-only");
  });

  it("never holds a lowering: down to 1, and down to 0 on a noted copy, still write", async () => {
    const rig = setup(undefined, { raiseHeld: held, write: boxWrite(2) });
    type(field(), "1");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity.mock.calls[0][2]).toBe(1);
    cleanup();
    const copy = line({ notes: "ding" });
    const rig2 = setup([{ card: ELLY, copies: [copy] }], { raiseHeld: held });
    type(field(), "0");
    fireEvent.blur(field());
    await flush();
    expect(rig2.removeCopy).toHaveBeenCalledWith(copy);
  });
});

describe("the row at a glance (NEO-844)", () => {
  const chipsOf = () => screen.queryAllByRole("button", { name: /open details for this copy of/ });

  it("has no leading in-stock number and no column labels of its own where a header sits above", () => {
    setup([{ card: ELLY, copies: [line({ quantity: 2 }), line({ id: "slab", graded: SLAB })] }]);
    expect(document.body.textContent).not.toMatch(/in stock|In Unsorted|Loading stock/i);
    expect(screen.queryByText("Price")).toBeNull();
    expect(screen.queryByText("Raw")).toBeNull();
  });

  it("a search hit names its own columns: Price and Raw", () => {
    setup([{ card: ELLY, copies: [line()] }], { labelled: true, commonPrice: 0.5 });
    expect(screen.getByText("Price")).toBeTruthy();
    expect(screen.getByText("Raw")).toBeTruthy();
    expect(screen.queryByText("In stock")).toBeNull();
  });

  it("says nothing beside the row: no condition, serial, trade or box words", () => {
    setup([
      {
        card: ELLY,
        copies: [line({ quantity: 2, condition: "Mint", serialNumber: "3/10", upForTrade: true, notes: "ding", costBasis: 2 }), line({ id: "far", ...MONSTER })],
      },
    ]);
    expect(document.body.textContent).not.toMatch(/Raw Mint|3\/10|for trade|in Monster Box|has a|with a/);
  });

  describe("graded chips", () => {
    it("one chip per graded copy: a line of two is two chips, a second grade a third", () => {
      setup([
        {
          card: ELLY,
          copies: [line({ id: "a", quantity: 2, graded: SLAB }), line({ id: "b", quantity: 1, graded: { grader: "BGS", grade: "9.5" } }), line({ id: "raw" })],
        },
      ]);
      expect(chipsOf().map((c) => c.textContent)).toEqual(["PSA 9", "PSA 9", "BGS 9.5"]);
      expect(chipsOf().map((c) => c.getAttribute("aria-label"))).toEqual([
        "PSA 9, open details for this copy of #12 Elly De La Cruz",
        "PSA 9, open details for this copy of #12 Elly De La Cruz",
        "BGS 9.5, open details for this copy of #12 Elly De La Cruz",
      ]);
    });

    it("each chip is a target of at least 24px from sm up, and 44px on a phone (WCAG 2.5.8)", () => {
      setup([{ card: ELLY, copies: [line({ id: "a", graded: SLAB })] }]);
      const [chip] = chipsOf();
      expect(chip.className).toContain("min-h-6");
      expect(chip.className).toContain("min-w-6");
      expect(chip.className).toContain("max-sm:min-h-11");
      expect(chip.className).toContain("max-sm:min-w-11");
    });

    it("a card with no graded copy has none, and an emptied graded line draws none", () => {
      setup([{ card: ELLY, copies: [line(), line({ id: "gone", graded: SLAB, quantity: 0 })] }]);
      expect(chipsOf()).toHaveLength(0);
    });

    it("each chip opens the card with THAT copy's form open, whatever else the card holds; the two of one line open the same", () => {
      const rig = setup([{ card: ELLY, copies: [line({ id: "a", quantity: 2, graded: SLAB }), line({ id: "b", graded: { grader: "PSA", grade: "10" } })] }]);
      const [first, second, third] = chipsOf();
      fireEvent.click(first);
      fireEvent.click(second);
      fireEvent.click(third);
      expect(rig.onOpen.mock.calls).toEqual([
        ["a", "copy"],
        ["a", "copy"],
        ["b", "copy"],
      ]);
    });

    it("a click on a chip opens only its copy: the row's own click does not also fire", () => {
      const rig = setup([{ card: ELLY, copies: [line({ id: "a", graded: SLAB })] }]);
      fireEvent.click(chipsOf()[0]);
      expect(rig.onOpen).toHaveBeenCalledTimes(1);
      expect(rig.onOpen).toHaveBeenCalledWith("a", "copy");
    });

    it("are no Tab stops: the field stays the only one, and ← from its start walks the chips", () => {
      setup([{ card: ELLY, copies: [line(), line({ id: "a", quantity: 1, graded: SLAB }), line({ id: "b", quantity: 1, graded: { grader: "PSA", grade: "10" } })] }]);
      const [first, second] = chipsOf();
      expect(first.tabIndex).toBe(-1);
      expect(second.tabIndex).toBe(-1);
      field().focus();
      field().setSelectionRange(0, 0);
      fireEvent.keyDown(field(), { key: "ArrowLeft" });
      expect(document.activeElement).toBe(second);
      fireEvent.keyDown(second, { key: "ArrowLeft" });
      expect(document.activeElement).toBe(first);
      fireEvent.keyDown(first, { key: "ArrowLeft" });
      expect(document.activeElement).toBe(first);
      fireEvent.keyDown(first, { key: "ArrowRight" });
      fireEvent.keyDown(second, { key: "ArrowRight" });
      expect(document.activeElement).toBe(field());
    });

    it("← in the middle of a typed number moves the caret, not the focus", () => {
      setup([{ card: ELLY, copies: [line(), line({ id: "a", graded: SLAB })] }]);
      type(field(), "12");
      field().focus();
      field().setSelectionRange(1, 1);
      fireEvent.keyDown(field(), { key: "ArrowLeft" });
      expect(document.activeElement).toBe(field());
    });

    it("has a 44px hit area on a phone around a chip that stays small", () => {
      setup([{ card: ELLY, copies: [line({ id: "a", graded: SLAB })] }]);
      expect(chipsOf()[0].className).toContain("max-sm:min-h-11");
    });
  });

  describe("the note chip", () => {
    it("shows once for any in-stock copy with a note, a graded one too, titled with the notes", () => {
      setup([{ card: ELLY, copies: [line({ notes: "corner ding" }), line({ id: "g", graded: SLAB, notes: "slab scuff" })] }]);
      const chips = screen.getAllByText("Has a note");
      expect(chips.length).toBeGreaterThan(0);
      for (const chip of chips) {
        expect(chip.closest("[title]")!.getAttribute("title")).toBe("corner ding\nslab scuff");
        expect(chip.closest("[title]")!.textContent).toBe("Has a note");
      }
    });

    it("is not drawn without a note, or for an emptied line", () => {
      setup([{ card: ELLY, copies: [line(), line({ id: "gone", quantity: 0, notes: "x" })] }]);
      expect(screen.queryByText("Has a note")).toBeNull();
    });

    it("is not a control", () => {
      setup([{ card: ELLY, copies: [line({ notes: "ding" })] }]);
      expect(screen.getAllByText("Has a note")[0].closest("button")).toBeNull();
    });
  });

  describe("the price", () => {
    const price = () => document.body.textContent;

    it("is the raw copies' one price, said once to a reader as a price", () => {
      setup([{ card: ELLY, copies: [line({ quantity: 3 })] }], { commonPrice: 0.18 });
      expect(screen.getByText("$0.18")).toBeTruthy();
      expect(screen.getByText("Price $0.18").className).toContain("sr-only");
    });

    it("is lowest to highest when copies differ: $0.18-$5", () => {
      setup([{ card: ELLY, copies: [line(), line({ id: "own", minPrice: 5, quantity: 1 })] }], { commonPrice: 0.18 });
      expect(screen.getByText("$0.18-$5")).toBeTruthy();
      expect(screen.getByText("Price $0.18 to $5")).toBeTruthy();
    });

    it("leaves a graded copy's price out", () => {
      setup([{ card: ELLY, copies: [line(), line({ id: "slab", graded: SLAB, minPrice: 90 })] }], { commonPrice: 0.18 });
      expect(screen.getByText("$0.18")).toBeTruthy();
      expect(price()).not.toContain("$90");
    });

    it("says nothing with no price known, no raw copy, or nothing in stock", () => {
      setup([{ card: ELLY, copies: [line()] }], { commonPrice: null });
      expect(price()).not.toMatch(/\$|Price/);
      cleanup();
      setup([{ card: ELLY, copies: [line({ id: "slab", graded: SLAB })] }], { commonPrice: 0.18 });
      expect(price()).not.toMatch(/\$|Price/);
      cleanup();
      setup([{ card: ELLY, copies: [] }], { commonPrice: 0.18 });
      expect(price()).not.toMatch(/\$|Price/);
    });

    it("draws nothing while the common price is not known yet", () => {
      setup([{ card: ELLY, copies: [line()] }], { commonPrice: undefined });
      expect(price()).not.toMatch(/\$/);
    });

    it("comes before the field in the row", () => {
      setup([{ card: ELLY, copies: [line()] }], { commonPrice: 0.18 });
      expect(screen.getByText("$0.18").compareDocumentPosition(field()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe("the name", () => {
    const nameEl = () => screen.getByText(/Elly De La Cruz/);

    it("is full ink with a raw copy, or only a graded one, in stock", () => {
      setup([{ card: ELLY, copies: [line()] }]);
      expect(nameEl().className).toContain("text-ink");
      expect(nameEl().className).not.toContain("text-ink-3");
      cleanup();
      setup([{ card: ELLY, copies: [line({ id: "slab", graded: SLAB })] }]);
      expect(nameEl().className).not.toContain("text-ink-3");
    });

    it("is muted when the dealer has no copy in any box", () => {
      setup([{ card: ELLY, copies: [] }]);
      expect(nameEl().className).toContain("text-ink-3");
    });

    it("wraps rather than clipping, beside and below", () => {
      setup();
      expect(nameEl().className).toContain("break-words");
      expect(nameEl().className).not.toMatch(/truncate/);
    });
  });

  describe("a variation row", () => {
    it("takes its name on a line of its own with chips, price and count in the strip beneath", () => {
      const variation: Card = { ...card("k3", "12", "Elly De La Cruz"), cardVariation: "Photo", isVariation: true };
      setup([{ card: variation, copies: [line({ cardId: "k3", id: "raw" }), line({ cardId: "k3", id: "g", quantity: 1, graded: SLAB })] }], { commonPrice: 0.18 });
      const row = field().closest("li")!;
      const strip = field().closest("div.flex-wrap")!;
      expect(row.contains(strip)).toBe(true);
      expect(strip.querySelector("button[aria-label^='PSA 9']")).toBeTruthy();
      expect(strip.textContent).toContain("$0.18");
      expect(strip.className).toContain("sm:contents");
    });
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

  it("sits with the field", async () => {
    setup();
    await typeAndLeave("5");
    const mark = saved()!;
    expect(mark.closest("li")!.contains(mark)).toBe(true);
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


describe("NEO-973 — a no at the take-down warning", () => {
  const no = async () => {
    throw new TakeDownDeclined();
  };

  it("puts the number back and says nothing", async () => {
    const rig = setup(undefined, { write: no });
    type(field(), "0");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    expect(field().value).toBe("2");
    expect(field().getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByText("Saving")).toBeNull();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.queryByText(/Didn't save/)).toBeNull();
    expect(rig.api.notify).not.toHaveBeenCalled();
    // The next count writes as ever.
    type(field(), "1");
    fireEvent.blur(field());
    await flush();
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(2);
  });

  it("the warning taking the keyboard is not leaving the field: nothing half-typed is written", async () => {
    const rig = setup();
    const warning = document.createElement("div");
    warning.setAttribute("data-take-down", "");
    const cancel = warning.appendChild(document.createElement("button"));
    document.body.appendChild(warning);
    type(field(), "1");
    fireEvent.blur(field(), { relatedTarget: cancel });
    await flush();
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("1");
    warning.remove();
  });
});
