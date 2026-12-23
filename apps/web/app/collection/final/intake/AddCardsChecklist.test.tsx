import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { CollectionModeProvider } from "../mode";
import { DemoCollectionProvider, demoVariantId } from "../data/demoStore";
import { SideProvider, type Side } from "../data/store";
import { DEMO_TARGET_BOX_KEY } from "../inventory/targetBox";
import { PageApiContext, type PageApi } from "../pageApi";
import { initialCollectionState, MAIN_BINDER_ID, SHOW_BOX_ID, UNSORTED_BOX_ID } from "../store";
import AddCardsChecklist from "./AddCardsChecklist";

/**
 * NEO-750 — Add cards shows the picked set's checklist: the Checklists tab's
 * own component, on whichever side the page is, working on the run's home.
 * Mounted here on the demo store (the Convex client module is mocked empty:
 * touching it would throw).
 */
vi.mock("convex/react", () => ({}));
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

const CHROME = "2024-topps-chrome-baseball";
const BASE = demoVariantId(CHROME, { type: "Base", name: null });
const TITLE = "2024 Topps Chrome Base";

const openCard = vi.fn();
const pageApi = { notify: vi.fn(), openCard, inform: vi.fn(), run: vi.fn() } as unknown as PageApi;

function ui(side: Side, homeId: string | null, selectedCardId: string | null = null) {
  return (
    <Theme>
      <MemoryRouter initialEntries={[`/${side === "inventory" ? "inventory" : "collection"}?tab=add`]}>
        <CollectionModeProvider mode="app" surface={side}>
          <DemoCollectionProvider storageKey="nb-add-cards-checklist-test">
            <SideProvider value={side}>
              <PageApiContext.Provider value={pageApi}>
                <AddCardsChecklist variantId={BASE} title={TITLE} homeId={homeId} selectedCardId={selectedCardId} />
              </PageApiContext.Provider>
            </SideProvider>
          </DemoCollectionProvider>
        </CollectionModeProvider>
      </MemoryRouter>
    </Theme>
  );
}

function renderChecklist(side: Side, homeId: string | null = null, selectedCardId: string | null = null) {
  return render(ui(side, homeId, selectedCardId));
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  openCard.mockClear();
  vi.mocked(pageApi.run).mockReset();
});
afterEach(cleanup);

