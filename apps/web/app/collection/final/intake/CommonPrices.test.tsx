import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PageApiContext, type PageApi } from "../pageApi";
import CommonPrices from "./CommonPrices";
import { goToCommonPrices } from "./goToCommonPrices";
import { CollectionStoreContext, type CollectionStoreValue } from "../data/store";

/**
 * NEO-939, NEO-1098 — "Common Prices": one line per checklist the run puts
 * cards from. The reads and the write are stood in for; a write changes the
 * price the read answers, as the server's does.
 */
const feed = vi.hoisted(() => ({
  results: [] as unknown[],
  one: undefined as unknown,
  status: "Exhausted" as string,
  loadMore: (() => {}) as (n: number) => void,
  fail: false,
  /** The reads drawing now: a write tells them, as a subscription would. */
  listeners: new Set<() => void>(),
}));
const write = vi.hoisted(() => ({ set: null as unknown as (variantId: string, price: number | null) => Promise<unknown> }));

vi.mock("convex/react", async () => {
  const { useSyncExternalStore } = await import("react");
  const listen = (tell: () => void) => {
    feed.listeners.add(tell);
    return () => void feed.listeners.delete(tell);
  };
  return {
    usePaginatedQuery: () => {
      const results = useSyncExternalStore(listen, () => feed.results);
      if (feed.fail) throw new Error("boom");
      return { results, status: feed.status, loadMore: feed.loadMore };
    },
    useQuery: () => useSyncExternalStore(listen, () => feed.one),
  };
});
vi.mock("../data/store", async (original) => ({
  ...(await original<typeof import("../data/store")>()),
  useCollectionActions: () => ({ setCommonPrice: (v: string, p: number | null) => write.set(v, p) }),
}));

const node = (_id: string, name: string) => ({ _id, name });

const line = (variantId: string, setName: string, priceCents: number | null = null, cards = 1) => ({
  variantId,
  set: {
    _id: `set-${setName}`,
    name: setName,
    season: "2031",
    sport: node("sp", "Baseball"),
    year: node("y", "2031"),
    manufacturer: node("m", "Acme"),
  },
  variant: {
    _id: variantId,
    level: "variantType",
    name: "Base",
    kind: "base",
    variantType: node(variantId, "Base"),
    insert: null,
    parallel: null,
    cardCount: null,
    baseCardCount: null,
  },
  cards,
  priceCents,
});

type Row = ReturnType<typeof line>;
/** What the server's read says after a write: the same rows, this one at its new price. */
const reprice = (variantId: string, price: number | null) => {
  feed.results = (feed.results as Row[]).map((r) =>
    r.variantId === variantId ? { ...r, priceCents: price === null ? null : Math.round(price * 100) } : r,
  );
  for (const tell of feed.listeners) tell();
};

const undo = vi.fn(async () => {});
const set = vi.fn(async (variantId: string, price: number | null) => {
  reprice(variantId, price);
  return { undo };
});
const notify = vi.fn();
const pageApi = { notify, openCard: vi.fn(), inform: vi.fn(), run: vi.fn() } as unknown as PageApi;

type Suggestion = { suggestedCents: number; offer: "quick" | "button" };
const suggestions = new Map<string, Suggestion>();
const asked = vi.fn((ids: readonly string[]) => new Map(ids.flatMap((id) => (suggestions.has(id) ? [[id, suggestions.get(id)!]] : []))));
const store = { priceGuide: { useCardPrices: () => new Map(), useSuggestedPrices: asked } } as unknown as CollectionStoreValue;

const ui = (props: Parameters<typeof CommonPrices>[0] = { runId: "run1" as never }) => (
  <CollectionStoreContext.Provider value={store}>
    <PageApiContext.Provider value={pageApi}>
      <CommonPrices {...props} />
      <button type="button">Elsewhere</button>
    </PageApiContext.Provider>
  </CollectionStoreContext.Provider>
);
const field = (name: string) => screen.getByRole("textbox", { name: `Common price for ${name}` }) as HTMLInputElement;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const quick = (name: string, label: string) => button(`Set the common price for ${name} to ${label}`);
const type = (name: string, text: string) => fireEvent.change(field(name), { target: { value: text } });
const enter = async (name: string) => act(async () => void fireEvent.keyDown(field(name), { key: "Enter" }));
const focus = (el: HTMLElement) => act(() => el.focus());
const leave = () => focus(button("Elsewhere"));
const titles = () => screen.queryAllByRole("heading", { level: 4 }).map((h) => h.textContent!.split(" ")[1]);
const region = () => screen.getByRole("region", { name: "Common Prices" });
const CAVEAT = "Doesn't cover every marketplace.";
const inUse = () =>
  Object.assign(new Error("x"), {
    data: { code: "COMMON_PRICE_IN_USE", message: "Cards of this checklist are still in a box." },
  });
const refusal = (message: string) => Object.assign(new Error("x"), { data: { message } });

