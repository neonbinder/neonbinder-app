import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import SalesSeen, { EbaySoldLink, salesSeenLine, useSalesSeen } from "./SalesSeen";
import { CollectionStoreContext, type CardPricesAsk, type CollectionStoreValue } from "../data/store";

/** NEO-1098 — the read-only recent-sales lines and the eBay sold link. */
afterEach(cleanup);

const NOTE = "Doesn't cover every marketplace.";

describe("salesSeenLine", () => {
  it("says both values, or the one there is, and nothing for none", () => {
    expect(salesSeenLine({ lastSoldCents: 46, lowestListedCents: 25 })).toBe(
      "Last sold we've seen $0.46\u00a0· Lowest listed we've seen $0.25",
    );
    expect(salesSeenLine({ lastSoldCents: 125 })).toBe("Last sold we've seen $1.25");
    expect(salesSeenLine({ lowestListedCents: 5 })).toBe("Lowest listed we've seen $0.05");
    expect(salesSeenLine({ lastSoldCents: 0, lowestListedCents: 0 })).toBeNull();
    expect(salesSeenLine({})).toBeNull();
    expect(salesSeenLine(undefined)).toBeNull();
  });
});

describe("SalesSeen", () => {
  it("puts the note under the values, and only with them", () => {
    const { container, rerender } = render(<SalesSeen prices={{ lastSoldCents: 46 }} />);
    expect(screen.getByText("Last sold we've seen $0.46")).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();
    rerender(<SalesSeen prices={undefined} />);
    expect(container.childNodes).toHaveLength(0);
  });
});

describe("useSalesSeen", () => {
  function setup(cardId: string | undefined, graded: boolean, known = true) {
    const useCardPrices = vi.fn(
      (asks: readonly CardPricesAsk[]) =>
        new Map(known ? asks.map((a) => [`${a.cardId}|${a.condition ?? ""}`, { lastSoldCents: 46 }]) : []),
    );
    const value = {
      priceGuide: { useCardPrices, useSuggestedPrices: () => new Map() },
    } as unknown as CollectionStoreValue;
    function Editor() {
      const sales = useSalesSeen(cardId, "Good", graded);
      return (
        <>
          <input aria-label="Price" aria-describedby={sales.valuesId} />
          <SalesSeen prices={sales.prices} valuesId={sales.valuesId} />
        </>
      );
    }
    render(
      <CollectionStoreContext.Provider value={value}>
        <Editor />
      </CollectionStoreContext.Provider>,
    );
    return useCardPrices;
  }
  const described = () => screen.getByRole("textbox", { name: "Price" }).getAttribute("aria-describedby");

  it("asks for the card in the condition in hand, and names the values for the field, not the note", () => {
    const asked = setup("c1", false);
    expect(asked).toHaveBeenLastCalledWith([{ cardId: "c1", condition: "Good" }]);
    expect(document.getElementById(described()!)!.textContent).toBe("Last sold we've seen $0.46");
    expect(screen.getByText(NOTE).id).toBe("");
  });

  it("names nothing while no value shows", () => {
    setup("c1", false, false);
    expect(described()).toBeNull();
  });

  it("asks nothing for a graded card, or for no card", () => {
    expect(setup("c1", true)).toHaveBeenLastCalledWith([]);
    expect(described()).toBeNull();
    cleanup();
    expect(setup(undefined, false)).toHaveBeenLastCalledWith([]);
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe("EbaySoldLink", () => {
  it("opens the search in a new tab and names the card", () => {
    render(<EbaySoldLink href="https://www.ebay.com/sch/i.html?_nkw=x" card="#1 Gooden" />);
    const link = screen.getByRole("link", { name: "eBay sold listings for #1 Gooden, opens in a new tab" });
    expect(link.textContent).toBe("eBay sold");
    expect(link.getAttribute("href")).toBe("https://www.ebay.com/sch/i.html?_nkw=x");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
