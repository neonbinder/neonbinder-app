import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import SeenPriceButtons, {
  EbaySoldLink,
  NOT_EVERY_MARKETPLACE,
  PriceCaveat,
  SeenPriceKey,
  seenPrices,
  useSalesSeen,
  useSelectAfterFill,
} from "./SalesSeen";
import { cardPricesKey, CollectionStoreContext, type CardPrices, type CardPricesAsk, type CollectionStoreValue } from "../data/store";

/** NEO-1098 — the seen prices as quick prices, their captions and key, the one caveat, and the eBay sold link. */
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
  it("shows each value as a dashed button with its caption under it, the caption hidden from a screen reader", () => {
    buttons({ lastSoldCents: 46, lowestListedCents: 25 });
    for (const [name, amount, caption, hue] of [
      [LAST, "$0.46", "Last sold", "purple"],
      [LOWEST, "$0.25", "Lowest listed", "yellow"],
    ]) {
      const button = screen.getByRole("button", { name });
      expect(button.textContent).toBe(amount);
      // NEO-1098: last sold purple, lowest listed yellow, both outlined and dashed.
      expect(button.getAttribute("style")).toContain(`--nb-ink: var(--neon-${hue}-text)`);
      expect(button.className).toContain("neon-button-dashed");
      expect(button.getAttribute("style")).toContain("--nb-fill: transparent");
      expect(button.getAttribute("type")).toBe("button");
      expect(button.nextElementSibling!.textContent).toBe(caption);
      expect(button.nextElementSibling!.getAttribute("aria-hidden")).toBe("true");
    }
    // The two together and nothing else: no sentence, and no caveat on the card.
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByText(NOT_EVERY_MARKETPLACE)).toBeNull();
  });

  it("says which in a tooltip that leaves the name alone and is not read out with it", () => {
    buttons({ lastSoldCents: 46, lowestListedCents: 25 });
    for (const [name, caption] of [
      [LAST, "Last sold"],
      [LOWEST, "Lowest listed"],
    ]) {
      const button = screen.getByRole("button", { name });
      // Not on the button, where it would become its description.
      expect(button.getAttribute("title")).toBeNull();
      expect(button.getAttribute("aria-describedby")).toBeNull();
      const tooltip = within(button).getByTitle(caption);
      expect(tooltip.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("with `captions` off, is the two buttons and no words, last sold still first", () => {
    render(
      <Theme>
        <SeenPriceButtons prices={{ lowestListedCents: 25, lastSoldCents: 46 }} card="#1 Gooden" captions={false} onFill={vi.fn()} />
      </Theme>,
    );
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([LAST, LOWEST]);
    expect(screen.queryByText("Last sold")).toBeNull();
    expect(screen.queryByText("Lowest listed")).toBeNull();
    expect(screen.getByTitle("Last sold")).toBeTruthy();
  });

  const bare = (prices: CardPrices | undefined) =>
    render(
      <Theme>
        <SeenPriceButtons prices={prices} card="#1 Gooden" captions={false} onFill={vi.fn()} />
      </Theme>,
    );
  /** What the pair holds, left to right: a button's amount, or the empty slot. */
  const slots = (container: HTMLElement) =>
    Array.from(container.querySelector("[data-seen-price-slot]")?.parentElement?.children ?? [], (el) =>
      el.tagName === "BUTTON" ? el.textContent : "slot",
    );

  it.each([
    ["only a last sold price leaves the right slot empty", { lastSoldCents: 46 }, ["$0.46", "slot"]],
    ["only a lowest listed price leaves the left slot empty", { lowestListedCents: 25 }, ["slot", "$0.25"]],
  ])("with `captions` off, %s", (_case, prices, expected) => {
    const { container } = bare(prices);
    expect(slots(container)).toEqual(expected);
    const slot = container.querySelector("[data-seen-price-slot]")!;
    expect(slot.getAttribute("aria-hidden")).toBe("true");
    expect(slot.className.split(" ")).toContain("invisible");
    expect(slot.textContent).toBe("");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("with `captions` off, holds no slot with both values, and renders nothing with none", () => {
    expect(bare({ lastSoldCents: 46, lowestListedCents: 25 }).container.querySelector("[data-seen-price-slot]")).toBeNull();
    cleanup();
    for (const none of [undefined, {}, { lastSoldCents: 0 }]) {
      const { container } = bare(none);
      expect(container.querySelector("[data-seen-price-slot]")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
      cleanup();
    }
  });

  it("with captions, holds no slot for the missing value", () => {
    const { container } = buttons({ lowestListedCents: 25 });
    expect(container.querySelector("[data-seen-price-slot]")).toBeNull();
  });

  it("marks lowest listed, and not last sold, to be dotted in forced colours", () => {
    buttons({ lastSoldCents: 46, lowestListedCents: 25 });
    expect(screen.getByRole("button", { name: LOWEST }).className).toContain("neon-button-forced-dotted");
    expect(screen.getByRole("button", { name: LAST }).className).not.toContain("neon-button-forced-dotted");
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

describe("SeenPriceKey", () => {
  const key = (cards: (CardPrices | undefined)[]) => {
    const { container } = render(<SeenPriceKey cards={cards} />);
    const root = container.querySelector("[data-seen-price-key]")!;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    const entry = (words: string) => within(root as HTMLElement).getByText(words);
    return { last: entry("Last sold"), lowest: entry("Lowest listed") };
  };
  const unseen = (el: HTMLElement) => el.className.split(" ").includes("invisible");

  it("shows a dashed swatch in each button's colour, last sold first", () => {
    const { last, lowest } = key([{ lastSoldCents: 46 }, { lowestListedCents: 25 }]);
    expect([unseen(last), unseen(lowest)]).toEqual([false, false]);
    expect(last.nextElementSibling).toBe(lowest);
    expect(last.firstElementChild!.className).toContain("border-dashed border-neon-purple-text");
    expect(lowest.firstElementChild!.className).toContain("border-dashed border-neon-yellow-text");
  });

  it("marks the lowest listed swatch, as its button, to be dotted in forced colours", () => {
    const { last, lowest } = key([{ lastSoldCents: 46, lowestListedCents: 25 }]);
    expect(lowest.firstElementChild!.className).toContain("forced-colors-dotted");
    expect(last.firstElementChild!.className).not.toContain("forced-colors-dotted");
  });

  it("shows only the entries a card uses, the other keeping its room", () => {
    let entries = key([{ lowestListedCents: 25 }, undefined]);
    expect([unseen(entries.last), unseen(entries.lowest)]).toEqual([true, false]);
    // Out of the way of the seen one, which stays at the right edge.
    expect(entries.last.className).toContain("-order-1");
    cleanup();
    entries = key([{ lastSoldCents: 46 }]);
    expect([unseen(entries.last), unseen(entries.lowest)]).toEqual([false, true]);
  });

  it("shows neither while nothing is seen, and still holds its room", () => {
    const { last, lowest } = key([undefined, {}, { lastSoldCents: 0 }]);
    expect([unseen(last), unseen(lowest)]).toEqual([true, true]);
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
  it("says it, marked by where it is", () => {
    render(<PriceCaveat place="footnote" />);
    expect(screen.getByText(NOT_EVERY_MARKETPLACE).getAttribute("data-price-caveat")).toBe("footnote");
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
