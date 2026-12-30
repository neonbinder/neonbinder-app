import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { ReactNode } from "react";
import CommonPrice, { CommonPriceChoices, parsePrice } from "./CommonPrice";
import { ListingGateNote } from "./listing/ListingGate";
import { PageApiContext, type PageApi } from "../pageApi";
import { CollectionStoreContext, type CollectionActions, type CollectionData, type CollectionStoreValue } from "../data/store";
import { REAL_CAPABILITIES } from "../data/types";
import { suggestedPriceOffer } from "@/convex/lib/priceGuide";

/**
 * NEO-378 — a checklist's common price on the inventory side. The store is a
 * stub (one price, a spy for `setCommonPrice`); `messages` is what the status
 * line was told, through `startWrite`'s plain `notify` fallback.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

function setup(
  prices: Record<string, number> | undefined,
  write?: () => Promise<{ undo: () => Promise<void> }>,
  wrap?: (price: ReactNode) => ReactNode,
  suggestedCents?: number,
) {
  const undo = vi.fn(async () => {});
  const setCommonPrice = vi.fn(write ?? (async () => ({ undo })));
  const messages: string[] = [];
  const pageApi: PageApi = {
    openCard: vi.fn(),
    goToChecklists: vi.fn(),
    openSuggestion: vi.fn(),
    // The line's words: what a write says when it lands (`startWrite` falls back to `notify`).
    notify: vi.fn((message: string) => void messages.push(message)),
    inform: vi.fn(),
    undoLast: vi.fn(),
    run: vi.fn() as unknown as PageApi["run"],
  };
  const data = { useCommonPrices: () => prices } as unknown as CollectionData;
  const value = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    data,
    actions: { setCommonPrice } as unknown as CollectionActions,
    ...(suggestedCents !== undefined
      ? {
          priceGuide: {
            useCardPrices: () => new Map(),
            // As `priceGuide.forChecklists` answers: the offer is against the saved price.
            useSuggestedPrices: () => {
              const saved = prices?.base1;
              const offer = suggestedPriceOffer(suggestedCents, saved === undefined ? null : Math.round(saved * 100));
              return new Map([["base1", { suggestedCents, offer }]]);
            },
          },
        }
      : {}),
  } as CollectionStoreValue;
  render(
    <Theme>
      <CollectionStoreContext.Provider value={value}>
        <PageApiContext.Provider value={pageApi}>
          {wrap ? wrap(<CommonPrice variantId="base1" title="Base" />) : <CommonPrice variantId="base1" title="Base" />}
        </PageApiContext.Provider>
      </CollectionStoreContext.Provider>
    </Theme>,
  );
  return { setCommonPrice, messages, pageApi };
}

const flush = () => act(async () => {});
const pick = (cents: string) => screen.getByRole("button", { name: `Set the common price for Base to ${cents}` });

afterEach(cleanup);

describe("parsePrice", () => {
  it("reads dollars to the cent, blank as clear, and refuses the rest", () => {
    expect(parsePrice("0.25")).toBe(0.25);
    expect(parsePrice("$1.5")).toBe(1.5);
    expect(parsePrice(".18")).toBe(0.18);
    expect(parsePrice("3")).toBe(3);
    expect(parsePrice("  ")).toBeNull();
    expect(parsePrice("-1")).toBe("invalid");
    expect(parsePrice("0.255")).toBe("invalid");
    expect(parsePrice("abc")).toBe("invalid");
  });
});

describe("the common price line", () => {
  it("says when there is none yet, and sets one with Enter", async () => {
    const { setCommonPrice, messages } = setup({});
    expect(screen.getByText("No common price yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Other common price for Base" }));
    const field = screen.getByRole("textbox", { name: "Common price" });
    fireEvent.change(field, { target: { value: "0.25" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await flush();
    expect(setCommonPrice).toHaveBeenCalledWith("base1", 0.25);
    expect(messages).toEqual(["Common price for Base is $0.25"]);
    expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Other common price for Base" }));
  });

  it("keeps the three quick prices and Other together on one row, so a phone never wraps Other alone (NEO-844)", () => {
    setup({});
    const row = screen.getByRole("button", { name: "Other common price for Base" }).parentElement!;
    expect(within(row).getAllByRole("button")).toHaveLength(4);
    expect(within(row).getByRole("button", { name: "Set the common price for Base to 18¢" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Set the common price for Base to 25¢" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Set the common price for Base to 99¢" })).toBeTruthy();
    // Below sm the row takes a line of its own under "No common price yet".
    expect(row.className).toContain("max-sm:basis-full");
    expect(row.contains(screen.getByText("No common price yet"))).toBe(false);
  });

  it("inside a yellow note it is only the choices: the note's sentence says there is none (NEO-844)", () => {
    setup({}, undefined, (price) => (
      <ListingGateNote id="note" line="Price tag first! Base has no common price yet.">
        {price}
      </ListingGateNote>
    ));
    expect(screen.queryByText("No common price yet")).toBeNull();
    const note = screen.getByText("Price tag first! Base has no common price yet.").closest("p")!;
    // The sentence has the full width; the choices sit on a row of their own beneath it.
    const choices = screen.getByRole("group", { name: "Quick common prices for Base" });
    expect(note.parentElement!.contains(choices)).toBe(true);
    expect(note.contains(choices)).toBe(false);
    expect(choices.closest("div.flex-wrap")).not.toBe(note.parentElement);
    expect(screen.getByRole("button", { name: "Other common price for Base" }).textContent).toBe("Other");
    expect(within(choices).getAllByRole("button").map((b) => b.textContent)).toEqual(["18¢", "25¢", "99¢"]);
  });

  it("shows the price, and a blank field clears it", async () => {
    const { setCommonPrice, messages } = setup({ base1: 0.18 });
    expect(screen.getByText("$0.18")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    const field = screen.getByRole("textbox", { name: "Common price" }) as HTMLInputElement;
    expect(field.value).toBe("0.18");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save price" }));
    await flush();
    expect(setCommonPrice).toHaveBeenCalledWith("base1", null);
    expect(messages).toEqual(["Cleared the common price for Base"]);
  });

  it("shows no 'Blank clears it' promise: the screen cannot know that clearing is possible (NEO-844)", () => {
    setup({ base1: 0.18 });
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    expect(screen.queryByText(/Blank clears it/)).toBeNull();
    expect(screen.getByText(/sell at this\./)).toBeTruthy();
  });

  it("a clear the server refuses (cards still in a box) is said under the field, keeps focus and the price, and never reaches the status line (NEO-844)", async () => {
    const message = "Cards from this checklist are still in your boxes, so it needs a price. Change it instead.";
    const refusal = Object.assign(new Error("[Request ID: x] Server Error"), {
      data: { code: "COMMON_PRICE_IN_USE", message },
    });
    const { setCommonPrice, messages } = setup({ base1: 0.18 }, async () => {
      throw refusal;
    });
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    const field = screen.getByRole("textbox", { name: "Common price" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save price" }));
    await flush();
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(setCommonPrice).toHaveBeenCalledWith("base1", null);
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(document.activeElement).toBe(field);
    // Still editing, the line unchanged, nothing on the status line.
    expect(screen.getByRole("textbox", { name: "Common price" })).toBeTruthy();
    expect(messages).toEqual([]);
    // Typing again takes the note down; a price is then saved as before.
    fireEvent.change(field, { target: { value: "0.20" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("any other refusal still goes to the status line, with the field left open", async () => {
    const { messages } = setup({ base1: 0.18 }, async () => {
      throw Object.assign(new Error("boom"), { data: { code: "COLLECTION_INVALID", message: "Nope." } });
    });
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Common price" }), { target: { value: "0.30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save price" }));
    await flush();
    expect(messages).toEqual(["Nope."]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Common price" })).toBeTruthy();
  });

  it("refuses what is not a price without writing, and Escape cancels", async () => {
    const { setCommonPrice } = setup({});
    fireEvent.click(screen.getByRole("button", { name: "Other common price for Base" }));
    const field = screen.getByRole("textbox", { name: "Common price" });
    fireEvent.change(field, { target: { value: "cheap" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/isn't a price/);
    expect(setCommonPrice).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
  });

  it("saves nothing when the price did not change", async () => {
    const { setCommonPrice } = setup({ base1: 0.25 });
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Common price" }), { key: "Enter" });
    await flush();
    expect(setCommonPrice).not.toHaveBeenCalled();
  });
});

describe("the quick price choices on the line (NEO-844)", () => {
  it("with no price, offers 18¢, 25¢ and 99¢ beside Other, and one click sets it with the usual status line", async () => {
    const { setCommonPrice, messages } = setup({});
    const group = screen.getByRole("group", { name: "Quick common prices for Base" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["18¢", "25¢", "99¢"]);
    expect(screen.getByRole("button", { name: "Other common price for Base" }).textContent).toBe("Other");
    fireEvent.click(pick("18¢"));
    await flush();
    expect(setCommonPrice).toHaveBeenCalledTimes(1);
    expect(setCommonPrice).toHaveBeenCalledWith("base1", 0.18);
    expect(messages).toEqual(["Common price for Base is $0.18"]);
    // Focus returns to the line's one button once the choices are done.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Other common price for Base" }));
  });

  it("99¢ writes 0.99", async () => {
    const { setCommonPrice } = setup({});
    fireEvent.click(pick("99¢"));
    await flush();
    expect(setCommonPrice).toHaveBeenCalledWith("base1", 0.99);
  });

  it("a second click while the pick is saving sends no second write, and every choice reads held", async () => {
    let finish: (v: { undo: () => Promise<void> }) => void = () => {};
    const { setCommonPrice } = setup({}, () => new Promise((resolve) => (finish = resolve)));
    fireEvent.click(pick("25¢"));
    fireEvent.click(pick("25¢"));
    fireEvent.click(pick("99¢"));
    await flush();
    expect(setCommonPrice).toHaveBeenCalledTimes(1);
    for (const cents of ["18¢", "25¢", "99¢"]) expect(pick(cents).getAttribute("aria-disabled")).toBe("true");
    await act(async () => finish({ undo: async () => {} }));
    expect(pick("18¢").getAttribute("aria-disabled")).toBeNull();
  });

  it("with a price set the line shows no choices; Change opens the field with the three beside it", async () => {
    const { setCommonPrice, messages } = setup({ base1: 0.25 });
    expect(screen.queryByRole("group", { name: "Quick common prices for Base" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    expect(screen.getByRole("textbox", { name: "Common price" })).toBeTruthy();
    expect(pick("25¢").getAttribute("aria-pressed")).toBe("true");
    expect(pick("18¢").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pick("99¢"));
    await flush();
    expect(setCommonPrice).toHaveBeenCalledWith("base1", 0.99);
    expect(messages).toEqual(["Common price for Base is $0.99"]);
    expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change the common price for Base" }));
  });

  it("picking the price already set writes nothing and closes the field", async () => {
    const { setCommonPrice } = setup({ base1: 0.25 });
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    fireEvent.click(pick("25¢"));
    await flush();
    expect(setCommonPrice).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
  });

  it("Other still opens the typed field, which saves with Enter and cancels with Escape", async () => {
    const { setCommonPrice } = setup({});
    fireEvent.click(screen.getByRole("button", { name: "Other common price for Base" }));
    const field = screen.getByRole("textbox", { name: "Common price" });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
    expect(setCommonPrice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Other common price for Base" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Common price" }), { target: { value: "0.40" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Common price" }), { key: "Enter" });
    await flush();
    expect(setCommonPrice).toHaveBeenCalledWith("base1", 0.4);
  });
});

describe("keeping the keyboard (NEO-844)", () => {
  it("Other names itself by its visible word: Other common price for <title>", () => {
    setup({});
    const other = screen.getByRole("button", { name: "Other common price for Base" });
    expect(other.textContent).toBe("Other");
    expect(screen.queryByRole("button", { name: "Set a common price for Base" })).toBeNull();
  });

  it("a pick that fails leaves the keyboard on the pressed choice, held while it saved and free after", async () => {
    let fail: (e: Error) => void = () => {};
    const { messages } = setup({}, () => new Promise((_, reject) => (fail = reject)));
    const choice = pick("25¢");
    act(() => choice.focus());
    fireEvent.click(choice);
    await flush();
    // Held by aria-disabled: still a button the keyboard is on, never a disabled one that drops focus.
    expect(choice.getAttribute("aria-disabled")).toBe("true");
    expect((choice as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(choice);
    await act(async () => fail(new Error("offline")));
    expect(messages.length).toBe(1);
    expect(choice.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(choice);
  });

  it("Save price that fails keeps the keyboard on Save price", async () => {
    let fail: (e: Error) => void = () => {};
    setup({ base1: 0.25 }, () => new Promise((_, reject) => (fail = reject)));
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Common price" }), { target: { value: "0.40" } });
    const save = screen.getByRole("button", { name: "Save price" });
    act(() => save.focus());
    fireEvent.click(save);
    fireEvent.click(save);
    await flush();
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(save);
    await act(async () => fail(new Error("offline")));
    expect(save.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(save);
    expect(screen.getByRole("textbox", { name: "Common price" })).toBeTruthy();
  });

  it("Escape cancels the edit from a quick price, Save price and Cancel, and goes no further", () => {
    const outer = vi.fn();
    setup({ base1: 0.25 }, undefined, (price) => <div onKeyDown={outer}>{price}</div>);
    for (const target of [() => pick("99¢"), () => screen.getByRole("button", { name: "Save price" }), () => screen.getByRole("button", { name: "Cancel" })]) {
      fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
      expect(screen.getByRole("textbox", { name: "Common price" })).toBeTruthy();
      fireEvent.keyDown(target(), { key: "Escape" });
      expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
    }
    // From the field too, as before.
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Common price" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });

  it("an Escape with the line closed is nobody's to take", () => {
    const outer = vi.fn();
    setup({ base1: 0.25 }, undefined, (price) => <div onKeyDown={outer}>{price}</div>);
    fireEvent.keyDown(screen.getByRole("button", { name: "Change the common price for Base" }), { key: "Escape" });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("the choices are read with the words that ask for them: the note's, or the id a caller names", () => {
    setup({}, undefined, (price) => (
      <ListingGateNote id="why" line="Price tag first! Base has no common price yet.">
        {price}
      </ListingGateNote>
    ));
    expect(screen.getByRole("group", { name: "Quick common prices for Base" }).getAttribute("aria-describedby")).toBe("why");
    cleanup();
    setup({}, undefined, (price) => <div>{price}</div>);
    expect(screen.getByRole("group", { name: "Quick common prices for Base" }).hasAttribute("aria-describedby")).toBe(false);
    cleanup();
    render(
      <Theme>
        <CommonPriceChoices
          title="Base"
          price={null}
          onPick={() => {}}
          describedBy="sentence"
          suggestedCents={undefined}
          offer={undefined}
        />
      </Theme>,
    );
    expect(screen.getByRole("group", { name: "Quick common prices for Base" }).getAttribute("aria-describedby")).toBe("sentence");
  });
});

describe("a held note is a named group", () => {
  it("is Price tag first by default, and a caller's own name when it asks for another", () => {
    render(
      <Theme>
        <ListingGateNote id="a" line="Price tag first! Base has no common price yet." />
        <ListingGateNote id="b" line="Condition first! Pick one." label="Condition first" />
      </Theme>,
    );
    expect(screen.getByRole("group", { name: "Price tag first" }).textContent).toContain("Base has no common price yet");
    expect(screen.getByRole("group", { name: "Condition first" })).toBeTruthy();
  });
});

describe("CommonPriceChoices", () => {
  it("hands the dollars to onPick, names each choice for its subject, and goes quiet when disabled", () => {
    const onPick = vi.fn();
    const { rerender } = render(
      <Theme>
        <CommonPriceChoices title="Gold Refractor" price={0.18} onPick={onPick} suggestedCents={undefined} offer={undefined} />
      </Theme>,
    );
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual([
      "Set the common price for Gold Refractor to 18¢",
      "Set the common price for Gold Refractor to 25¢",
      "Set the common price for Gold Refractor to 99¢",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /to 99¢$/ }));
    expect(onPick).toHaveBeenCalledWith(0.99);
    expect(screen.getByRole("button", { name: /to 18¢$/ }).getAttribute("aria-pressed")).toBe("true");
    rerender(
      <Theme>
        <CommonPriceChoices
          title="Gold Refractor"
          price={null}
          onPick={onPick}
          disabled
          suggestedCents={undefined}
          offer={undefined}
        />
      </Theme>,
    );
    fireEvent.click(screen.getByRole("button", { name: /to 25¢$/ }));
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});

describe("the suggested common price (NEO-1098)", () => {
  const line = (amount: string) => `Suggested common price: ${amount}, from the sales we've seen for this checklist`;
  const use = (amount: string) => screen.queryByRole("button", { name: `Use ${amount} as the common price for Base` });
  const NOTE = "Doesn't cover every marketplace.";

  it("says the caveat once, with the suggestion and never without one", () => {
    setup({}, undefined, undefined, 35);
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(screen.getByText(NOTE).getAttribute("data-price-caveat")).toBe("suggestion");
    // The button is described by the sentence alone, as before.
    const described = document.getElementById(use("35¢")!.getAttribute("aria-describedby")!)!;
    expect(described.textContent).toBe(line("35¢"));
    cleanup();
    setup({});
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("leaves the caveat to a caller that says it once for a list", () => {
    render(
      <Theme>
        <CommonPriceChoices title="Base" price={null} onPick={() => {}} suggestedCents={35} offer="button" caveat={false} />
      </Theme>,
    );
    expect(screen.getByText(line("35¢"))).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("is offered with where it came from, and sets the price only on a press", async () => {
    const { setCommonPrice, messages } = setup({}, undefined, undefined, 35);
    expect(screen.getByText(line("35¢"))).toBeTruthy();
    const button = use("35¢")!;
    expect(button.textContent).toBe("Use 35¢");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBe(line("35¢"));
    expect(setCommonPrice).not.toHaveBeenCalled();
    fireEvent.click(button);
    await flush();
    expect(setCommonPrice).toHaveBeenCalledExactlyOnceWith("base1", 0.35);
    expect(messages).toEqual(["Common price for Base is $0.35"]);
  });

  it("takes a row of its own, last, outside the quick prices: nothing already there moves for it", () => {
    setup({}, undefined, undefined, 35);
    const group = screen.getByRole("group", { name: "Quick common prices for Base" });
    const button = use("35¢")!;
    const row = button.parentElement!;
    expect(group.contains(button)).toBe(false);
    // The words and the one caveat stack beside the button.
    const words = screen.getByText(line("35¢")).parentElement!;
    expect([...row.children]).toEqual([button, words]);
    expect([...words.children]).toEqual([screen.getByText(line("35¢")), screen.getByText(NOTE)]);
    // After Other, and no part of the row that holds Other with the prices.
    expect(row.previousElementSibling).toBe(group.parentElement);
    expect(row.nextElementSibling).toBeNull();
    expect(group.parentElement!.contains(screen.getByRole("button", { name: "Other common price for Base" }))).toBe(true);
    // Full width, without its long line widening whatever holds it.
    for (const c of ["basis-full", "w-0", "min-w-full"]) expect(row.classList.contains(c)).toBe(true);
  });

  it("comes after Save price, Cancel and the help in the edit, on screen and in the Tab order", () => {
    setup({ base1: 0.18 }, undefined, undefined, 35);
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    const row = use("35¢")!.parentElement!;
    expect(row.nextElementSibling).toBeNull();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["18¢", "25¢", "99¢", "Save price", "Cancel", "Use 35¢"]);
  });

  it("reads a dollar or more in dollars", () => {
    setup({}, undefined, undefined, 125);
    expect(use("$1.25")!.textContent).toBe("Use $1.25");
    expect(screen.getByText(line("$1.25"))).toBeTruthy();
  });

  it("adds no second button for a quick price: the line describes that one", () => {
    setup({}, undefined, undefined, 25);
    expect(screen.getByText(line("25¢"))).toBeTruthy();
    expect(use("25¢")).toBeNull();
    const group = screen.getByRole("group", { name: "Quick common prices for Base" });
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    const quick = pick("25¢");
    expect(document.getElementById(quick.getAttribute("aria-describedby")!)!.textContent).toBe(line("25¢"));
    expect(pick("18¢").hasAttribute("aria-describedby")).toBe(false);
  });

  it.each([18, 25, 99])("adds the line alone for a suggestion of %i¢", (cents) => {
    setup({}, undefined, undefined, cents);
    expect(screen.getByText(line(`${cents}¢`))).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
    expect(pick(`${cents}¢`).getAttribute("aria-describedby")).toBeTruthy();
  });

  it.each([
    ["line", ["18¢", "25¢", "99¢", "Other"]],
    ["none", ["18¢", "25¢", "99¢", "Other"]],
    ["button", ["18¢", "25¢", "99¢", "Other", "Use 35¢"]],
  ] as const)("shows what the server's offer says (%s), whatever the price", (offer, buttons) => {
    render(
      <Theme>
        <CommonPriceChoices title="Base" price={null} onPick={() => {}} suggestedCents={35} offer={offer}>
          <button type="button">Other</button>
        </CommonPriceChoices>
      </Theme>,
    );
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(buttons);
    expect(screen.queryByText(line("35¢")) !== null).toBe(offer !== "none");
  });

  it("shows nothing, closed, beside a different price already set", () => {
    setup({ base1: 0.18 }, undefined, undefined, 35);
    expect(screen.getByRole("button", { name: "Change the common price for Base" })).toBeTruthy();
    expect(use("35¢")).toBeNull();
    expect(screen.queryByText(/Suggested common price/)).toBeNull();
  });

  it("shows neither when it is the price already set", () => {
    setup({ base1: 0.35 }, undefined, undefined, 35);
    expect(use("35¢")).toBeNull();
    expect(screen.queryByText(/Suggested common price/)).toBeNull();
  });

  it("is offered beside a different price already set, and never typed into the field", () => {
    setup({ base1: 0.18 }, undefined, undefined, 35);
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    expect((screen.getByRole("textbox", { name: "Common price" }) as HTMLInputElement).value).toBe("0.18");
    expect(use("35¢")).toBeTruthy();
  });

  it("shows nothing while the price loads, or with no suggestion", () => {
    setup(undefined, undefined, undefined, 35);
    expect(screen.queryByText(/Suggested common price/)).toBeNull();
    cleanup();
    setup({});
    expect(screen.queryByText(/Suggested common price/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });
});

describe("in a note (NEO-1098)", () => {
  const noted = (price: ReactNode) => (
    <ListingGateNote id="why" line="Price tag first! Base has no common price yet.">
      {price}
      <button type="button">Pick a condition</button>
    </ListingGateNote>
  );
  /** The component's own row: the parent of its quick prices' row, or of its field. */
  const root = () =>
    screen.getByRole("button", { name: "Pick a condition" }).previousElementSibling as HTMLElement;

  it("takes the whole width with something beside it, so that takes a row of its own", () => {
    setup({}, undefined, noted);
    expect(root().classList.contains("w-full")).toBe(true);
  });

  it("does while the price is being changed too", () => {
    setup({ base1: 0.25 }, undefined, noted);
    fireEvent.click(screen.getByRole("button", { name: "Change the common price for Base" }));
    expect(root().classList.contains("w-full")).toBe(true);
  });

  it("outside a note takes the width only when alone", () => {
    setup({}, undefined, (price) => <div data-testid="row">{price}</div>);
    const own = screen.getByTestId("row").firstElementChild!;
    expect(own.classList.contains("w-full")).toBe(false);
    expect(own.classList.contains("only:w-full")).toBe(true);
  });
});
