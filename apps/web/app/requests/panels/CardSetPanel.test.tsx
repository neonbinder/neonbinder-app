/**
 * NEO-720 — a card or set request's panel on its thread: Withdraw behind the
 * confirm that says what goes with it.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { name: string; args: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());
/** What `fileAs` throws next, when set (NEO-844: the server refusing for want of a common price). */
const fileAsRefusal = vi.hoisted(() => ({ error: null as unknown }));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never) => answers.get(getFunctionName(ref)),
    useMutation: (ref: never) => async (args: unknown) => {
      calls.push({ name: getFunctionName(ref), args });
      if (getFunctionName(ref) === "collectionRequests:fileAs" && fileAsRefusal.error) throw fileAsRefusal.error;
      return { copies: 2, cards: 1 };
    },
  };
});
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));
vi.mock("@/app/collection/final/data/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/collection/final/data/store")>()),
  writeErrorMessage: () => "Something went wrong.",
}));

import { CollectionStoreContext, type CollectionActions, type CollectionData, type CollectionStoreValue } from "@/app/collection/final/data/store";
import { REAL_CAPABILITIES } from "@/app/collection/final/data/types";
import { PageApiContext, type PageApi } from "@/app/collection/final/pageApi";
import { CardSetPanel } from "./CardSetPanel";

afterEach(cleanup);

beforeEach(() => {
  calls.length = 0;
  fileAsRefusal.error = null;
  answers.clear();
  answers.set("collectionRequests:mine", [
    { _id: "r1", kind: "card", status: "waiting", label: "1996 Contenders #12 Ann Ace", copies: 2, cards: 1 },
    { _id: "r2", kind: "card", status: "waiting", label: "Other", copies: 0, cards: 1 },
  ]);
});

describe("CardSetPanel", () => {
  it("withdraws behind a confirm that counts the copies", async () => {
    render(<CardSetPanel id="r1" />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw 1996 Contenders #12 Ann Ace" }));
    const group = screen.getByRole("group", { name: "Withdraw 1996 Contenders #12 Ann Ace?" });
    expect(within(group).getByText(/Your 2 copies of it go too\. This can.t be undone\./)).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(calls).toEqual([{ name: "collectionRequests:withdraw", args: { requestId: "r1" } }]));
  });

  it.each(["declined", "closed"])("a %s request offers Remove, and says it stays the collector's", (status) => {
    answers.set("collectionRequests:mine", [
      { _id: "r3", kind: "card", status, label: "A card", copies: 1, cards: 1 },
    ]);
    render(<CardSetPanel id="r3" />);
    expect(screen.getByText("It stays in your collection, just for you.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw A card" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove A card" }));
    expect(screen.getByRole("group", { name: "Remove A card?" })).toBeTruthy();
  });

  it("an added card request links to the card in the collection", () => {
    answers.set("collectionRequests:mine", [
      { _id: "r4", kind: "card", status: "added", label: "A card", copies: 1, cards: 0, addedCardId: "card9" },
    ]);
    render(<MemoryRouter><CardSetPanel id="r4" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "See it in your binder" }).getAttribute("href")).toBe("/collection?tab=checklists&card=card9");
    expect(screen.queryByRole("button", { name: /Withdraw|Remove/ })).toBeNull();
  });

  it("an added set request links to the set, with its leftovers still below", () => {
    answers.set("collectionRequests:mine", [
      { _id: "r5", kind: "set", status: "added", label: "A set", copies: 1, cards: 2, privateSetId: "ps1", addedSetId: "set7" },
    ]);
    answers.set("collectionRequests:privateSetCards", []);
    render(<MemoryRouter><CardSetPanel id="r5" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "See it in your binder" }).getAttribute("href")).toBe("/collection?tab=checklists&set=set7");
  });

  it("a waiting or declined request has no See it link, and an added one with no id has nothing at all", () => {
    render(<MemoryRouter><CardSetPanel id="r1" /></MemoryRouter>);
    expect(screen.queryByRole("link")).toBeNull();
    cleanup();
    answers.set("collectionRequests:mine", [{ _id: "r6", kind: "card", status: "added", label: "A card", copies: 0, cards: 0 }]);
    const { container } = render(<MemoryRouter><CardSetPanel id="r6" /></MemoryRouter>);
    expect(container.textContent).toBe("");
  });

  it("keeps its alert mounted and empty, so a refusal is announced when it arrives", () => {
    render(<CardSetPanel id="r1" />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("");
    expect(alert.className).toContain("empty:hidden");
  });

  it("shows nothing for a request that is not in the list", () => {
    const { container } = render(<CardSetPanel id="nope" />);
    expect(container.textContent).toBe("");
  });
});

