import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { DemoCollectionProvider } from "./demoStore";
import { cardPricesKey, useCardPrices, useCollectionActions, useSuggestedPrices } from "./store";

/** NEO-1098 — the demo's price guidance answers as `convex/priceGuide` does, on sample values. */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <DemoCollectionProvider storageKey="nb-test-demo-price-guide">{children}</DemoCollectionProvider>
);

describe("the demo's price guidance", () => {
  it("gives a graded ask no value", () => {
    const { result } = renderHook(
      () => useCardPrices([{ cardId: "c1", graded: true }, { cardId: "c2", condition: "Good" }]),
      { wrapper },
    );
    expect([...result.current.keys()]).toEqual([cardPricesKey("c2", "Good")]);
  });

  it("keeps offering the suggestion once it is the demo's common price", async () => {
    const { result } = renderHook(
      () => ({ suggestions: useSuggestedPrices(["v1"]), actions: useCollectionActions() }),
      { wrapper },
    );
    expect(result.current.suggestions.get("v1")).toEqual({ suggestedCents: 35, offer: "button" });
    await act(async () => void (await result.current.actions.setCommonPrice("v1", 0.35)));
    expect(result.current.suggestions.get("v1")).toEqual({ suggestedCents: 35, offer: "button" });
  });
});