beforeEach(() => {
  feed.results = [line("v-b", "Beta", null, 2), line("v-a", "Alpha"), line("v-c", "Cargo", null, 4)];
  feed.one = undefined;
  feed.status = "Exhausted";
  feed.loadMore = vi.fn();
  feed.fail = false;
  set.mockClear();
  undo.mockClear();
  notify.mockClear();
  asked.mockClear();
  suggestions.clear();
  write.set = set;
});
afterEach(cleanup);

describe("Common Prices: the lines", () => {
  it("draws nothing while it reads, or with no checklist", () => {
    feed.status = "LoadingFirstPage";
    feed.results = [];
    const view = render(ui());
    expect(screen.queryByRole("region")).toBeNull();
    feed.status = "Exhausted";
    view.rerender(ui());
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("asks for every page and adds a checklist's cards up across them", () => {
    feed.status = "CanLoadMore";
    const view = render(ui());
    expect(feed.loadMore).toHaveBeenCalledWith(100);
    expect(screen.queryByRole("region")).toBeNull();
    feed.status = "Exhausted";
    feed.results = [line("v-a", "Alpha", null, 1), line("v-a", "Alpha", null, 2)];
    view.rerender(ui());
    expect(screen.getByText("Baseball, Acme · 3 cards in this run")).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  it("is a part of the bar: the box, the six quick prices, and no Save button", () => {
    feed.results = [line("v-a", "Alpha", 25), line("v-b", "Beta")];
    render(ui());
    for (const c of ["w-full", "border-t", "pt-3"]) expect(region().classList.contains(c)).toBe(true);
    for (const c of ["bg-raised", "shadow-offset", "rounded-lg", "p-4"]) expect(region().classList.contains(c)).toBe(false);
    expect(screen.getByRole("heading", { level: 3, name: "Common Prices" })).toBeTruthy();
    const group = screen.getByRole("group", { name: "Quick common prices for 2031 Alpha Base" });
    expect([...group.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["18¢", "25¢", "99¢", "$2", "$5", "$10"]);
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
    // The box carries no visible label: its name is for those who can't see it.
    expect(screen.queryByText("Common price")).toBeNull();
    expect(field("2031 Alpha Base").value).toBe("0.25");
    expect(field("2031 Beta Base").value).toBe("");
    expect(field("2031 Beta Base").getAttribute("placeholder")).toBeNull();
    expect(quick("2031 Alpha Base", "25¢").getAttribute("aria-pressed")).toBe("true");
    expect(quick("2031 Alpha Base", "18¢").getAttribute("aria-pressed")).toBe("false");
  });

  it("$2, $5 and $10 set a penny under each, and say so", async () => {
    feed.results = [line("v-a", "Alpha")];
    render(ui());
    for (const [label, dollars] of [["$2 ($1.99)", 1.99], ["$5 ($4.99)", 4.99], ["$10 ($9.99)", 9.99]] as const) {
      await act(async () => void fireEvent.click(quick("2031 Alpha Base", label)));
      expect(set).toHaveBeenLastCalledWith("v-a", dollars);
    }
    expect(field("2031 Alpha Base").value).toBe("9.99");
    expect(quick("2031 Alpha Base", "$10 ($9.99)").getAttribute("aria-pressed")).toBe("true");
  });

  it("names a checklist by the server's title when it sends one", () => {
    feed.results = [{ ...line("v-a", "Alpha"), title: "2031 Alpha Base Set" }];
    render(ui());
    expect(field("2031 Alpha Base Set")).toBeTruthy();
  });
});

describe("Common Prices: the box", () => {
  it("Enter saves it, once, and it stays listed with its price", async () => {
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "0.3");
    await enter("2031 Alpha Base");
    leave();
    await act(async () => {});
    expect(set.mock.calls).toEqual([["v-a", 0.3]]);
    expect(notify).toHaveBeenCalledExactlyOnceWith("Common price for 2031 Alpha Base is $0.30", expect.any(Function));
    expect(field("2031 Alpha Base").value).toBe("0.30");
  });

  it("leaving the box saves it", async () => {
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "1.5");
    leave();
    await act(async () => {});
    expect(set.mock.calls).toEqual([["v-a", 1.5]]);
  });

  it("Escape puts the saved price back and writes nothing", async () => {
    feed.results = [line("v-a", "Alpha", 25)];
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "3");
    fireEvent.keyDown(field("2031 Alpha Base"), { key: "Escape" });
    expect(field("2031 Alpha Base").value).toBe("0.25");
    leave();
    await act(async () => {});
    expect(set).not.toHaveBeenCalled();
  });

  it("the same price as saved writes nothing", async () => {
    feed.results = [line("v-a", "Alpha", 25), line("v-b", "Beta")];
    render(ui());
    type("2031 Alpha Base", ".25");
    await enter("2031 Alpha Base");
    type("2031 Beta Base", "");
    await enter("2031 Beta Base");
    await act(async () => void fireEvent.click(quick("2031 Alpha Base", "25¢")));
    expect(set).not.toHaveBeenCalled();
    expect(field("2031 Alpha Base").value).toBe("0.25");
  });

  it("says when it isn't a price, and writes nothing", async () => {
    render(ui());
    type("2031 Alpha Base", "a quarter");
    await enter("2031 Alpha Base");
    expect(screen.getByRole("alert").textContent).toBe("That isn't a price. Try 0.25 or 1.50.");
    expect(field("2031 Alpha Base").getAttribute("aria-invalid")).toBe("true");
    expect(field("2031 Alpha Base").getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(set).not.toHaveBeenCalled();
    type("2031 Alpha Base", "0.2");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Enter on a blank clears it", async () => {
    feed.results = [line("v-a", "Alpha", 25)];
    render(ui());
    type("2031 Alpha Base", "");
    await enter("2031 Alpha Base");
    expect(set.mock.calls).toEqual([["v-a", null]]);
    expect(notify).toHaveBeenCalledWith("Cleared the common price for 2031 Alpha Base", expect.any(Function));
    expect(field("2031 Alpha Base").value).toBe("");
  });

  it("the window losing focus saves nothing: the keyboard is still in the box", async () => {
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "1.");
    await act(async () => void fireEvent.blur(field("2031 Alpha Base")));
    expect(set).not.toHaveBeenCalled();
    expect(field("2031 Alpha Base").value).toBe("1.");
    leave();
    await act(async () => {});
    expect(set.mock.calls).toEqual([["v-a", 1]]);
  });

  it.each(["", "  ", "$"])("leaving the box on %j over a saved price puts it back and writes nothing", async (text) => {
    feed.results = [line("v-a", "Alpha", 25), line("v-b", "Beta")];
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", text);
    leave();
    await act(async () => {});
    expect(set).not.toHaveBeenCalled();
    expect(field("2031 Alpha Base").value).toBe("0.25");
    // Not a price "typed", so it isn't offered for the rest.
    expect(screen.queryByRole("button", { name: /for all of these/ })).toBeNull();
  });

  it("leaving a blank box while its price is on the way shows that price, not the old one", async () => {
    write.set = vi.fn(() => new Promise(() => {}));
    feed.results = [line("v-a", "Alpha", 25)];
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "0.5");
    await enter("2031 Alpha Base");
    type("2031 Alpha Base", "");
    leave();
    expect(field("2031 Alpha Base").value).toBe("0.50");
    expect(write.set).toHaveBeenCalledTimes(1);
  });

  it("a row is done saving when the same price is queued twice with another between", async () => {
    const finish: (() => void)[] = [];
    write.set = vi.fn(async (variantId: string, price: number | null) => {
      await new Promise<void>((resolve) => finish.push(resolve));
      reprice(variantId, price);
      return { undo };
    });
    feed.results = [line("v-a", "Alpha")];
    render(ui());
    focus(field("2031 Alpha Base"));
    for (const text of ["0.25", "0.50", "0.25"]) {
      type("2031 Alpha Base", text);
      await enter("2031 Alpha Base");
    }
    for (let n = 0; n < 3; n++) await act(async () => finish[n]());
    expect(vi.mocked(write.set).mock.calls.map(([, p]) => p)).toEqual([0.25, 0.5, 0.25]);
    expect(screen.queryByText(/Saving|Waiting/)).toBeNull();
    expect(field("2031 Alpha Base").value).toBe("0.25");
    expect(quick("2031 Alpha Base", "18¢").getAttribute("aria-disabled")).toBeNull();
  });

  it("Escape while a price is on the way keeps it, putting back only other typing", async () => {
    write.set = vi.fn(() => new Promise(() => {}));
    feed.results = [line("v-a", "Alpha", 25)];
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "0.5");
    await enter("2031 Alpha Base");
    const escape = () => fireEvent.keyDown(field("2031 Alpha Base"), { key: "Escape" });
    // Nothing to put back: the key is left for whatever else wants it.
    expect(escape()).toBe(true);
    expect(field("2031 Alpha Base").value).toBe("0.50");
    type("2031 Alpha Base", "3");
    expect(escape()).toBe(false);
    expect(field("2031 Alpha Base").value).toBe("0.50");
    expect(screen.getByText("Saving…")).toBeTruthy();
  });

  it("a refused clear says why on the line and puts the old price back", async () => {
    feed.results = [line("v-a", "Alpha", 25)];
    write.set = vi.fn(async () => {
      throw inUse();
    });
    render(ui());
    type("2031 Alpha Base", "");
    await enter("2031 Alpha Base");
    expect(screen.getByRole("alert").textContent).toBe("Cards of this checklist are still in a box.");
    expect(field("2031 Alpha Base").value).toBe("0.25");
    // The price back in the box is a good one: the reason is linked, nothing is marked wrong.
    expect(field("2031 Alpha Base").getAttribute("aria-invalid")).toBeNull();
    expect(field("2031 Alpha Base").classList.contains("border-notice-danger-ink")).toBe(false);
    expect(field("2031 Alpha Base").getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(notify).not.toHaveBeenCalled();
  });

  it("any other refusal keeps what was typed, and leaving the box doesn't send it again", async () => {
    write.set = vi.fn(async () => {
      throw refusal("Try again in a minute.");
    });
    feed.results = [line("v-a", "Alpha")];
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "0.25");
    await enter("2031 Alpha Base");
    expect(screen.getByRole("alert").textContent).toBe("Didn't save: Try again in a minute.");
    expect(field("2031 Alpha Base").value).toBe("0.25");
    leave();
    await act(async () => {});
    expect(write.set).toHaveBeenCalledTimes(1);
  });

  /** Each write held until the test settles it. */
  const held = () => {
    const writes: { land: () => void; refuse: (error: Error) => void }[] = [];
    write.set = vi.fn(
      (variantId: string, price: number | null) =>
        new Promise((resolve, reject) =>
          writes.push({
            land: () => {
              reprice(variantId, price);
              resolve({ undo });
            },
            refuse: reject,
          }),
        ),
    );
    return writes;
  };

  it.each([
    ["a price", "0.25", () => refusal("Try again in a minute.")],
    ["a clear", "", inUse],
  ])("%s refused after a newer price was typed: leaving the box saves the newer one", async (_name, first, error) => {
    const writes = held();
    feed.results = [line("v-a", "Alpha", 99)];
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", first);
    await enter("2031 Alpha Base");
    type("2031 Alpha Base", "0.5");
    await act(async () => writes[0].refuse(error()));
    expect(field("2031 Alpha Base").value).toBe("0.5");
    leave();
    await act(async () => {});
    expect(vi.mocked(write.set).mock.calls.at(-1)).toEqual(["v-a", 0.5]);
    expect(write.set).toHaveBeenCalledTimes(2);
  });

  it("a write a newer one has replaced fails without marking its row; the newer one reports", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha"), line("v-b", "Beta")];
    render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "0.25");
    await act(async () => void fireEvent.click(button(/^Use \$0\.25 for all of these/)));
    type("2031 Alpha Base", "0.5");
    await enter("2031 Alpha Base");
    // Alpha's first write fails while Beta's is still on its way.
    await act(async () => writes[0].refuse(refusal("First go failed.")));
    expect(screen.getByText("Waiting to save")).toBeTruthy();
    expect(field("2031 Alpha Base").value).toBe("0.50");
    expect(field("2031 Alpha Base").getAttribute("aria-invalid")).toBeNull();
    await act(async () => writes[1].land());
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => writes[2].refuse(refusal("Second go failed.")));
    expect(screen.getByRole("alert").textContent).toBe("Didn't save: Second go failed.");
    expect(field("2031 Alpha Base").value).toBe("0.50");
  });

  const alpha = () => field("2031 Alpha Base");
  const forAll = () => act(async () => void fireEvent.click(button(/^Use \$0\.25 for all of these/)));

  it("a batch's refused row is left alone when a newer price for it is queued", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha"), line("v-b", "Beta"), line("v-d", "Delta", 99)];
    render(ui());
    focus(alpha());
    type("2031 Alpha Base", "0.25");
    await forAll();
    await act(async () => void fireEvent.click(quick("2031 Delta Base", "18¢")));
    await act(async () => writes[0].refuse(refusal("No go.")));
    type("2031 Alpha Base", "0.5");
    await enter("2031 Alpha Base");
    // The batch ends with Delta's write ahead of Alpha's newer one.
    await act(async () => writes[1].land());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(alpha().getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByText("Waiting to save")).toBeTruthy();
  });

  it("a batch's row sent again isn't counted with the rows that share its reason", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha"), line("v-b", "Beta"), line("v-c", "Cargo")];
    render(ui());
    focus(alpha());
    type("2031 Alpha Base", "0.25");
    await forAll();
    await act(async () => writes[0].refuse(refusal("No go.")));
    type("2031 Alpha Base", "0.5");
    await enter("2031 Alpha Base");
    await act(async () => writes[1].refuse(refusal("No go.")));
    await act(async () => writes[2].land());
    // Beta is the only one still refused for it, so it says so itself.
    expect(screen.getByRole("alert").textContent).toBe("Didn't save: No go.");
    expect(field("2031 Beta Base").getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  });

  it("a batch's refused row typed in before the batch ends isn't marked again", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha"), line("v-b", "Beta")];
    render(ui());
    focus(alpha());
    type("2031 Alpha Base", "0.25");
    await forAll();
    await act(async () => writes[0].refuse(refusal("No go.")));
    type("2031 Alpha Base", "0.5");
    await act(async () => writes[1].land());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(alpha().getAttribute("aria-invalid")).toBeNull();
    expect(alpha().value).toBe("0.5");
  });

  it("a write landing leaves \"That isn't a price\" on a box that still holds the bad text", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha"), line("v-b", "Beta")];
    render(ui());
    await act(async () => void fireEvent.click(quick("2031 Beta Base", "99¢")));
    focus(alpha());
    type("2031 Alpha Base", "0.25");
    await enter("2031 Alpha Base");
    type("2031 Alpha Base", "a quarter");
    await enter("2031 Alpha Base");
    const marked = () => {
      expect(screen.getByRole("alert").textContent).toBe("That isn't a price. Try 0.25 or 1.50.");
      expect(alpha().getAttribute("aria-invalid")).toBe("true");
      expect(alpha().value).toBe("a quarter");
    };
    // Its own write starting, then landing.
    await act(async () => writes[0].land());
    marked();
    await act(async () => writes[1].land());
    marked();
    expect(screen.queryByText(/Saving|Waiting/)).toBeNull();
  });

  it("the price on its way, retyped another way, leaves no draft stuck in the box", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha", 25)];
    render(ui());
    focus(alpha());
    type("2031 Alpha Base", "0.5");
    await enter("2031 Alpha Base");
    type("2031 Alpha Base", ".5");
    await enter("2031 Alpha Base");
    expect(alpha().value).toBe("0.50");
    await act(async () => writes[0].land());
    expect(write.set).toHaveBeenCalledTimes(1);
    // With no draft left, the box follows the saved price again.
    await act(async () => reprice("v-a", 0.75));
    expect(alpha().value).toBe("0.75");
  });

  it("the price on its way, pressed over a bad one, clears the mark on it", async () => {
    held();
    feed.results = [line("v-a", "Alpha")];
    render(ui());
    await act(async () => void fireEvent.click(quick("2031 Alpha Base", "99¢")));
    type("2031 Alpha Base", "abc");
    await enter("2031 Alpha Base");
    await act(async () => void fireEvent.click(quick("2031 Alpha Base", "99¢")));
    expect(alpha().value).toBe("0.99");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(alpha().getAttribute("aria-invalid")).toBeNull();
  });

  it("the saved price put back after a failed write isn't marked wrong; the reason stays", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha", 25)];
    render(ui());
    focus(alpha());
    type("2031 Alpha Base", "0.5");
    await enter("2031 Alpha Base");
    type("2031 Alpha Base", "");
    await act(async () => writes[0].refuse(refusal("Try again in a minute.")));
    leave();
    await act(async () => {});
    expect(alpha().value).toBe("0.25");
    expect(screen.getByRole("alert").textContent).toBe("Didn't save: Try again in a minute.");
    expect(alpha().getAttribute("aria-invalid")).toBeNull();
    expect(alpha().classList.contains("border-notice-danger-ink")).toBe(false);
    expect(alpha().getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(write.set).toHaveBeenCalledTimes(1);
  });

  it("a replaced clear that is refused leaves the newer clear's blank box", async () => {
    const writes = held();
    feed.results = [line("v-a", "Alpha", 25)];
    render(ui());
    focus(field("2031 Alpha Base"));
    for (const text of ["", "0.5", ""]) {
      type("2031 Alpha Base", text);
      await enter("2031 Alpha Base");
    }
    await act(async () => writes[0].refuse(inUse()));
    expect(field("2031 Alpha Base").value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a press while the box has the keyboard doesn't send the box's draft first", () => {
    render(ui());
    // No box focused: the press is left alone.
    expect(fireEvent.mouseDown(quick("2031 Alpha Base", "99¢"))).toBe(true);
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "3");
    expect(fireEvent.mouseDown(quick("2031 Alpha Base", "99¢"))).toBe(false);
    // Another line's button takes the keyboard, and the box saves on the way.
    expect(fireEvent.mouseDown(quick("2031 Beta Base", "99¢"))).toBe(true);
  });

  it("writes one at a time, each line saying where it is, and holds its own buttons meanwhile", async () => {
    const finish: (() => void)[] = [];
    write.set = vi.fn(async (variantId: string, price: number | null) => {
      await new Promise<void>((resolve) => finish.push(resolve));
      reprice(variantId, price);
      return { undo };
    });
    render(ui());
    await act(async () => void fireEvent.click(quick("2031 Alpha Base", "25¢")));
    await act(async () => void fireEvent.click(quick("2031 Beta Base", "99¢")));
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(screen.getByText("Waiting to save")).toBeTruthy();
    expect(write.set).toHaveBeenCalledTimes(1);
    expect(quick("2031 Alpha Base", "18¢").getAttribute("aria-disabled")).toBe("true");
    expect(quick("2031 Cargo Base", "18¢").getAttribute("aria-disabled")).toBeNull();
    await act(async () => finish[0]());
    expect(write.set).toHaveBeenCalledTimes(2);
    await act(async () => finish[1]());
    expect(screen.queryByText(/Saving|Waiting/)).toBeNull();
    expect([field("2031 Alpha Base").value, field("2031 Beta Base").value]).toEqual(["0.25", "0.99"]);
  });
});