describe("filing a leftover card that has copies in a box (NEO-844)", () => {
  const REFUSAL = { data: { code: "COMMON_PRICE_NEEDED", message: "Set a common price for this checklist first." } };
  const TITLE = "1986 Topps Traded Base";
  let prices: Record<string, number>;
  let setCommonPrice: ReturnType<typeof vi.fn>;
  let rerender: () => void;

  beforeEach(() => {
    prices = {};
    answers.set("collectionRequests:mine", [
      { _id: "r5", kind: "set", status: "added", label: "A set", copies: 1, cards: 1, privateSetId: "ps1", addedSetId: "set7" },
    ]);
    answers.set("collectionRequests:privateSetCards", [
      { _id: "pc1", variantName: "Base", cardNumber: "20T", player: "Jose Canseco" },
    ]);
    answers.set("collectionRequests:fileCandidates", [
      {
        _id: "c1",
        cardNumber: "20T",
        cardName: "Jose Canseco",
        variant: { _id: "v1", level: "variantType", kind: "base", name: "Base", insert: null },
        set: { _id: "set7", season: "1986", name: "Topps Traded" },
      },
    ]);
    fileAsRefusal.error = REFUSAL;
    setCommonPrice = vi.fn(async (variantId: string, dollars: number | null) => {
      if (dollars !== null) prices = { ...prices, [variantId]: dollars };
      return { undo: async () => {} };
    });
    const pageApi = {
      notify: vi.fn(),
      inform: vi.fn(),
      undoLast: vi.fn(),
      run: vi.fn(),
    } as unknown as PageApi;
    const value = {
      kind: "convex",
      capabilities: REAL_CAPABILITIES,
      data: { useCommonPrices: () => prices } as unknown as CollectionData,
      actions: { setCommonPrice } as unknown as CollectionActions,
    } as CollectionStoreValue;
    const tree = () => (
      <Theme>
        <MemoryRouter>
          <CollectionStoreContext.Provider value={{ ...value }}>
            <PageApiContext.Provider value={pageApi}>
              <CardSetPanel id="r5" />
            </PageApiContext.Provider>
          </CollectionStoreContext.Provider>
        </MemoryRouter>
      </Theme>
    );
    const view = render(tree());
    rerender = () => view.rerender(tree());
  });

  const fileIt = () => screen.getByRole("button", { name: "File it: Base #20T Jose Canseco" });
  const press = async () => {
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "c1" } });
    await act(async () => {
      fireEvent.click(fileIt());
    });
  };

  it("shows the common price choices in place when the server refuses, and moves the keyboard to the first", async () => {
    await press();
    const note = screen.getByRole("group", { name: "Price tag first" });
    expect(within(note).getByText(`Price tag first! ${TITLE} has no common price yet. Set one to put it in a box.`)).toBeTruthy();
    const quick = within(note).getByRole("group", { name: `Quick common prices for ${TITLE}` });
    expect(within(quick).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      `Set the common price for ${TITLE} to 18¢`,
      `Set the common price for ${TITLE} to 25¢`,
      `Set the common price for ${TITLE} to 99¢`,
      `Set the common price for ${TITLE} to $2 ($1.99)`,
      `Set the common price for ${TITLE} to $5 ($4.99)`,
      `Set the common price for ${TITLE} to $10 ($9.99)`,
    ]);
    expect(document.activeElement).toBe(within(quick).getByRole("button", { name: `Set the common price for ${TITLE} to 18¢` }));
    // The refusal is the note, not a second line.
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["", ""]);
    expect(calls.filter((c) => c.name === "collectionRequests:fileAs")).toHaveLength(1);
  });

  it("setting the price does not file; the keyboard returns to File it, which then files", async () => {
    await press();
    const pickIt = screen.getByRole("button", { name: `Set the common price for ${TITLE} to 25¢` });
    pickIt.focus();
    await act(async () => {
      fireEvent.click(pickIt);
    });
    expect(setCommonPrice).toHaveBeenCalledWith("v1", 0.25);
    await act(async () => rerender());
    await waitFor(() => expect(screen.queryByRole("group", { name: "Price tag first" })).toBeNull());
    expect(calls.filter((c) => c.name === "collectionRequests:fileAs")).toHaveLength(1);
    expect(document.activeElement).toBe(fileIt());
    // Filed now that it is priced.
    fileAsRefusal.error = null;
    await act(async () => {
      fireEvent.click(fileIt());
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Filed Base #20T Jose Canseco."));
    expect(calls.filter((c) => c.name === "collectionRequests:fileAs")).toHaveLength(2);
  });

  it("any other refusal keeps its own line and shows no price choices", async () => {
    fileAsRefusal.error = { data: { code: "INVALID", message: "Pick a card from that set." } };
    await press();
    expect(screen.queryByRole("group", { name: "Price tag first" })).toBeNull();
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toContain("Something went wrong.");
  });
});
