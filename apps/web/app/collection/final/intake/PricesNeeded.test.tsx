import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PageApiContext, type PageApi } from "../pageApi";
import PricesNeeded from "./PricesNeeded";
import { goToPricesNeeded } from "./goToPrices";
import { CollectionStoreContext, type CollectionStoreValue } from "../data/store";

/**
 * NEO-939 — "Prices needed": the run's checklists with no common price. The
 * paged read and the write are stood in for; a write drops its checklist from
 * the read, as the server's does.
 */
const feed = vi.hoisted(() => ({
  results: [] as unknown[],
  status: "Exhausted" as string,
  loadMore: (() => {}) as (n: number) => void,
  fail: false,
}));
const write = vi.hoisted(() => ({ set: null as unknown as (variantId: string, price: number) => Promise<unknown> }));

vi.mock("convex/react", () => ({
  usePaginatedQuery: () => {
    if (feed.fail) throw new Error("boom");
    return { results: feed.results, status: feed.status, loadMore: feed.loadMore };
  },
}));
vi.mock("../data/store", async (original) => ({
  ...(await original<typeof import("../data/store")>()),
  useCollectionActions: () => ({ setCommonPrice: (v: string, p: number) => write.set(v, p) }),
}));

const node = (_id: string, name: string) => ({ _id, name });

const needed = (variantId: string, setName: string, cards: number) => ({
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
});

type Row = ReturnType<typeof needed>;
const drop = (variantId: string) => {
  feed.results = (feed.results as Row[]).filter((r) => r.variantId !== variantId);
};

const undo = vi.fn(async () => {});
const set = vi.fn(async (variantId: string, _price: number) => {
  drop(variantId);
  return { undo };
});
const notify = vi.fn();
const pageApi = { notify, openCard: vi.fn(), inform: vi.fn(), run: vi.fn() } as unknown as PageApi;

const ui = () => (
  <PageApiContext.Provider value={pageApi}>
    <PricesNeeded runId={"run1" as never} />
  </PageApiContext.Provider>
);
const field = (name: string) => screen.getByRole("textbox", { name: `Common price for ${name}` }) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name });
const type = (name: string, text: string) => fireEvent.change(field(name), { target: { value: text } });

beforeEach(() => {
  feed.results = [needed("v-b", "Beta", 2), needed("v-a", "Alpha", 1), needed("v-c", "Cargo", 4)];
  feed.status = "Exhausted";
  feed.loadMore = vi.fn();
  feed.fail = false;
  set.mockClear();
  undo.mockClear();
  notify.mockClear();
  write.set = set;
});
afterEach(cleanup);

