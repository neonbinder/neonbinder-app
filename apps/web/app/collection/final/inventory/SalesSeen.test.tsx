import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import SeenPriceButtons, {
  EbaySoldLink,
  NOT_EVERY_MARKETPLACE,
  PriceCaveat,
  seenPrices,
  useSalesSeen,
  useSelectAfterFill,
} from "./SalesSeen";
import { cardPricesKey, CollectionStoreContext, type CardPrices, type CardPricesAsk, type CollectionStoreValue } from "../data/store";

/** NEO-1098 — the seen prices as captioned quick prices, the one caveat, and the eBay sold link. */
afterEach(cleanup);

const LAST = "$0.46 last sold, fills 0.46, for #1 Gooden";
const LOWEST = "$0.25 lowest listed, fills 0.25, for #1 Gooden";

const buttons = (prices: CardPrices | undefined, onFill = vi.fn()) =>
  render(
    <Theme>
      <SeenPriceButtons prices={prices} card="#1 Gooden" onFill={onFill} />
    </Theme>,
  );

describe("seenPrices", () => {
  it("lists last sold then lowest listed, and nothing for no value", () => {
    expect(seenPrices({ lastSoldCents: 46, lowestListedCents: 25 }).map((p) => [p.caption, p.cents])).toEqual([
      ["Last sold", 46],
      ["Lowest listed", 25],
    ]);
    expect(seenPrices({ lowestListedCents: 5 }).map((p) => p.caption)).toEqual(["Lowest listed"]);
    expect(seenPrices({ lastSoldCents: 0, lowestListedCents: 0 })).toEqual([]);
    expect(seenPrices({})).toEqual([]);
    expect(seenPrices(undefined)).toEqual([]);
  });
});

describe("SeenPriceButtons", () => {
  it("shows each value as a button with its caption under it, the caption hidden from a screen reader", () => {
    buttons({ lastSoldCents: 46, lowestListedCents: 25 });
    for (const [name, amount, caption] of [
      [LAST, "$0.46", "Last sold"],
      [LOWEST, "$0.25", "Lowest listed"],
    ]) {
      const button = screen.getByRole("button", { name });
      expect(button.textContent).toBe(amount);
      expect(button.getAttribute("type")).toBe("button");
      expect(button.nextElementSibling!.textContent).toBe(caption);
      expect(button.nextElementSibling!.getAttribute("aria-hidden")).toBe("true");
    }
    // The two together and nothing else: no sentence, and no caveat on the card.
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByText(NOT_EVERY_MARKETPLACE)).toBeNull();
  });

  it("shows the one value there is, and nothing at all for none", () => {
    buttons({ lastSoldCents: 125 });
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "$1.25 last sold, fills 1.25, for #1 Gooden",
    ]);
    expect(screen.queryByText("Lowest listed")).toBeNull();
    cleanup();
    buttons(undefined);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("hands the exact amount to whoever fills the field", () => {
    const onFill = vi.fn();
    buttons({ lastSoldCents: 46, lowestListedCents: 25 }, onFill);
    fireEvent.click(screen.getByRole("button", { name: LOWEST }));
    expect(onFill.mock.calls).toEqual([[25]]);
  });
});

describe("useSelectAfterFill", () => {
  it("focuses the field and selects its new text, each time", () => {
    function Field() {
      const ref = useRef<HTMLInputElement>(null);
      const filled = useSelectAfterFill(ref);
      const [text, setText] = useState("");
      return (
        <>
          <input ref={ref} aria-label="Price" value={text} onChange={(e) => setText(e.target.value)} />
          <button
            type="button"
            onClick={() => {
              setText("0.46");
              filled();
            }}
          >
            Fill
          </button>
        </>
      );
    }
    render(<Field />);
    const field = screen.getByRole("textbox", { name: "Price" }) as HTMLInputElement;
    expect(document.activeElement).not.toBe(field);
    for (let press = 0; press < 2; press++) {
      screen.getByRole("button", { name: "Fill" }).focus();
      fireEvent.click(screen.getByRole("button", { name: "Fill" }));
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe("0.46");
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4]);
    }
  });
});

describe("PriceCaveat", () => {
  it("says it, marked by where it is, or holds its line with nothing to say", () => {
    const { container, rerender } = render(<PriceCaveat place="footnote" />);
    expect(screen.getByText(NOT_EVERY_MARKETPLACE).getAttribute("data-price-caveat")).toBe("footnote");
    rerender(<PriceCaveat place="footnote" empty />);
    const held = container.querySelector("p")!;
    expect(held.textContent).toBe("");
    expect(held.classList.contains("min-h-4")).toBe(true);
    expect(container.querySelector("[data-price-caveat]")).toBeNull();
  });
});

describe("useSalesSeen", () => {
  function setup(cardId: string | undefined, graded: boolean) {
    // As the server does: a graded ask gets no value.
    const useCardPrices = vi.fn(
      (asks: readonly CardPricesAsk[]) =>
        new Map(asks.filter((a) => !a.graded).map((a) => [cardPricesKey(a.cardId, a.condition), { lastSoldCents: 46 }])),
    );
    const value = {
      priceGuide: { useCardPrices, useSuggestedPrices: () => new Map() },
    } as unknown as CollectionStoreValue;
    function Editor() {
      const prices = useSalesSeen(cardId, "Good", graded);
      return <p>{prices?.lastSoldCents ?? "none"}</p>;
    }
    render(
      <CollectionStoreContext.Provider value={value}>
        <Editor />
      </CollectionStoreContext.Provider>,
    );
    return useCardPrices;
  }

  it("asks for the card in the condition in hand", () => {
    expect(setup("c1", false)).toHaveBeenLastCalledWith([{ cardId: "c1", condition: "Good", graded: false }]);
    expect(screen.getByText("46")).toBeTruthy();
  });

  it("asks for a graded card as graded, and nothing for no card", () => {
    expect(setup("c1", true)).toHaveBeenLastCalledWith([{ cardId: "c1", condition: "Good", graded: true }]);
    expect(screen.getByText("none")).toBeTruthy();
    cleanup();
    expect(setup(undefined, false)).toHaveBeenLastCalledWith([]);
    expect(screen.getByText("none")).toBeTruthy();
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
