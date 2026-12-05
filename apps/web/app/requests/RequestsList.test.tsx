/**
 * NEO-720 — the collector's request list: the status pill each row wears, the
 * "New reply" tag, the kind chips that exist only when the list holds more
 * than one kind, the three empty states, and a row press handing its id back.
 * The server half is convex/requests.test.ts.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => {
      queries.push({ name: getFunctionName(ref), args });
      return answers.get(getFunctionName(ref));
    },
  };
});

import { LIST_COPY, parseKind, parseShow, RequestsList, SHOW_CHIPS } from "./RequestsList";

const sync = (over: Record<string, unknown> = {}) => ({
  _id: "r1",
  kind: "sync",
  state: "open",
  label: "2024 Topps Chrome",
  subject: { variantId: "v", platform: "bsc" },
  lastMessageFrom: "collector",
  unread: false,
  ...over,
});

function show(props: Partial<Parameters<typeof RequestsList>[0]> = {}) {
  const onShow = vi.fn();
  const onKind = vi.fn();
  const onOpen = vi.fn();
  render(<RequestsList show="open" kind={null} openId={null} onShow={onShow} onKind={onKind} onOpen={onOpen} {...props} />);
  return { onShow, onKind, onOpen };
}

beforeEach(() => {
  queries.length = 0;
  answers.clear();
});
afterEach(cleanup);

describe("RequestsList status pills", () => {
  const cases: [string, Record<string, unknown>][] = [
    ["Waiting on our crew", { state: "open", lastMessageFrom: "collector" }],
    ["Your move", { state: "open", lastMessageFrom: "crew" }],
    ["Fixed", { state: "closed", resolution: "fixed" }],
    ["Not a bug", { state: "closed", resolution: "notABug" }],
    ["Added", { state: "closed", resolution: "added" }],
    ["Declined", { state: "closed", resolution: "declined" }],
    ["Closed", { state: "closed" }],
  ];
  it.each(cases)("a row reads %s", (word, over) => {
    answers.set("requests:mine", { rows: [sync(over)], chips: [] });
    show();
    const row = within(screen.getByRole("list", { name: "Requests" })).getByRole("button");
    expect(within(row).getByText(word)).toBeTruthy();
  });

  it("a sync row names its marketplace; a card row has no marketplace pill", () => {
    answers.set("requests:mine", {
      rows: [sync(), { _id: "r2", kind: "card", state: "open", label: "2024 Topps #87 Ann Ace", subject: { cardId: "c" }, lastMessageFrom: "collector", unread: false }],
      chips: [],
    });
    show();
    const [first, second] = within(screen.getByRole("list", { name: "Requests" })).getAllByRole("button");
    // The dashboard's pill: the short name seen, the full one read.
    expect(within(first).getByText("BSC").getAttribute("aria-hidden")).toBe("true");
    expect(within(first).getByText("BuySportsCards")).toBeTruthy();
    expect(second.textContent).toBe("2024 Topps #87 Ann AceWaiting on our crew");
  });

  it("a photo suggestion's row starts with Photo:, as the crew's queue names it; a card row does not", () => {
    answers.set("requests:mine", {
      rows: [
        { _id: "r1", kind: "photo", state: "open", label: "2024 Topps #87 Ann Ace", subject: { cardId: "c" }, lastMessageFrom: "collector", unread: false },
        { _id: "r2", kind: "card", state: "open", label: "2024 Topps #88 Bo Bee", subject: { cardId: "c" }, lastMessageFrom: "collector", unread: false },
      ],
      chips: [],
    });
    show();
    const [photo, card] = within(screen.getByRole("list", { name: "Requests" })).getAllByRole("button");
    expect(photo.textContent).toMatch(/^Photo: 2024 Topps #87 Ann Ace/);
    expect(card.textContent).toMatch(/^2024 Topps #88 Bo Bee/);
  });

  it("an unread row is tagged New reply, a read one is not", () => {
    answers.set("requests:mine", { rows: [sync({ unread: true }), sync({ _id: "r2" })], chips: [] });
    show();
    const [first, second] = within(screen.getByRole("list", { name: "Requests" })).getAllByRole("button");
    expect(within(first).getByText("New reply")).toBeTruthy();
    expect(within(second).queryByText("New reply")).toBeNull();
  });
});

describe("RequestsList rows and chips", () => {
  it("a row press hands its id back, and the open row is aria-current", () => {
    answers.set("requests:mine", { rows: [sync(), sync({ _id: "r2", label: "Other" })], chips: [] });
    const { onOpen } = show({ openId: "r2" });
    const [a, b] = within(screen.getByRole("list", { name: "Requests" })).getAllByRole("button");
    expect(b.getAttribute("aria-current")).toBe("true");
    expect(a.getAttribute("aria-current")).toBeNull();
    fireEvent.click(a);
    expect(onOpen).toHaveBeenCalledWith("r1");
  });

  it("the status chips read New reply, Open, Closed, and pressing one hands it back", () => {
    answers.set("requests:mine", { rows: [], chips: [] });
    const { onShow } = show();
    const group = screen.getByRole("radiogroup", { name: "Show" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["New reply", "Open", "Closed"]);
    fireEvent.click(within(group).getByRole("radio", { name: "Closed" }));
    expect(onShow).toHaveBeenCalledWith("closed");
  });

  it("no kind chips for one kind, or none", () => {
    answers.set("requests:mine", { rows: [sync()], chips: ["listings"] });
    show();
    expect(screen.queryByRole("radiogroup", { name: "Kind" })).toBeNull();
  });

  it("kind chips for two kinds, pressing one hands it back, and the read carries the kind", () => {
    answers.set("requests:mine", { rows: [sync()], chips: ["listings", "catalog"] });
    const { onKind } = show({ kind: "catalog" });
    const group = screen.getByRole("radiogroup", { name: "Kind" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Sync reports", "Cards & sets"]);
    fireEvent.click(within(group).getByRole("radio", { name: "Sync reports" }));
    expect(onKind).toHaveBeenCalledWith("listings");
    expect(queries.at(-1)?.args).toEqual({ show: "open", kind: "catalog" });
  });

  it("picking a kind while the read loads keeps the Kind chips mounted and the picked chip focused", () => {
    answers.set("requests:mine", { rows: [sync()], chips: ["listings", "catalog"] });
    const props = { show: "open", openId: null, onShow: vi.fn(), onKind: vi.fn(), onOpen: vi.fn() } as const;
    const { rerender } = render(<RequestsList {...props} kind={null} />);
    const picked = within(screen.getByRole("radiogroup", { name: "Kind" })).getByRole("radio", { name: "Cards & sets" });
    act(() => picked.focus());
    expect(document.activeElement).toBe(picked);
    // The page pushes ?kind=catalog; the new args have no answer yet.
    answers.clear();
    rerender(<RequestsList {...props} kind="catalog" />);
    expect(queries.at(-1)?.args).toEqual({ show: "open", kind: "catalog" });
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
    const group = screen.getByRole("radiogroup", { name: "Kind" });
    const same = within(group).getByRole("radio", { name: "Cards & sets" });
    expect(same).toBe(picked);
    expect(same.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(same);
  });

  it("asks for no kind when none is picked", () => {
    answers.set("requests:mine", { rows: [], chips: [] });
    show({ show: "closed" });
    expect(queries.at(-1)?.args).toEqual({ show: "closed" });
  });

  it("says each empty state in its own words", () => {
    answers.set("requests:mine", { rows: [], chips: [] });
    for (const [which, text] of [
      ["newReply", LIST_COPY.emptyNewReply],
      ["open", "Nothing waiting on our crew. Can't find a card? Ask from any checklist. Cards held back from a sync? Report them from Sync status."],
      ["closed", "No closed requests yet."],
    ] as const) {
      const { unmount } = render(
        <RequestsList show={which} kind={null} openId={null} onShow={() => {}} onKind={() => {}} onOpen={() => {}} />,
      );
      expect(screen.getByText(text)).toBeTruthy();
      unmount();
    }
    expect(LIST_COPY.emptyNewReply).toBe("No new replies.");
  });

  it("the empty line is its own status, and nothing around the list is a live region", () => {
    answers.set("requests:mine", { rows: [], chips: [] });
    const { container } = render(
      <RequestsList show="closed" kind={null} openId={null} onShow={() => {}} onKind={() => {}} onOpen={() => {}} />,
    );
    expect(screen.getByRole("status").textContent).toBe("No closed requests yet.");
    expect(container.querySelector("[aria-live]")).toBeNull();
  });

  it("the rows' list is not live", () => {
    answers.set("requests:mine", { rows: [sync()], chips: [] });
    const { container } = render(
      <RequestsList show="open" kind={null} openId={null} onShow={() => {}} onKind={() => {}} onOpen={() => {}} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(container.querySelector("[aria-live]")).toBeNull();
  });

  it("says it is loading while the read settles, with no empty text", () => {
    show();
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText(LIST_COPY.emptyOpen)).toBeNull();
  });
});

describe("the URL params read back", () => {
  it("accepts only the three status chips and the two kind chips", () => {
    expect(SHOW_CHIPS.map((c) => parseShow(c.value))).toEqual(["newReply", "open", "closed"]);
    expect(parseShow("all")).toBeNull();
    expect(parseShow(null)).toBeNull();
    expect(parseKind("catalog")).toBe("catalog");
    expect(parseKind("listings")).toBe("listings");
    expect(parseKind("sync")).toBeNull();
    expect(parseKind(null)).toBeNull();
  });
});