describe("AddCardsChecklist", () => {
  it("is the collection's checklist on the collection side, named Checklist, <set>", () => {
    renderChecklist("collection");
    const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
    expect(within(region).getByRole("heading", { level: 3, name: `Checklist, ${TITLE}` })).toBeTruthy();
    // Have / Want / Trade rows and the set's own search, as on the Checklists tab.
    expect(within(region).getByRole("searchbox", { name: "Search this checklist" })).toBeTruthy();
    expect(within(region).getAllByRole("button", { name: /^Have #/ }).length).toBeGreaterThan(3);
    // Never named like the set's own checklist on the Checklists tab.
    expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
  });

  it("is the inventory's quantity checklist on the inventory side", () => {
    renderChecklist("inventory");
    const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
    expect(within(region).getByRole("list", { name: "Quantities" })).toBeTruthy();
    expect(within(region).getByRole("textbox", { name: "Add a range to Unsorted" })).toBeTruthy();
    expect(within(region).queryByRole("button", { name: /^Have #/ })).toBeNull();
  });

  it("a Details press opens the card through the page's own open", () => {
    renderChecklist("collection");
    const details = screen.getAllByRole("button", { name: /^Details for #/ })[0];
    fireEvent.click(details);
    expect(openCard).toHaveBeenCalledTimes(1);
  });

  it.each(["collection", "inventory"] as const)(
    "scrolls with the page on the %s side: nothing around it clips or caps it (NEO-965)",
    (side) => {
      const { container } = renderChecklist(side);
      let el = screen.getByRole("region", { name: `Checklist, ${TITLE}` }).parentElement;
      while (el && el !== container) {
        expect(el.className).not.toMatch(/(^|\s|:)(overflow|max-h)-/);
        el = el.parentElement;
      }
      // The walk got there: the region really is inside what was rendered.
      expect(el).toBe(container);
    },
  );

  describe("on the inventory, the run's box", () => {
    it("counts in the run's box, not the Checklists tab's default", () => {
      renderChecklist("inventory", SHOW_BOX_ID);
      const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
      expect(within(region).getByRole("textbox", { name: "Add a range to Show box" })).toBeTruthy();
      expect(within(region).getByText("Show box")).toBeTruthy();
      expect(within(region).getByRole("textbox", { name: "Add a range to Show box" })).toBeTruthy();
      // No box filter on the checklist: the run's box is only where adds go.
      expect(within(region).queryByRole("radio", { name: "In Show box" })).toBeNull();
      // There is no second picker.
      expect(screen.queryByRole("combobox", { name: "Adding to" })).toBeNull();
    });

    it("follows the run's box when it changes", () => {
      const { rerender } = renderChecklist("inventory", SHOW_BOX_ID);
      expect(screen.getByRole("textbox", { name: "Add a range to Show box" })).toBeTruthy();
      rerender(ui("inventory", UNSORTED_BOX_ID));
      expect(screen.getByRole("textbox", { name: "Add a range to Unsorted" })).toBeTruthy();
      rerender(ui("inventory", SHOW_BOX_ID));
      expect(screen.getByRole("textbox", { name: "Add a range to Show box" })).toBeTruthy();
    });

    it("writes neither the kept pick nor box= and ignores both", () => {
      window.localStorage.setItem(DEMO_TARGET_BOX_KEY, SHOW_BOX_ID);
      renderChecklist("inventory", UNSORTED_BOX_ID);
      expect(screen.getByRole("textbox", { name: "Add a range to Unsorted" })).toBeTruthy();
      expect(window.localStorage.getItem(DEMO_TARGET_BOX_KEY)).toBe(SHOW_BOX_ID);
      cleanup();
      window.localStorage.clear();
      renderChecklist("inventory", SHOW_BOX_ID);
      expect(window.localStorage.getItem(DEMO_TARGET_BOX_KEY)).toBeNull();
    });

    it("with no box of its own to follow, falls back to the Checklists tab's pick", () => {
      window.localStorage.setItem(DEMO_TARGET_BOX_KEY, SHOW_BOX_ID);
      renderChecklist("inventory", null);
      expect(screen.getByRole("textbox", { name: "Add a range to Show box" })).toBeTruthy();
    });

    it("does not point the list at the Adding to hint, which is not on this screen", () => {
      renderChecklist("inventory", SHOW_BOX_ID);
      expect(screen.getByRole("list", { name: "Quantities" }).hasAttribute("aria-describedby")).toBe(false);
    });

    it("does not point the list at the hint when there is no box to follow either (no picker, so no hint on the page)", () => {
      renderChecklist("inventory", null);
      expect(screen.getByRole("textbox", { name: "Add a range to Unsorted" })).toBeTruthy();
      const list = screen.getByRole("list", { name: "Quantities" });
      expect(list.hasAttribute("aria-describedby")).toBe(false);
      expect(document.getElementById("nb-quick-entry-hint")).toBeNull();
    });
  });

  describe("on the inventory, a set with no common price (NEO-844)", () => {
    const NOTE = "Price tag first! Set a common price above before you stock this checklist.";

    beforeEach(() => {
      // The demo seeds 25¢ on every checklist; this visitor has none.
      window.sessionStorage.setItem(
        "nb-add-cards-checklist-test",
        JSON.stringify({ ...initialCollectionState(), commonPrices: {} }),
      );
    });

    it("keeps the checklist's own price line and its holds, but not a second yellow note: the run bar's is the one", () => {
      renderChecklist("inventory", UNSORTED_BOX_ID);
      const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
      // The standalone line, with its label and the choices.
      expect(within(region).getByText("No common price yet")).toBeTruthy();
      // Named for the set, not for the region heading: the same words as the Inventory tab.
      expect(within(region).getByRole("button", { name: `Other common price for ${TITLE}` })).toBeTruthy();
      expect(within(region).getByRole("group", { name: `Quick common prices for ${TITLE}` })).toBeTruthy();
      expect(within(region).queryByRole("button", { name: /common price for Checklist, / })).toBeNull();
      expect(within(region).getByRole("button", { name: `Set the common price for ${TITLE} to 25¢` })).toBeTruthy();
      // No visible note: the words are for a screen reader only, and the held controls point at them.
      const note = within(region).getByText(NOTE);
      expect(note.className).toContain("sr-only");
      expect(note.closest("div[class*='border-notice-warn-rule']")).toBeNull();
      const range = within(region).getByRole("textbox", { name: "Add a range to Unsorted" }) as HTMLInputElement;
      expect(range.readOnly).toBe(true);
      expect((range.getAttribute("aria-describedby") ?? "").split(" ")).toContain(note.id);
    });

    it("with no run box to follow the run bar says nothing about this box, so the checklist shows its own note", () => {
      renderChecklist("inventory", null);
      const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
      const note = within(region).getByText(NOTE);
      expect(note.className).not.toContain("sr-only");
      expect(note.closest("div[class*='border-notice-warn-rule']")).not.toBeNull();
    });

    it("setting the price clears the hold and the words together", async () => {
      vi.mocked(pageApi.run).mockImplementation((async (write: () => Promise<unknown>) => write()) as never);
      renderChecklist("inventory", UNSORTED_BOX_ID);
      const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
      fireEvent.click(within(region).getByRole("button", { name: `Set the common price for ${TITLE} to 25¢` }));
      await waitFor(() => expect(within(region).queryByText(NOTE)).toBeNull());
      expect(within(region).queryByText("No common price yet")).toBeNull();
      expect((within(region).getByRole("textbox", { name: "Add a range to Unsorted" }) as HTMLInputElement).readOnly).toBe(false);
    });
  });

  describe("on the collection, the run's binder", () => {
    it("without a binder to follow it is the Checklists tab's: the Binder picker stands", () => {
      renderChecklist("collection", null);
      expect(screen.getByRole("combobox", { name: "Binder" })).toBeTruthy();
    });

    it("files into the run's binder: no Binder picker, and its name leads the count", () => {
      renderChecklist("collection", MAIN_BINDER_ID);
      const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
      expect(within(region).queryByRole("combobox", { name: "Binder" })).toBeNull();
      expect(within(region).getByText(/^In Main:/)).toBeTruthy();
    });
  });
});
