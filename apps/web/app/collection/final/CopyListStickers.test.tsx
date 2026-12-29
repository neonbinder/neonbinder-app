import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { printPriceStickers } from "@/lib/print/price-sticker-html";
import { CopyList } from "./CardDetail";
import { CollectionStoreContext } from "./data/store";
import { REAL_CAPABILITIES, type Copy } from "./data/types";
import { stubListing } from "./inventory/listing/stubListing";

/**
 * NEO-831 — a box line in the card panel prints its own sticker; a binder line never does.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("@/lib/print/price-sticker-html", () => ({ printPriceStickers: vi.fn(async () => {}) }));
const mint = vi.fn();
vi.mock("convex/react", () => ({ useMutation: () => mint }));

const line = (id: string, homeKind: "box" | "binder", quantity: number): Copy => ({
  id,
  cardId: "c-1",
  homeId: `${homeKind}-1`,
  homeKind,
  upForTrade: false,
  quantity,
});

const STICKER = { cardNumber: "38", caption: "#38 Griffey" };

function show(copies: Copy[], names: string[], sticker: typeof STICKER | undefined, listing = true) {
  const store = { kind: "convex", capabilities: REAL_CAPABILITIES, listing: stubListing({}) } as never;
  const list = (
    <CopyList name="#38 Ken Griffey Jr." copies={copies} names={names} sticker={sticker} onRemove={() => {}} />
  );
  return render(
    <Theme>
      <MemoryRouter>
        {listing ? <CollectionStoreContext.Provider value={store}>{list}</CollectionStoreContext.Provider> : list}
      </MemoryRouter>
    </Theme>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Print price sticker on a card's copies", () => {
  it("is on a box line, named for the card and the line, and never on a binder line", () => {
    show([line("a", "box", 1), line("b", "binder", 1), line("c", "box", 3)], ["Raw, Mint", "Raw, Near Mint", "Raw ×3"], STICKER);
    expect(screen.getByRole("button", { name: "Print price sticker, #38 Ken Griffey Jr., Raw, Mint" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Print price stickers, #38 Ken Griffey Jr., Raw ×3" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Print price sticker/ })).toHaveLength(2);
  });

  it("is not there in the demo, or for a panel that gave no sticker", () => {
    show([line("a", "box", 1)], ["Raw"], STICKER, false);
    expect(screen.queryByRole("button", { name: /^Print price sticker/ })).toBeNull();
    cleanup();
    show([line("a", "box", 1)], ["Raw"], undefined);
    expect(screen.queryByRole("button", { name: /^Print price sticker/ })).toBeNull();
  });

  it("opens the dialog for that line and prints one sticker per copy on it", async () => {
    mint.mockResolvedValue({
      username: "slugger",
      stickers: [{ copyId: "c", token: "tok-1", dollars: 12, caption: "#38 Griffey", quantity: 3, label: "raw" }],
    });
    show([line("c", "box", 3)], ["Raw ×3"], STICKER);
    fireEvent.click(screen.getByRole("button", { name: "Print price stickers, #38 Ken Griffey Jr., Raw ×3" }));
    const dialog = await screen.findByRole("dialog", { name: "Print price stickers" });
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("3 stickers to print"));
    expect(mint).toHaveBeenCalledWith({ copyIds: ["c"] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printPriceStickers).mock.calls[0][0]).toHaveLength(3);
  });
});
