import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import SalesSeen, { CardSalesSeen, EbaySoldLink, salesSeenLine } from "./SalesSeen";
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

describe("CardSalesSeen", () => {
  function setup(graded: boolean) {
    const useCardPrices = vi.fn(
      (asks: readonly CardPricesAsk[]) => new Map(asks.map((a) => [`${a.cardId}|${a.condition ?? ""}`, { lastSoldCents: 46 }])),
    );
    const value = {
      priceGuide: { useCardPrices, useSuggestedPrices: () => new Map() },
    } as unknown as CollectionStoreValue;
    render(
      <CollectionStoreContext.Provider value={value}>
        <CardSalesSeen cardId="c1" condition="Good" graded={graded} />
      </CollectionStoreContext.Provider>,
    );
    return useCardPrices;
  }

  it("asks for the card in the condition in hand", () => {
    const asked = setup(false);
    expect(asked).toHaveBeenLastCalledWith([{ cardId: "c1", condition: "Good" }]);
    expect(screen.getByText("Last sold we've seen $0.46")).toBeTruthy();
  });

  it("asks nothing for a graded card", () => {
    const asked = setup(true);
    expect(asked).toHaveBeenLastCalledWith([]);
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
