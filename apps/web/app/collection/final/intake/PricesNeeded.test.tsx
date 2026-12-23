import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PageApiContext, type PageApi } from "../pageApi";
import PricesNeeded from "./PricesNeeded";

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
vi.mock("convex-helpers/react", () => ({ usePaginatedQuery: () => ({ results: [], status: "Exhausted" }) }));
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
      "2031 Alpha",
      "2031 Beta",
      "2031 Cargo",
    ]);
    type("2031 Alpha", "0.25");
    fireEvent.blur(field("2031 Alpha"));
    fireEvent.keyDown(field("2031 Alpha"), { key: "Escape" });
    expect(field("2031 Alpha").value).toBe("");
    expect(set).not.toHaveBeenCalled();
  });

  it("says when it isn't a price, and writes nothing", () => {
    render(ui());
    type("2031 Alpha", "a quarter");
    fireEvent.click(button("Save price for 2031 Alpha"));
    expect(screen.getByRole("alert").textContent).toBe("That isn't a price. Try 0.25 or 1.50.");
    expect(field("2031 Alpha").getAttribute("aria-invalid")).toBe("true");
    expect(set).not.toHaveBeenCalled();
    type("2031 Alpha", "0.2");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Enter saves one, shows it priced, and moves to the next field", async () => {
    render(ui());
    type("2031 Alpha", "0.25");
    field("2031 Alpha").focus();
    fireEvent.keyDown(field("2031 Alpha"), { key: "Enter" });
    await waitFor(() => expect(screen.getByText("Priced at $0.25")).toBeTruthy());
    expect(set.mock.calls).toEqual([["v-a", 0.25]]);
    expect(notify).toHaveBeenCalledWith("Common price for 2031 Alpha is $0.25", expect.any(Function));
    expect(document.activeElement).toBe(field("2031 Beta"));
  });

  it("a quick price is a save of that row", async () => {
    render(ui());
    fireEvent.click(button("Set the common price for 2031 Beta to 18¢"));
    await waitFor(() => expect(screen.getByText("Priced at $0.18")).toBeTruthy());
    expect(set.mock.calls).toEqual([["v-b", 0.18]]);
  });

  it("the last one saved leaves what was done on screen and the keyboard on the heading", async () => {
    feed.results = [needed("v-a", "Alpha", 1)];
    render(ui());
    type("2031 Alpha", "1.5");
    button("Save price for 2031 Alpha").focus();
    fireEvent.click(button("Save price for 2031 Alpha"));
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
    type("2031 Alpha", "0.25");
    button("Use this price for all of these, from 2031 Alpha").focus();
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha"));
    await waitFor(() => expect(screen.getAllByText("Priced at $0.25")).toHaveLength(2));
    expect(vi.mocked(write.set).mock.calls).toEqual([
      ["v-a", 0.25],
      ["v-b", 0.25],
      ["v-c", 0.25],
    ]);
    expect(screen.getByRole("alert").textContent).toBe("Didn't save: That variant isn't in the catalog any more.");
    expect(field("2031 Beta").value).toBe("0.25");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Common price is $0.25 on 2 checklists. 1 didn't save.", expect.any(Function));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "Prices needed" }));
  });

  it("while it saves, a second press writes nothing more and each row says where it is", async () => {
    let finish: () => void = () => {};
    write.set = vi.fn(async (variantId: string) => {
      await new Promise<void>((resolve) => (finish = resolve));
      drop(variantId);
      return { undo };
    });
    render(ui());
    type("2031 Alpha", "0.25");
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha"));
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(screen.getAllByText("Waiting to save")).toHaveLength(2);
    expect(button("Save price for 2031 Beta").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Save price for 2031 Beta"));
    expect(write.set).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 3; i += 1) await act(async () => finish());
    await waitFor(() => expect(screen.getAllByText("Priced at $0.25")).toHaveLength(3));
  });

  it("Undo takes each one back off", async () => {
    render(ui());
    type("2031 Alpha", "0.25");
    fireEvent.click(button("Use this price for all of these, from 2031 Alpha"));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    await act(async () => {
      await (notify.mock.calls[0][1] as () => Promise<void>)();
    });
    expect(undo).toHaveBeenCalledTimes(3);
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