describe("Common Prices: \"for all of these\"", () => {
  const all = () => screen.queryByRole("button", { name: /^Use \$.* for all of these, from / });

  it("takes the price last typed to every checklist still without one, hidden ones too", async () => {
    feed.results = ["Alpha", "Beta", "Cargo", "Delta", "Echo"].map((n, i) => line(`v-${i}`, n, i === 1 ? 99 : null));
    render(ui());
    expect(all()).toBeNull();
    type("2031 Alpha Base", "0.25");
    expect(all()!.textContent).toBe("Use $0.25 for all of these");
    type("2031 Cargo Base", "0.5");
    expect(all()!.textContent).toBe("Use $0.50 for all of these");
    expect(all()!.getAttribute("aria-label")).toBe("Use $0.50 for all of these, from 2031 Cargo Base");
    // The box keeps the keyboard, so its price isn't sent alone first.
    expect(fireEvent.mouseDown(all()!)).toBe(false);
    await act(async () => void fireEvent.click(all()!));
    expect(set.mock.calls.map(([v, p]) => [v, p])).toEqual([["v-0", 0.5], ["v-2", 0.5], ["v-3", 0.5], ["v-4", 0.5]]);
    expect(notify).toHaveBeenCalledExactlyOnceWith("Common price is $0.50 on 4 checklists", expect.any(Function));
    expect(all()).toBeNull();
    await act(async () => void (notify.mock.calls[0][1] as () => Promise<void>)());
    expect(undo).toHaveBeenCalledTimes(4);
  });

  it("stays after the typed line is saved, while two still have none", async () => {
    render(ui());
    type("2031 Alpha Base", "0.25");
    await enter("2031 Alpha Base");
    expect(all()!.textContent).toBe("Use $0.25 for all of these");
    await act(async () => void fireEvent.click(quick("2031 Beta Base", "99¢")));
    // Only Cargo has none: nothing to do "for all".
    expect(all()).toBeNull();
  });

  it("isn't offered for a price that was pressed, or a text that isn't one", () => {
    render(ui());
    type("2031 Alpha Base", "lots");
    expect(all()).toBeNull();
    type("2031 Alpha Base", "");
    expect(all()).toBeNull();
  });

  it("keeps the one that failed with its own reason", async () => {
    write.set = vi.fn(async (variantId: string, price: number | null) => {
      if (variantId === "v-b") throw refusal("That variant isn't in the catalog any more.");
      reprice(variantId, price);
      return { undo };
    });
    render(ui());
    type("2031 Alpha Base", "0.25");
    await act(async () => void fireEvent.click(all()!));
    expect(screen.getByRole("alert").textContent).toBe("Didn't save: That variant isn't in the catalog any more.");
    expect(field("2031 Beta Base").value).toBe("0.25");
    expect(notify).toHaveBeenCalledExactlyOnceWith("Common price is $0.25 on 2 checklists. 1 didn't save.", expect.any(Function));
  });

  it("says a reason several share once, counting what still didn't save", async () => {
    write.set = vi.fn(async () => {
      throw refusal("Try again in a minute.");
    });
    render(ui());
    type("2031 Alpha Base", "0.25");
    await act(async () => void fireEvent.click(all()!));
    const alerts = () => screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts()).toEqual(["Didn't save 3 prices: Try again in a minute."]);
    const shared = screen.getByRole("alert").id;
    for (const name of ["2031 Beta Base", "2031 Cargo Base"]) {
      expect(field(name).getAttribute("aria-describedby")).toBe(shared);
    }
    write.set = set;
    await enter("2031 Alpha Base");
    expect(alerts()).toEqual(["Didn't save 2 prices: Try again in a minute."]);
    type("2031 Beta Base", "0.3");
    expect(alerts()).toEqual(["Didn't save 1 price: Try again in a minute."]);
  });
});

