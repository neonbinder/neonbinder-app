import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { HIT_NO_PRICE_MESSAGE, InventorySearchHitRow, PRICE_LOADING_MESSAGE } from "./QuantityRow";
import { QuickEntryProvider } from "./QuickEntry";
import { CollectionModeProvider } from "../mode";
import { PageApiContext, type PageApi } from "../pageApi";
import { CollectionStoreContext, type CollectionActions, type CollectionData, type CollectionStoreValue } from "../data/store";
import { REAL_CAPABILITIES, type Card, type Container, type Copy } from "../data/types";

/**
 * NEO-844 — a search hit on the inventory side holds a raise by the card's own
 * checklist: no common price, or one still loading, turns the + off with the
 * reason; a price lets it go. A hit spans checklists, so the row reads its own
 * variant's price.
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
const CARD: Card = {
  id: "k1",
  set: SET,
  variant: VARIANT,
  cardNumber: "12",
  players: [{ id: "p-k1", name: "Elly De La Cruz" }],
  teams: [{ id: "t", location: "Cincinnati", name: "Reds" }],
  printRun: null,
  unnumberedPrintRun: null,
  features: [],
  cardVariation: null,
  isVariation: false,
  sortOrder: 12,
  finish: { kind: "standard" },
};
const SHELF: Container[] = [
  { id: "main", kind: "binder", system: "main", name: "Main", count: null },
  { id: "unsorted", kind: "box", system: "unsorted", name: "Unsorted", count: null },
];
const BOXED: Copy = {
  id: "line1",
  cardId: CARD.id,
  variantId: VARIANT.id,
  setId: SET.id,
  homeId: "unsorted",
  homeKind: "box",
  homeName: "Unsorted",
  upForTrade: false,
  quantity: 2,
  acquiredAt: "2026-10-01",
  notes: "",
};

/** The caller's common prices by variant for the next render; undefined = still loading. */
type Prices = Record<string, number> | undefined;

function renderHit(initial: Prices) {
  let prices = initial;
  const setBoxQuantity = vi.fn(async (_c: Card, _b: Container, q: number) => ({ before: 2, after: q, undo: async () => {} }));
  const notify = vi.fn();
  const tree = () => {
    const data = {
      useContainers: () => SHELF,
      useDemoExtension: () => undefined,
      useDefaultCondition: () => "Excellent",
      useCopiesOf: () => [BOXED],
      useCommonPrices: (ids: string[] | null) => (ids === null ? undefined : prices),
    } as unknown as CollectionData;
    const value = {
      kind: "convex",
      capabilities: REAL_CAPABILITIES,
      data,
      actions: { setBoxQuantity, updateCopy: vi.fn(), removeCopy: vi.fn(), setCommonPrice: vi.fn() } as unknown as CollectionActions,
    } as CollectionStoreValue;
    const pageApi = { openCard: vi.fn(), goToChecklists: vi.fn(), openSuggestion: vi.fn(), notify, inform: vi.fn(), undoLast: vi.fn(), run: vi.fn() } as PageApi;
    return (
      <Theme>
        <MemoryRouter initialEntries={["/inventory?q=elly"]}>
          <CollectionStoreContext.Provider value={value}>
            <CollectionModeProvider mode="app" surface="inventory">
              <PageApiContext.Provider value={pageApi}>
                <QuickEntryProvider>
                  <ul data-qty-list="">
                    <InventorySearchHitRow card={CARD} actions={{ open: vi.fn() }} showSet />
                  </ul>
                </QuickEntryProvider>
              </PageApiContext.Provider>
            </CollectionModeProvider>
          </CollectionStoreContext.Provider>
        </MemoryRouter>
      </Theme>
    );
  };
  const view = render(tree());
  /** The same row, with the prices now read (what the server's answer does). */
  const setPrices = (next: Prices) => {
    prices = next;
    view.rerender(tree());
  };
  return { ...view, setBoxQuantity, notify, setPrices };
}

const plus = () => screen.getByRole("button", { name: /^(Add one|Open details to add one) / }) as HTMLButtonElement;
const field = () => screen.getByRole("textbox", { name: /^Quantity of / }) as HTMLInputElement;
const HOLD_NOTE = /Price tag first! 2024 Topps Chrome Base has no common price yet\./;
const firstChoice = () => screen.getByRole("button", { name: "Set the common price for 2024 Topps Chrome Base to 18¢" });

afterEach(cleanup);