describe("PricesNeeded", () => {
  it("draws nothing while it reads, or when no price is needed", () => {
    feed.status = "LoadingFirstPage";
    feed.results = [];
    const view = render(ui());
    expect(view.container.firstChild).toBeNull();
    feed.status = "Exhausted";
    view.rerender(ui());
    expect(view.container.firstChild).toBeNull();
  });

  it("asks for every page and adds a checklist's cards up across them", () => {
    feed.status = "CanLoadMore";
    const view = render(ui());
    expect(feed.loadMore).toHaveBeenCalledWith(100);
    expect(view.container.firstChild).toBeNull();
    feed.status = "Exhausted";
    feed.results = [needed("v-a", "Alpha", 1), needed("v-a", "Alpha", 2)];
    view.rerender(ui());
    expect(screen.getByText("Baseball, Acme · 3 cards in this run")).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    // One checklist: nothing to apply to "all of these".
    expect(screen.queryByRole("button", { name: /Use this price/ })).toBeNull();
  });

  it("lists each checklist with its own field, and writes nothing until asked", () => {
    render(ui());
    expect(screen.getByRole("region", { name: "Prices needed" })).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
      "2031 Alpha Base",
      "2031 Beta Base",
      "2031 Cargo Base",
    ]);
    type("2031 Alpha Base", "0.25");
    fireEvent.blur(field("2031 Alpha Base"));
    fireEvent.keyDown(field("2031 Alpha Base"), { key: "Escape" });
    expect(field("2031 Alpha Base").value).toBe("");
    expect(set).not.toHaveBeenCalled();
  });

  it("says when it isn't a price, and writes nothing", () => {
    render(ui());
    type("2031 Alpha Base", "a quarter");
    fireEvent.click(button("Save price for 2031 Alpha Base"));
    expect(screen.getByRole("alert").textContent).toBe("That isn't a price. Try 0.25 or 1.50.");
    expect(field("2031 Alpha Base").getAttribute("aria-invalid")).toBe("true");
    expect(set).not.toHaveBeenCalled();
    type("2031 Alpha Base", "0.2");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Enter saves one, shows it priced, and moves to the next field", async () => {
    render(ui());
    type("2031 Alpha Base", "0.25");
    field("2031 Alpha Base").focus();
    fireEvent.keyDown(field("2031 Alpha Base"), { key: "Enter" });
    await waitFor(() => expect(screen.getByText("Priced at $0.25")).toBeTruthy());
    expect(set.mock.calls).toEqual([["v-a", 0.25]]);
    expect(notify).toHaveBeenCalledWith("Common price for 2031 Alpha Base is $0.25", expect.any(Function));
    expect(document.activeElement).toBe(field("2031 Beta Base"));
  });

  it("a quick price is a save of that row", async () => {
    render(ui());
    fireEvent.click(button("Set the common price for 2031 Beta Base to 18¢"));
    await waitFor(() => expect(screen.getByText("Priced at $0.18")).toBeTruthy());
    expect(set.mock.calls).toEqual([["v-b", 0.18]]);
  });

  it("the last one saved leaves what was done on screen and the keyboard on the heading", async () => {
    feed.results = [needed("v-a", "Alpha", 1)];
    render(ui());
    type("2031 Alpha Base", "1.5");
    button("Save price for 2031 Alpha Base").focus();
    fireEvent.click(button("Save price for 2031 Alpha Base"));
    await waitFor(() => expect(screen.getByText("Priced at $1.50")).toBeTruthy());
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Prices needed" }));
  });

  it("uses one price for all, once per checklist, and keeps the one that failed with its reason", async () => {
    write.set = vi.fn(async (variantId: string) => {
      if (variantId === "v-b") throw Object.assign(new Error("x"), { data: { message: "That variant isn't in the catalog any more." } });
      drop(variantId);
      return { undo };
    });
    render(ui());
    type("2031 Alpha Base", "0.25");
    button("Use this price for all of these, from 2031 Alpha Base").focus();
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base"));
    await waitFor(() => expect(screen.getAllByText("Priced at $0.25")).toHaveLength(2));
    expect(vi.mocked(write.set).mock.calls).toEqual([
      ["v-a", 0.25],
      ["v-b", 0.25],
      ["v-c", 0.25],
    ]);
    expect(screen.getByRole("alert").textContent).toBe("Didn't save: That variant isn't in the catalog any more.");
    expect(field("2031 Beta Base").value).toBe("0.25");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Common price is $0.25 on 2 checklists. 1 didn't save.", expect.any(Function));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Prices needed" }));
  });

  it("says a reason several share once, with every one of their fields pointing at it", async () => {
    write.set = vi.fn(async (variantId: string) => {
      if (variantId !== "v-a") {
        throw Object.assign(new Error("x"), { data: { message: "That variant isn't in the catalog any more." } });
      }
      drop(variantId);
      return { undo };
    });
    render(ui());
    type("2031 Alpha Base", "0.25");
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base"));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    const alerts = screen.getAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual(["Didn't save 2 prices: That variant isn't in the catalog any more."]);
    for (const name of ["2031 Beta Base", "2031 Cargo Base"]) {
      expect(field(name).getAttribute("aria-invalid")).toBe("true");
      expect(field(name).getAttribute("aria-describedby")).toBe(alerts[0].id);
    }
    // Said while either still stands; gone once both are being retyped.
    type("2031 Beta Base", "0.3");
    expect(screen.getByRole("alert")).toBeTruthy();
    type("2031 Cargo Base", "0.3");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saving one price leaves the others' shared reason, counting what still didn't save", async () => {
    const refusal = () => Object.assign(new Error("x"), { data: { message: "Try again in a minute." } });
    write.set = vi.fn(async () => {
      throw refusal();
    });
    render(ui());
    type("2031 Alpha Base", "0.25");
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Didn't save 3 prices: Try again in a minute."));

    write.set = set;
    fireEvent.click(button("Save price for 2031 Alpha Base"));
    await waitFor(() => expect(screen.getByText("Priced at $0.25")).toBeTruthy());
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Didn't save 2 prices: Try again in a minute.");
    for (const name of ["2031 Beta Base", "2031 Cargo Base"]) {
      expect(field(name).getAttribute("aria-describedby")).toBe(alert.id);
    }

    write.set = vi.fn(async () => {
      throw refusal();
    });
    // Failing again for the same reason, it joins the others: said once.
    fireEvent.click(button("Save price for 2031 Beta Base"));
    await waitFor(() => expect(write.set).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["Didn't save 2 prices: Try again in a minute."]));
    type("2031 Beta Base", "0.3");
    expect(screen.getByRole("alert").textContent).toBe("Didn't save 1 price: Try again in a minute.");
  });

  it("names a checklist by the server's title when it sends one", () => {
    feed.results = [{ ...needed("v-a", "Alpha", 1), title: "2031 Alpha Base Set" }];
    render(ui());
    expect(screen.getByRole("textbox", { name: "Common price for 2031 Alpha Base Set" })).toBeTruthy();
  });

  it("the long button can wrap", () => {
    render(ui());
    const all = button("Use this price for all of these, from 2031 Alpha Base");
    expect(all.className).toContain("whitespace-normal");
    expect(all.className).toContain("h-auto");
  });

  it("while it saves, a second press writes nothing more and each row says where it is", async () => {
    let finish: () => void = () => {};
    write.set = vi.fn(async (variantId: string) => {
      await new Promise<void>((resolve) => (finish = resolve));
      drop(variantId);
      return { undo };
    });
    render(ui());
    type("2031 Alpha Base", "0.25");
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base"));
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(screen.getAllByText("Waiting to save")).toHaveLength(2);
    expect(button("Save price for 2031 Beta Base").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Save price for 2031 Beta Base"));
    expect(write.set).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 3; i += 1) await act(async () => finish());
    await waitFor(() => expect(screen.getAllByText("Priced at $0.25")).toHaveLength(3));
  });

  it("Undo takes each one back off", async () => {
    render(ui());
    type("2031 Alpha Base", "0.25");
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base"));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    await act(async () => {
      await (notify.mock.calls[0][1] as () => Promise<void>)();
    });
    expect(undo).toHaveBeenCalledTimes(3);
  });

  it("\"Go to Prices needed\" lands on the first empty price field, else the first field, else the heading", async () => {
    expect(goToPricesNeeded()).toBe(false);
    render(ui());
    const list = screen.getByRole("region", { name: "Prices needed" });
    list.scrollIntoView = vi.fn();
    type("2031 Alpha Base", "0.25");
    expect(goToPricesNeeded()).toBe(true);
    expect(list.scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement).toBe(field("2031 Beta Base"));
    type("2031 Beta Base", "0.5");
    type("2031 Cargo Base", "1");
    goToPricesNeeded();
    expect(document.activeElement).toBe(field("2031 Alpha Base"));
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base"));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    goToPricesNeeded();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Prices needed" }));
  });

  it("says when it can't check, and offers another go", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    feed.fail = true;
    render(ui());
    expect(screen.getByRole("alert").textContent).toBe("Couldn't check which prices are needed.");
    feed.fail = false;
    fireEvent.click(button("Try again to check which prices are needed"));
    expect(screen.getByRole("region", { name: "Prices needed" })).toBeTruthy();
    quiet.mockRestore();
  });
});