describe("Common Prices: what shows, and where", () => {
  const five = () => ["Alpha", "Beta", "Cargo", "Delta", "Echo"].map((name, i) => line(`v-${i}`, name));
  const toggle = () => screen.queryByRole("button", { name: /^Show (\d+ more|fewer)$/ });

  it("collapsed shows three, and Show N more the rest", () => {
    feed.results = five();
    render(ui());
    expect(titles()).toEqual(["Alpha", "Beta", "Cargo"]);
    const more = toggle()!;
    expect(more.textContent).toBe("Show 2 more");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(more.getAttribute("aria-controls")!)!.tagName).toBe("UL");
    fireEvent.click(more);
    expect(titles()).toEqual(["Alpha", "Beta", "Cargo", "Delta", "Echo"]);
    expect(toggle()!.textContent).toBe("Show fewer");
    fireEvent.click(toggle()!);
    expect(titles()).toEqual(["Alpha", "Beta", "Cargo"]);
  });

  it("puts the checklists with no price first, and priced ones fill what's left", () => {
    feed.results = [line("v-0", "Alpha", 25), line("v-1", "Beta", 25), line("v-2", "Cargo"), line("v-3", "Delta", 25)];
    render(ui());
    expect(titles()).toEqual(["Cargo", "Alpha", "Beta"]);
    expect(toggle()!.textContent).toBe("Show 1 more");
  });

  it("lists priced checklists still, every one", () => {
    feed.results = [line("v-0", "Alpha", 25), line("v-1", "Beta", 99)];
    render(ui());
    expect(titles()).toEqual(["Alpha", "Beta"]);
    expect(toggle()).toBeNull();
  });

  it("a line priced here stays listed and the next one takes its place", async () => {
    feed.results = five();
    render(ui());
    await act(async () => void fireEvent.click(quick("2031 Alpha Base", "25¢")));
    expect(titles().sort()).toEqual(["Alpha", "Beta", "Cargo", "Delta"]);
    expect(toggle()!.textContent).toBe("Show 1 more");
  });

  it("holds the lines in place while the keyboard is among them", async () => {
    feed.results = five().slice(1, 4);
    const view = render(ui());
    focus(field("2031 Beta Base"));
    type("2031 Beta Base", "0.25");
    await enter("2031 Beta Base");
    view.rerender(ui());
    // Priced, and still where it was.
    expect(titles()).toEqual(["Beta", "Cargo", "Delta"]);
    // One arriving goes on the end, not above the row in use.
    feed.results = [five()[0], ...(feed.results as Row[])];
    view.rerender(ui());
    expect(titles()).toEqual(["Beta", "Cargo", "Delta", "Alpha"]);
    expect(document.activeElement).toBe(field("2031 Beta Base"));
    leave();
    expect(titles()).toEqual(["Alpha", "Cargo", "Delta", "Beta"]);
  });

  it("holds them while the keyboard moves from the row just priced to the next", async () => {
    feed.results = five().slice(1, 4);
    render(ui());
    focus(field("2031 Beta Base"));
    type("2031 Beta Base", "0.25");
    await enter("2031 Beta Base");
    expect(titles()).toEqual(["Beta", "Cargo", "Delta"]);
    // As a browser does on Tab: focus leaves one row, the screen draws, then it lands on the next.
    await act(async () => void fireEvent.focusOut(field("2031 Beta Base"), { relatedTarget: field("2031 Cargo Base") }));
    expect(titles()).toEqual(["Beta", "Cargo", "Delta"]);
    focus(field("2031 Cargo Base"));
    expect(titles()).toEqual(["Beta", "Cargo", "Delta"]);
    // The window losing focus leaves the keyboard where it is.
    await act(async () => void fireEvent.focusOut(field("2031 Cargo Base")));
    expect(titles()).toEqual(["Beta", "Cargo", "Delta"]);
    leave();
    expect(titles()).toEqual(["Cargo", "Delta", "Beta"]);
  });

  it("keeps the line the keyboard is in when its cards are all saved, until it leaves", () => {
    const view = render(ui());
    focus(field("2031 Alpha Base"));
    type("2031 Alpha Base", "0.2");
    feed.results = (feed.results as Row[]).filter((r) => r.variantId !== "v-a");
    view.rerender(ui());
    expect(titles()).toEqual(["Alpha", "Beta", "Cargo"]);
    expect(document.activeElement).toBe(field("2031 Alpha Base"));
    expect(field("2031 Alpha Base").value).toBe("0.2");
  });

  it("drops a checklist with no unsaved cards once the keyboard isn't in it", () => {
    const view = render(ui());
    feed.results = (feed.results as Row[]).filter((r) => r.variantId !== "v-a");
    view.rerender(ui());
    expect(titles()).toEqual(["Beta", "Cargo"]);
  });

  it("Show fewer leaving with the keyboard on it hands it to the heading", () => {
    feed.results = five();
    const view = render(ui());
    fireEvent.click(toggle()!);
    focus(toggle()!);
    feed.results = five().slice(0, 3);
    view.rerender(ui());
    expect(toggle()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Common Prices" }));
  });
});

