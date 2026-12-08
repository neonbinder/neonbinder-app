import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import type { RowActions } from "../CardRows";
import { CollectionModeProvider } from "../mode";
import { DemoCollectionProvider, demoVariantId } from "../data/demoStore";
import { SideProvider, type Side } from "../data/store";
import { PageApiContext, type PageApi } from "../pageApi";
import AddCardsChecklist from "./AddCardsChecklist";

/**
 * NEO-750 — Add cards shows the picked set's checklist: the Checklists tab's
 * own component, on whichever side the page is. Mounted here on the demo store
 * (the Convex client module is mocked empty: touching it would throw).
 */
vi.mock("convex/react", () => ({}));
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

const CHROME = "2024-topps-chrome-baseball";
const BASE = demoVariantId(CHROME, { type: "Base", name: null });
const TITLE = "2024 Topps Chrome Base";

const pageApi = { notify: vi.fn(), openCard: vi.fn(), inform: vi.fn(), run: vi.fn() } as unknown as PageApi;

function actionsStub(): RowActions {
  return {
    have: vi.fn(),
    removeLine: vi.fn(),
    addAnother: vi.fn(),
    toggleWant: vi.fn(),
    toggleTrade: vi.fn(),
    open: vi.fn(),
  };
}

function renderChecklist(side: Side, actions: RowActions, selectedCardId: string | null = null) {
  render(
    <Theme>
      <MemoryRouter initialEntries={[`/${side === "inventory" ? "inventory" : "collection"}?tab=add`]}>
        <CollectionModeProvider mode="app" surface={side}>
          <DemoCollectionProvider storageKey="nb-add-cards-checklist-test">
            <SideProvider value={side}>
              <PageApiContext.Provider value={pageApi}>
                <AddCardsChecklist variantId={BASE} title={TITLE} actions={actions} selectedCardId={selectedCardId} />
              </PageApiContext.Provider>
            </SideProvider>
          </DemoCollectionProvider>
        </CollectionModeProvider>
      </MemoryRouter>
    </Theme>,
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("AddCardsChecklist", () => {
  it("is the collection's checklist on the collection side, named Checklist, <set>", () => {
    renderChecklist("collection", actionsStub());
    const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
    expect(within(region).getByRole("heading", { level: 3, name: `Checklist, ${TITLE}` })).toBeTruthy();
    // Have / Want / Trade rows and the set's own search, as on the Checklists tab.
    expect(within(region).getByRole("searchbox", { name: "Search this checklist" })).toBeTruthy();
    expect(within(region).getAllByRole("button", { name: /^Have #/ }).length).toBeGreaterThan(3);
    // Never named like the set's own checklist on the Checklists tab.
    expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
  });

  it("is the inventory's quantity checklist on the inventory side", () => {
    renderChecklist("inventory", actionsStub());
    const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
    expect(within(region).getByRole("list", { name: "Quantities in Unsorted" })).toBeTruthy();
    expect(within(region).queryByRole("button", { name: /^Have #/ })).toBeNull();
  });

  it("a Details press opens the card through the page's own actions", () => {
    const actions = actionsStub();
    renderChecklist("collection", actions);
    const details = screen.getAllByRole("button", { name: /^Details for #/ })[0];
    fireEvent.click(details);
    expect(actions.open).toHaveBeenCalledTimes(1);
  });

  it("keeps a long set inside its own scroll box", () => {
    renderChecklist("collection", actionsStub());
    const region = screen.getByRole("region", { name: `Checklist, ${TITLE}` });
    expect(region.parentElement?.className).toMatch(/overflow-y-auto/);
  });
});
