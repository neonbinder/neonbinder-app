/**
 * NEO-831 — the sale page as a buyer's stack: a link's `sku` and `amt` are
 * taken once and stripped, the username redirect, the receipt view, the pay
 * tap, and the hold while prices load.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router";
import { stackStorageKey } from "./useSaleStack";

const TOKEN = "AAAAAAAAAAAA";
const OTHER = "BBBBBBBBBBBB";

type Answers = Record<string, unknown | ((args: unknown) => unknown)>;
const state = vi.hoisted(() => ({
  answers: {} as Answers,
  record: vi.fn(),
  query: vi.fn(),
  cache: new Map<string, unknown>(),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(ref);
      const answer = state.answers[name];
      if (typeof answer !== "function") return answer;
      // Convex hands back the same object until the data changes; so does this.
      const key = `${name}:${JSON.stringify(args)}`;
      if (!state.cache.has(key)) state.cache.set(key, (answer as (a: unknown) => unknown)(args));
      return state.cache.get(key);
    },
    useMutation: () => state.record,
    useConvex: () => ({ query: state.query }),
  };
});
vi.mock("@/components/primitives/ForceDark", () => ({
  ForceDark: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock("qr-scanner", () => ({ default: class {} }));

import SalePage from "./page";

const PROFILE = {
  _id: "p1",
  _creationTime: 1,
  username: "ace",
  displayName: "Ace Cards",
  venmoUsername: "ace-v",
  cashAppUsername: "acecash",
  createdAt: 1,
  updatedAt: 1,
};

const cardEntry = (token: string, over: Record<string, unknown> = {}) => ({
  token,
  state: "card" as const,
  card: {
    cardNumber: "38",
    players: [{ name: "Ken Griffey Jr." }],
    features: [] as string[],
    printRun: null,
    cardVariation: null,
    set: { season: "1989", name: "Upper Deck" },
    variant: { kind: "base", name: null, insertName: null, displayName: null, insertDisplayName: null },
  },
  dollars: 5,
  available: 2,
  ...over,
});

function Where() {
  const loc = useLocation();
  const type = useNavigationType();
  return (
    <p data-testid="where" data-nav={type}>{`${loc.pathname}${loc.search}`}</p>
  );
}

function renderPage(entry: string) {
  return render(
    <Theme>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/u/:username/sale" element={<SalePage />} />
          <Route path="/u/:username/sale/*" element={<SalePage />} />
        </Routes>
        <Where />
      </MemoryRouter>
    </Theme>,
  );
}
const where = () => screen.getByTestId("where").textContent;
const navType = () => screen.getByTestId("where").getAttribute("data-nav");

beforeEach(() => {
  localStorage.clear();
  state.record.mockReset();
  state.record.mockReturnValue(new Promise(() => {}));
  state.query.mockReset();
  state.cache.clear();
  state.answers = {
    "publicProfile:getPublicProfileByUsername": PROFILE,
    "inPersonSales:stickerOwner": { username: "ace" },
    "inPersonSales:stack": (args: unknown) =>
      (args as { tokens: string[] }).tokens.map((t) => cardEntry(t)),
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the sale page's stack", () => {
  it("adds the scanned card, strips sku with replace, and a refresh adds nothing", () => {
    const { unmount } = renderPage(`/u/ace/sale?sku=${TOKEN}`);
    expect(where()).toBe("/u/ace/sale");
    const row = screen.getByRole("button", { name: "Remove 1989 Upper Deck #38 Ken Griffey Jr." });
    expect(row).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your stack" })).toBeTruthy();
    unmount();

    // A refresh: the stored stack, the stripped URL, still one copy.
    renderPage("/u/ace/sale");
    expect(JSON.parse(localStorage.getItem(stackStorageKey("ace"))!).rows).toEqual([
      expect.objectContaining({ kind: "sticker", token: TOKEN, quantity: 1 }),
    ]);
  });

  it("strips sku with replace, never a pushed entry", () => {
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    expect(where()).toBe("/u/ace/sale");
    expect(navType()).toBe("REPLACE");
  });

  it("shows the live whole-dollar price and the total", () => {
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    const dock = within(screen.getByRole("region", { name: "Your total" }));
    expect(dock.getByRole("status").textContent).toBe("Total$5");
    expect(dock.getByRole("button", { name: "Pay $5" })).toBeTruthy();
    expect(dock.getByRole("button", { name: "Scan a card" })).toBeTruthy();
    expect(dock.getByRole("button", { name: "Change total" })).toBeTruthy();
  });

  it("hands a sticker of a renamed seller to the new username, with replace", () => {
    state.answers["inPersonSales:stickerOwner"] = { username: "ace-new" };
    state.answers["publicProfile:getPublicProfileByUsername"] = (args: unknown) =>
      ({ ...PROFILE, username: (args as { username: string }).username });
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    // Redirected with replace to the new name, where the card is taken and the link stripped.
    expect(where()).toBe("/u/ace-new/sale");
    expect(navType()).toBe("REPLACE");
    expect(JSON.parse(localStorage.getItem(stackStorageKey("ace-new"))!).rows).toEqual([
      expect.objectContaining({ kind: "sticker", token: TOKEN, quantity: 1 }),
    ]);
    expect(localStorage.getItem(stackStorageKey("ace"))).not.toContain(TOKEN);
  });

  it("waits for the owner's answer before adding or stripping", () => {
    state.answers["inPersonSales:stickerOwner"] = undefined;
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    expect(where()).toBe(`/u/ace/sale?sku=${TOKEN}`);
    expect(screen.getByText("Nothing in the stack yet.")).toBeTruthy();
  });

  it("takes an old amt link as an Extra row and strips it", () => {
    renderPage("/u/ace/sale?amt=5");
    expect(where()).toBe("/u/ace/sale");
    expect(screen.getByText("Extra $5")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Extra $5" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Your total" })).getByRole("status").textContent).toBe("Total$5");
  });

  it("shows an empty stack with a way to scan", () => {
    renderPage("/u/ace/sale");
    expect(screen.getByText("Nothing in the stack yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scan a card" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Your total" })).toBeNull();
  });

  it("reads another seller's card and a sold-out card without counting them", () => {
    state.answers["inPersonSales:stack"] = () => [
      { token: TOKEN, state: "gone" },
      { token: OTHER, state: "elsewhere", username: "bo" },
    ];
    localStorage.setItem(
      stackStorageKey("ace"),
      JSON.stringify({
        cartId: "c".repeat(22),
        changedCents: null,
        receipt: null,
        rows: [
          { kind: "sticker", token: TOKEN, quantity: 1, addedAt: 1 },
          { kind: "sticker", token: OTHER, quantity: 1, addedAt: 2 },
        ],
      }),
    );
    renderPage("/u/ace/sale");
    expect(screen.getByText("No longer for sale")).toBeTruthy();
    expect(screen.getByText("Another seller's card")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to that seller's stack" }).getAttribute("href")).toBe(`/u/bo/sale?sku=${OTHER}`);
    const dock = within(screen.getByRole("region", { name: "Your total" }));
    expect(dock.getByRole("status").textContent).toBe("Total$0");
    expect(dock.getByRole("button", { name: "Pay $0" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("holds Pay while a price has not arrived", () => {
    state.answers["inPersonSales:stack"] = undefined;
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    const pay = screen.getByRole("button", { name: "Waiting for prices" });
    expect(pay.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pay);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("removes a card and takes it back with Undo", () => {
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    fireEvent.click(screen.getByRole("button", { name: "Remove 1989 Upper Deck #38 Ken Griffey Jr." }));
    expect(screen.getByText("Nothing in the stack yet.")).toBeTruthy();
    expect(screen.getByText("Removed Ken Griffey Jr. #38")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("button", { name: "Remove 1989 Upper Deck #38 Ken Griffey Jr." })).toBeTruthy();
  });

  it("changes the total, spreads it over the rows and goes back to the list", () => {
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    fireEvent.click(screen.getByRole("button", { name: "Change total" }));
    const field = screen.getByRole("textbox", { name: "New total" });
    fireEvent.change(field, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Use $3" }));
    const dock = within(screen.getByRole("region", { name: "Your total" }));
    expect(dock.getByRole("status").textContent).toBe("Total$3List total $5");
    expect(dock.getByRole("button", { name: "Back to $5" })).toBeTruthy();
    fireEvent.click(dock.getByRole("button", { name: "Back to $5" }));
    expect(within(screen.getByRole("region", { name: "Your total" })).getByRole("status").textContent).toBe("Total$5");
  });

  it("refuses a total that would leave the cards under $1.00", () => {
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    fireEvent.click(screen.getByRole("button", { name: "Change total" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New total" }), { target: { value: "0.50" } });
    expect(screen.getByText("Too low: the cards need at least $1.00.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use total" }).getAttribute("aria-disabled")).toBe("true");
  });
});

describe("paying", () => {
  const payFlow = (method: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Pay $5" }));
    const sheet = within(screen.getByRole("dialog", { name: "How are you paying?" }));
    return () => fireEvent.click(sheet.getByRole("button", { name: method }));
  };

  it("lists every configured method and Paid cash", () => {
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    fireEvent.click(screen.getByRole("button", { name: "Pay $5" }));
    const sheet = within(screen.getByRole("dialog", { name: "How are you paying?" }));
    for (const name of ["Venmo", "Cash App", "Paid cash", "Cancel"]) expect(sheet.getByRole("button", { name })).toBeTruthy();
    expect(sheet.getAllByRole("button")).toHaveLength(4);
  });

  it("records the sale and opens the link in the same click, without awaiting the record", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    const tap = payFlow("Venmo");
    tap();
    // Both happened inside the click handler: the record never resolved, and the window was still opened.
    expect(state.record).toHaveBeenCalledTimes(1);
    expect(state.record).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "ace",
        lines: [{ token: TOKEN, quantity: 1 }],
        method: "venmo",
        expectedListCents: 500,
      }),
    );
    expect(state.record.mock.calls[0][0]).not.toHaveProperty("agreedCents");
    expect(open).toHaveBeenCalledWith("https://venmo.com/ace-v?txn=pay&amount=5&note=Card+purchase", "_blank", "noopener,noreferrer");
    expect(where()).toBe("/u/ace/sale?view=paid");
    expect(navType()).toBe("PUSH");
    expect(screen.getByRole("heading", { name: "Paid $5" })).toBeTruthy();
    expect(screen.getByText("Sending to the seller…")).toBeTruthy();
  });

  it("sends only the cards' share of a changed total", () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    fireEvent.click(screen.getByRole("button", { name: "Change total" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New total" }), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Use $3" }));
    fireEvent.click(screen.getByRole("button", { name: "Pay $3" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Paid cash" }));
    expect(state.record).toHaveBeenCalledWith(expect.objectContaining({ method: "cash", expectedListCents: 500, agreedCents: 300 }));
  });

  it("records nothing for a stack of only Extra rows, and opens no window for cash", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderPage("/u/ace/sale?amt=5");
    fireEvent.click(screen.getByRole("button", { name: "Pay $5" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Paid cash" }));
    expect(state.record).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Paid $5" })).toBeTruthy();
  });

  it("shows the answer once record lands", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    state.record.mockResolvedValue({ state: "pending", orderNo: "ABC123" });
    state.answers["inPersonSales:cartStatus"] = "pending";
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    payFlow("Paid cash")();
    await act(async () => {});
    expect(screen.getByText("Show the seller this screen")).toBeTruthy();
  });

  it("sends the buyer back to the stack when prices changed", async () => {
    state.record.mockResolvedValue({ state: "refused", reason: "prices_changed" });
    renderPage(`/u/ace/sale?sku=${TOKEN}`);
    payFlow("Paid cash")();
    await act(async () => {});
    expect(screen.getByText("Prices changed, check your stack")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to the stack" }));
    expect(where()).toBe("/u/ace/sale");
    expect(screen.getByRole("heading", { name: "Your stack" })).toBeTruthy();
  });
});

describe("the receipt view", () => {
  const receipt = {
    method: "cash",
    cents: 3500,
    lines: [{ key: TOKEN, label: "Ken Griffey Jr. #38", detail: "1989 Upper Deck", quantity: 2, cents: 3500 }],
    answer: "paid",
  };
  const store = (r: unknown) =>
    localStorage.setItem(
      stackStorageKey("ace"),
      JSON.stringify({
        cartId: "c".repeat(22),
        changedCents: null,
        receipt: r,
        rows: [{ kind: "sticker", token: TOKEN, quantity: 2, addedAt: 1 }],
      }),
    );

  it("is restored from storage on a refresh", () => {
    store(receipt);
    state.answers["inPersonSales:cartStatus"] = "paid";
    renderPage("/u/ace/sale?view=paid");
    expect(screen.getByRole("heading", { name: "Paid $35" })).toBeTruthy();
    expect(screen.getByText("Ken Griffey Jr. #38")).toBeTruthy();
    expect(screen.getByText("The seller has it")).toBeTruthy();
  });

  it("says when the seller never confirmed it", () => {
    store({ ...receipt, answer: "pending" });
    state.answers["inPersonSales:cartStatus"] = "gone";
    renderPage("/u/ace/sale?view=paid");
    expect(screen.getByText("The seller didn't confirm this in time")).toBeTruthy();
  });

  it("falls back to the stack when no receipt is stored", () => {
    renderPage("/u/ace/sale?view=paid");
    expect(where()).toBe("/u/ace/sale");
    expect(screen.getByRole("heading", { name: "Your stack" })).toBeTruthy();
  });

  it("starts a new stack: rows, cart, total and receipt clear and the view returns to the stack", () => {
    store(receipt);
    state.answers["inPersonSales:cartStatus"] = "paid";
    renderPage("/u/ace/sale?view=paid");
    fireEvent.click(screen.getByRole("button", { name: "Start a new stack" }));
    expect(where()).toBe("/u/ace/sale");
    expect(screen.getByText("Nothing in the stack yet.")).toBeTruthy();
    const kept = JSON.parse(localStorage.getItem(stackStorageKey("ace"))!);
    expect(kept.rows).toEqual([]);
    expect(kept.receipt).toBeNull();
    expect(kept.cartId).not.toBe("c".repeat(22));
  });
});

describe("the page itself", () => {
  it("still says Profile not found for a name with no profile", () => {
    state.answers["publicProfile:getPublicProfileByUsername"] = null;
    renderPage("/u/ghost/sale");
    expect(screen.getByRole("heading", { name: "Profile not found" })).toBeTruthy();
  });

  it("keeps the seller's own name on the header band", () => {
    renderPage("/u/ace/sale");
    expect(screen.getByText("Ace Cards")).toBeTruthy();
  });
});
