import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import SalesSeen, { EbaySoldLink, salesSeenLine, useSalesSeen } from "./SalesSeen";
import { cardPricesKey, CollectionStoreContext, type CardPricesAsk, type CollectionStoreValue } from "../data/store";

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

  it("keeps each value whole, breaking only after the dot, and reads as one line", () => {
    const { container } = render(<SalesSeen prices={{ lastSoldCents: 46, lowestListedCents: 25 }} />);
    const [first, second] = [
      screen.getByText("Last sold we've seen $0.46"),
      screen.getByText("Lowest listed we've seen $0.25"),
    ];
    for (const value of [first, second]) expect(value.classList.contains("whitespace-nowrap")).toBe(true);
    expect(first.parentElement).toBe(second.parentElement);
    expect(first.parentElement!.textContent).toBe(salesSeenLine({ lastSoldCents: 46, lowestListedCents: 25 }));
    expect(container.querySelectorAll("span")).toHaveLength(2);
  });
});

describe("useSalesSeen", () => {
  function setup(cardId: string | undefined, graded: boolean, known = true) {
    // As the server does: a graded ask gets no value.
    const useCardPrices = vi.fn(
      (asks: readonly CardPricesAsk[]) =>
        new Map(
          (known ? asks.filter((a) => !a.graded) : []).map((a) => [
            cardPricesKey(a.cardId, a.condition),
            { lastSoldCents: 46 },
          ]),
        ),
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
    expect(asked).toHaveBeenLastCalledWith([{ cardId: "c1", condition: "Good", graded: false }]);
    expect(document.getElementById(described()!)!.textContent).toBe("Last sold we've seen $0.46");
    expect(screen.getByText(NOTE).id).toBe("");
  });

  it("names nothing while no value shows", () => {
    setup("c1", false, false);
    expect(described()).toBeNull();
  });

  it("asks for a graded card as graded, and nothing for no card", () => {
    expect(setup("c1", true)).toHaveBeenLastCalledWith([{ cardId: "c1", condition: "Good", graded: true }]);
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