describe("Common Prices with a suggested price (NEO-1098)", () => {
  const purple = (el: HTMLElement) => el.getAttribute("style")!.includes("--neon-purple");

  it("a suggestion of its own is a purple button after the six, set only by a press", async () => {
    suggestions.set("v-a", { suggestedCents: 35, offer: "button" });
    render(ui());
    expect([...asked.mock.calls.at(-1)![0]].sort()).toEqual(["v-a", "v-b", "v-c"]);
    const suggested = quick("2031 Alpha Base", "35¢, the suggested common price");
    expect(suggested.textContent).toBe("35¢");
    expect(purple(suggested)).toBe(true);
    // Marked for those who can't tell by colour.
    expect(suggested.querySelector("svg")).toBeTruthy();
    expect(suggested.getAttribute("title")).toBe("Suggested common price");
    expect(purple(quick("2031 Alpha Base", "25¢"))).toBe(false);
    expect(screen.queryByText(/Suggested common price:/)).toBeNull();
    expect(field("2031 Alpha Base").value).toBe("");
    expect(set).not.toHaveBeenCalled();

    await act(async () => void fireEvent.click(suggested));
    expect(set).toHaveBeenCalledExactlyOnceWith("v-a", 0.35);
    expect(quick("2031 Alpha Base", "35¢, the suggested common price").getAttribute("aria-pressed")).toBe("true");
    expect(field("2031 Alpha Base").value).toBe("0.35");
  });

  it("a suggestion a quick price sets makes that one the purple button, with no other", () => {
    suggestions.set("v-a", { suggestedCents: 199, offer: "quick" });
    render(ui());
    const two = quick("2031 Alpha Base", "$2 ($1.99), the suggested common price");
    expect(purple(two)).toBe(true);
    expect(two.querySelector("svg")).toBeTruthy();
    const group = screen.getByRole("group", { name: "Quick common prices for 2031 Alpha Base" });
    expect(group.parentElement!.querySelectorAll("button")).toHaveLength(6);
  });

  it("says the caveat once for the whole list, only while a line shows a suggestion", () => {
    for (const id of ["v-a", "v-b", "v-c"]) suggestions.set(id, { suggestedCents: 35, offer: "button" });
    const view = render(ui());
    expect(screen.getAllByText(CAVEAT)).toHaveLength(1);
    expect(screen.getByText(CAVEAT).getAttribute("data-price-caveat")).toBe("suggestion");
    suggestions.clear();
    view.rerender(ui());
    expect(screen.queryByText(CAVEAT)).toBeNull();
  });
});