describe("InventorySearchHitRow holds a raise by its own checklist's common price (NEO-844)", () => {
  it("with no common price the + stays pressable, carries the reason, and shows no choices until pressed", () => {
    renderHit({});
    expect(plus().disabled).toBe(false);
    expect(plus().title).toBe(HIT_NO_PRICE_MESSAGE);
    expect(document.getElementById(plus().getAttribute("aria-describedby")!)?.textContent).toBe(HIT_NO_PRICE_MESSAGE);
    expect(screen.queryByText(HOLD_NOTE)).toBeNull();
  });

  it("another variant's price is no stand-in", () => {
    renderHit({ other: 0.25 });
    expect(plus().disabled).toBe(false);
    expect(plus().title).toBe(HIT_NO_PRICE_MESSAGE);
  });

  it("pressing the + adds nothing, shows the price choices under the row, and puts the keyboard on the first", () => {
    const rig = renderHit({});
    fireEvent.click(plus());
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(screen.getByText(HOLD_NOTE)).toBeTruthy();
    expect(screen.getByRole("group", { name: "Quick common prices for 2024 Topps Chrome Base" })).toBeTruthy();
    expect(document.activeElement).toBe(firstChoice());
    expect(rig.notify).toHaveBeenCalledWith(`#12 Elly De La Cruz didn't change. ${HIT_NO_PRICE_MESSAGE}`);
    // The choices are inside the row's own card, under its line.
    expect(screen.getByText(HOLD_NOTE).closest("li")).toBe(field().closest("li"));
  });

  it("a typed raise is refused as before, and shows the choices the same way", () => {
    const rig = renderHit({});
    fireEvent.change(field(), { target: { value: "5" } });
    fireEvent.blur(field());
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(field().value).toBe("2");
    expect(screen.getByText(`Didn't save: ${HIT_NO_PRICE_MESSAGE} Back to 2.`)).toBeTruthy();
    expect(screen.getByText(HOLD_NOTE)).toBeTruthy();
    expect(document.activeElement).toBe(firstChoice());
  });

  it("setting the price takes the choices away and gives the keyboard back to the field a typed raise came from", () => {
    const rig = renderHit({});
    field().focus();
    fireEvent.change(field(), { target: { value: "5" } });
    fireEvent.blur(field());
    expect(document.activeElement).toBe(firstChoice());
    rig.setPrices({ [VARIANT.id]: 0.18 });
    expect(screen.queryByText(HOLD_NOTE)).toBeNull();
    expect(document.activeElement).toBe(field());
    // Nothing was added by itself.
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    expect(plus().disabled).toBe(false);
  });

  it("setting the price gives the keyboard back to the + a press of it came from", () => {
    const rig = renderHit({});
    fireEvent.click(plus());
    rig.setPrices({ [VARIANT.id]: 0.25 });
    expect(screen.queryByText(HOLD_NOTE)).toBeNull();
    expect(document.activeElement).toBe(plus());
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
  });

  it("Escape puts the choices away and gives the keyboard back, with nothing written", () => {
    const rig = renderHit({});
    fireEvent.click(plus());
    fireEvent.keyDown(firstChoice(), { key: "Escape" });
    expect(screen.queryByText(HOLD_NOTE)).toBeNull();
    expect(document.activeElement).toBe(plus());
    expect(rig.setBoxQuantity).not.toHaveBeenCalled();
    // A second press asks again.
    fireEvent.click(plus());
    expect(document.activeElement).toBe(firstChoice());
  });

  it("a keyboard the collector has moved elsewhere is not taken back", () => {
    const rig = renderHit({});
    fireEvent.click(plus());
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    rig.setPrices({ [VARIANT.id]: 0.25 });
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("a lowering is never held, and shows no choices", async () => {
    const rig = renderHit({});
    fireEvent.change(field(), { target: { value: "1" } });
    fireEvent.blur(field());
    await act(async () => {});
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(HOLD_NOTE)).toBeNull();
  });

  it("while the price loads the + is off and says to try again in a moment, with no choices", () => {
    renderHit(undefined);
    expect(plus().disabled).toBe(true);
    expect(plus().title).toBe(PRICE_LOADING_MESSAGE);
    expect(screen.queryByText(HOLD_NOTE)).toBeNull();
  });

  it("with a common price the + works", async () => {
    const rig = renderHit({ [VARIANT.id]: 0.25 });
    expect(plus().disabled).toBe(false);
    expect(plus().title).toBe("");
    fireEvent.click(plus());
    await act(async () => {});
    expect(rig.setBoxQuantity).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(HOLD_NOTE)).toBeNull();
  });
});