describe("PricesNeeded with a suggested price (NEO-1098)", () => {
  it("asks once for every listed checklist, and sets the suggestion only on a press", async () => {
    const asked = vi.fn((_ids: readonly string[]) => new Map([["v-a", { suggestedCents: 35, offer: "button" }]]));
    const store = {
      priceGuide: { useCardPrices: () => new Map(), useSuggestedPrices: asked },
    } as unknown as CollectionStoreValue;
    render(<CollectionStoreContext.Provider value={store}>{ui()}</CollectionStoreContext.Provider>);

    expect([...asked.mock.calls.at(-1)![0]].sort()).toEqual(["v-a", "v-b", "v-c"]);
    expect(screen.getByText("Suggested common price: 35¢, from the sales we've seen for this checklist")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Use 35¢ as the common price for / })).toHaveLength(1);
    expect(field("2031 Alpha Base").value).toBe("");
    expect(set).not.toHaveBeenCalled();

    await act(async () => void fireEvent.click(button("Use 35¢ as the common price for 2031 Alpha Base")));
    await waitFor(() => expect(set).toHaveBeenCalledExactlyOnceWith("v-a", 0.35));
  });
});

describe("PricesNeeded in the run's bar (NEO-1098)", () => {
  const five = () => ["Alpha", "Beta", "Cargo", "Delta", "Echo"].map((name, i) => needed(`v-${i}`, name, 1));
  const titles = () => screen.queryAllByRole("heading", { level: 4 }).map((h) => h.textContent!.split(" ")[1]);
  const toggle = () => screen.queryByRole("button", { name: /^Show (\d+ more|fewer)$/ });
  const CAVEAT = "Doesn't cover every marketplace.";
  const suggesting = (ui_: ReturnType<typeof ui>) => {
    const value = {
      priceGuide: {
        useCardPrices: () => new Map(),
        useSuggestedPrices: (ids: readonly string[]) =>
          new Map(ids.map((id) => [id, { suggestedCents: 35, offer: "button" }])),
      },
    } as unknown as CollectionStoreValue;
    return <CollectionStoreContext.Provider value={value}>{ui_}</CollectionStoreContext.Provider>;
  };

  it("is a part of the bar, not a card of its own", () => {
    render(ui());
    const region = screen.getByRole("region", { name: "Prices needed" });
    for (const c of ["w-full", "border-t", "pt-3"]) expect(region.classList.contains(c)).toBe(true);
    for (const c of ["bg-raised", "shadow-offset", "rounded-lg", "p-4"]) expect(region.classList.contains(c)).toBe(false);
  });

  it("collapsed shows three checklists, and Show N more the rest", () => {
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
    expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle()!);
    expect(titles()).toEqual(["Alpha", "Beta", "Cargo"]);
  });

  it("has no button with three or fewer", () => {
    render(ui());
    expect(titles()).toHaveLength(3);
    expect(toggle()).toBeNull();
  });

  it("expanded with nothing left to hide, there's no Show fewer", async () => {
    feed.results = five();
    render(ui());
    fireEvent.click(toggle()!);
    expect(toggle()!.textContent).toBe("Show fewer");
    type("2031 Alpha Base", "0.25");
    await act(async () => void fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base")));
    await waitFor(() => expect(screen.getAllByText("Priced at $0.25")).toHaveLength(5));
    expect(toggle()).toBeNull();
  });

  it("Show fewer leaving with the keyboard on it hands it to the heading", () => {
    feed.results = five();
    const view = render(ui());
    fireEvent.click(toggle()!);
    toggle()!.focus();
    expect(document.activeElement).toBe(toggle());
    // The other two were priced somewhere else.
    feed.results = five().slice(0, 3);
    view.rerender(ui());
    expect(toggle()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Prices needed" }));
  });

  it("a checklist that arrives never pushes out the row being typed in", () => {
    feed.results = five().slice(1, 4);
    const view = render(ui());
    type("2031 Delta Base", "0.2");
    field("2031 Delta Base").focus();
    feed.results = five();
    view.rerender(ui());
    expect(titles()).toEqual(["Beta", "Cargo", "Delta"]);
    expect(document.activeElement).toBe(field("2031 Delta Base"));
    expect(field("2031 Delta Base").value).toBe("0.2");
    expect(toggle()!.textContent).toBe("Show 2 more");
  });

  it("a priced row stays listed and the next one takes its place", async () => {
    feed.results = five();
    render(ui());
    await act(async () => void fireEvent.click(button("Set the common price for 2031 Alpha Base to 25¢")));
    await waitFor(() => expect(screen.getByText("Priced at $0.25")).toBeTruthy());
    expect(titles()).toEqual(["Alpha", "Beta", "Cargo", "Delta"]);
    expect(toggle()!.textContent).toBe("Show 1 more");
  });

  it("\"Use this price for all of these\" covers the hidden ones too", async () => {
    feed.results = five();
    render(ui());
    type("2031 Alpha Base", "0.25");
    await act(async () => void fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base")));
    await waitFor(() => expect(screen.getAllByText("Priced at $0.25")).toHaveLength(5));
    expect(set.mock.calls.map(([v]) => v)).toEqual(["v-0", "v-1", "v-2", "v-3", "v-4"]);
    expect(notify).toHaveBeenCalledWith("Common price is $0.25 on 5 checklists", expect.any(Function));
    expect(toggle()).toBeNull();
  });

  it("a hidden checklist that fails is shown with its reason", async () => {
    write.set = vi.fn(async (variantId: string) => {
      if (variantId === "v-4") throw Object.assign(new Error("x"), { data: { message: "That variant isn't in the catalog any more." } });
      drop(variantId);
      return { undo };
    });
    feed.results = five();
    render(ui());
    type("2031 Alpha Base", "0.25");
    await act(async () => void fireEvent.click(button("Use this price for all of these, from 2031 Alpha Base")));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(titles()).toContain("Echo");
    expect(field("2031 Echo Base").value).toBe("0.25");
  });

  it("says the caveat once for the whole list, only while a row shows a suggestion", () => {
    feed.results = five();
    const view = render(suggesting(ui()));
    expect(screen.getAllByText(/^Suggested common price: 35¢/)).toHaveLength(3);
    expect(screen.getAllByText(CAVEAT)).toHaveLength(1);
    expect(screen.getByText(CAVEAT).getAttribute("data-price-caveat")).toBe("suggestion");
    fireEvent.click(toggle()!);
    expect(screen.getAllByText(CAVEAT)).toHaveLength(1);
    view.rerender(ui());
    expect(screen.queryByText(CAVEAT)).toBeNull();
  });
});
