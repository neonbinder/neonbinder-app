/**
 * NEO-931 — the Add Cards page's own plumbing around the screen: its heading
 * and title, the side the screen reports reaching the card drawer's providers,
 * and where its links out go. The screen itself is tested beside it
 * (`RealAddCardsTab.test.tsx`).
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSide } from "@/app/collection/final/data/store";
import { useCollectionMode } from "@/app/collection/final/mode";
import { usePageApi } from "@/app/collection/final/pageApi";
import type { Side } from "@/app/collection/final/data/types";
import AddCardsPage from "./page";

vi.mock("@/app/collection/final/data/convexStore", () => ({
  ConvexCollectionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/app/collection/final/data/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/collection/final/data/store")>()),
  useContainers: () => [],
}));
// The row actions the page's host builds read the store; no row is drawn here.
vi.mock("@/app/collection/final/ScopedRows", () => ({
  ScopedRows: ({ children }: { children: (actions: object) => ReactNode }) => <>{children({})}</>,
}));
// The screen: it reports its side, and offers the ways a view inside it leaves the page.
// Its Sync status link is the real one, so where that link lands is the page's own doing.
vi.mock("@/app/collection/final/intake/RealAddCardsTab", async () => {
  const { SyncStatusLink } = await import("@/app/collection/final/inventory/listing/ListingGate");
  return {
    default: function Screen({ anyHome, onSide }: { anyHome?: boolean; onSide?: (side: Side) => void }) {
      const side = useSide();
      const { surface } = useCollectionMode();
      const api = usePageApi();
      return (
        <div data-any-home={String(anyHome)}>
          <output aria-label="Page side">{`${side} ${surface}`}</output>
          <button type="button" onClick={() => onSide?.("inventory")}>
            Pick a box
          </button>
          <button type="button" onClick={() => api.goToChecklists({ setId: "s1" })}>
            To its checklist
          </button>
          <SyncStatusLink />
        </div>
      );
    },
  };
});

const at = { current: "" };
function Where() {
  const { pathname, search } = useLocation();
  useEffect(() => {
    at.current = `${pathname}${search}`;
  }, [pathname, search]);
  return null;
}

const show = () =>
  render(
    <MemoryRouter initialEntries={["/add-cards"]}>
      <AddCardsPage />
      <Where />
    </MemoryRouter>,
  );
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

afterEach(cleanup);

describe("Add Cards page (NEO-931)", () => {
  it("is headed and titled Add Cards, with no sub-tabs, on the any-home screen", () => {
    show();
    expect(screen.getByRole("heading", { level: 1, name: "Add Cards" })).toBeTruthy();
    expect(document.title).toBe("Add Cards");
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.getByRole("status", { name: "Page side" }).closest("[data-any-home]")?.getAttribute("data-any-home")).toBe("true");
  });

  it("follows the side the screen reports, for the views under it", async () => {
    show();
    const side = () => screen.getByRole("status", { name: "Page side" }).textContent;
    expect(side()).toBe("collection collection");
    await press("Pick a box");
    expect(side()).toBe("inventory inventory");
  });

  it("leaves for the Checklists of the side it is on", async () => {
    show();
    await press("To its checklist");
    expect(at.current).toBe("/collection?tab=checklists&set=s1");
    cleanup();
    show();
    await press("Pick a box");
    await press("To its checklist");
    expect(at.current).toBe("/inventory?tab=checklists&set=s1");
  });

  it("sends its Sync status link to Inventory", async () => {
    show();
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "See what's syncing" }));
    });
    expect(at.current).toBe("/inventory?tab=sync");
  });
});