describe("Common Prices for one checklist", () => {
  const one = (priceCents: number | null = null) => {
    const { cards: _cards, ...row } = line("v-a", "Alpha", priceCents);
    return row;
  };

  it("draws its line, with the run's card count when there is one", () => {
    const view = render(ui({ variantId: "v-a" }));
    expect(screen.queryByRole("region")).toBeNull();
    feed.one = one(25);
    view.rerender(ui({ variantId: "v-a" }));
    expect(screen.getByText("Baseball, Acme")).toBeTruthy();
    expect(field("2031 Alpha Base").value).toBe("0.25");
    view.rerender(ui({ variantId: "v-a", cards: 3 }));
    expect(screen.getByText("Baseball, Acme · 3 cards in this run")).toBeTruthy();
  });

  it("nothing for an id that is no checklist", () => {
    feed.one = null;
    render(ui({ variantId: "v-a" }));
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("the note above describes an empty box, never a priced one", () => {
    feed.one = one();
    const view = render(ui({ variantId: "v-a", describedBy: "why" }));
    expect(field("2031 Alpha Base").getAttribute("aria-describedby")).toBe("why");
    feed.one = one(25);
    view.rerender(ui({ variantId: "v-a", describedBy: "why" }));
    expect(field("2031 Alpha Base").getAttribute("aria-describedby")).toBeNull();
  });
});

describe("goToCommonPrices", () => {
  it("lands on the checklist asked for, else the first empty box, else the first", () => {
    expect(goToCommonPrices()).toBe(false);
    feed.results = [line("v-0", "Alpha"), line("v-1", "Beta", 25), line("v-2", "Cargo", 25)];
    render(ui());
    region().scrollIntoView = vi.fn();
    act(() => void goToCommonPrices("v-2"));
    expect(region().scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement).toBe(field("2031 Cargo Base"));
    act(() => void goToCommonPrices());
    expect(document.activeElement).toBe(field("2031 Alpha Base"));
  });

  it("opens a collapsed list for a checklist behind Show N more, onto its own box", () => {
    feed.results = ["Alpha", "Beta", "Cargo", "Delta", "Echo"].map((name, i) => line(`v-${i}`, name));
    render(ui());
    region().scrollIntoView = vi.fn();
    expect(titles()).toEqual(["Alpha", "Beta", "Cargo"]);
    // One already shown leaves the list collapsed.
    act(() => void goToCommonPrices("v-1"));
    expect(titles()).toHaveLength(3);
    act(() => void goToCommonPrices("v-4"));
    expect(document.activeElement).toBe(field("2031 Echo Base"));
    expect(titles()).toHaveLength(5);
  });

  it("says when it can't check, and offers another go", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    feed.fail = true;
    render(ui());
    expect(screen.getByRole("alert").textContent).toBe("Couldn't check your common prices.");
    feed.fail = false;
    fireEvent.click(button("Try again to check your common prices"));
    expect(region()).toBeTruthy();
    quiet.mockRestore();
  });
});
