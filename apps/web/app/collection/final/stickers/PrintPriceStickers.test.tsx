import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import { printPriceStickers } from "@/lib/print/price-sticker-html";
import { CollectionStoreContext } from "../data/store";
import { REAL_CAPABILITIES } from "../data/types";
import { stubListing } from "../inventory/listing/stubListing";
import PrintPriceStickers, { STICKERS_NOT_PRINTED, STICKERS_NOT_READY } from "./PrintPriceStickers";
import type { MintResult, StickerCopy } from "./stickerPlan";

/**
 * NEO-831 — "Print price stickers": the button, the dialog, and what it hands the printer.
 */
vi.mock("@/lib/print/price-sticker-html", () => ({ printPriceStickers: vi.fn(async () => {}) }));
const mint = vi.fn<(args: { copyIds: string[]; applyMinimum?: boolean }) => Promise<MintResult>>();
vi.mock("convex/react", () => ({ useMutation: () => mint }));

// Handed over out of number order (NEO-1074): #12 prints before #38.
const copies: StickerCopy[] = [
  { copyId: "c1", quantity: 2, cardNumber: "38", caption: "#38 Griffey" },
  { copyId: "c2", quantity: 1, cardNumber: "12", caption: "#12 Jones" },
];
type Answer = MintResult["stickers"][number];
// The server's caption defaults to the host's name for the card; a test passes its own to say the two differ.
const ok = (copyId: string, token: string, dollars: number, caption = copies.find((c) => c.copyId === copyId)?.caption ?? "") =>
  ({ copyId, token, dollars, caption, quantity: 1, label: "raw" as const }) as Answer;
const no = (copyId: string, refusal: string) => ({ copyId, refusal }) as Answer;

function show(props: Partial<React.ComponentProps<typeof PrintPriceStickers>> = {}, withListing = true) {
  const store = { kind: "convex", capabilities: REAL_CAPABILITIES, listing: stubListing({}) } as never;
  const body = (
    <>
      <button type="button">Before</button>
      <PrintPriceStickers copies={copies} {...props} />
    </>
  );
  return render(
    <Theme>
      <MemoryRouter>
        {withListing ? <CollectionStoreContext.Provider value={store}>{body}</CollectionStoreContext.Provider> : body}
      </MemoryRouter>
    </Theme>,
  );
}

const opener = () => screen.getByRole("button", { name: "Print price stickers" });
const open = async () => {
  fireEvent.click(opener());
  return screen.findByRole("dialog", { name: "Print price stickers" });
};

beforeEach(() => {
  mint.mockResolvedValue({ username: "slugger", stickers: [ok("c1", "tok-1", 38), ok("c2", "tok-2", 3)] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the control", () => {
  it("is left out of the demo (a store that lists nowhere) and with nothing to print", () => {
    show({}, false);
    expect(screen.queryByRole("button", { name: "Print price stickers" })).toBeNull();
    cleanup();
    show({ copies: [] });
    expect(screen.queryByRole("button", { name: "Print price stickers" })).toBeNull();
  });

  it("names a line's button for the line", () => {
    show({ label: "Print price sticker", nameFor: "Ken Griffey Jr., Raw, Mint" });
    expect(screen.getByRole("button", { name: "Print price sticker, Ken Griffey Jr., Raw, Mint" })).toBeTruthy();
  });
});

describe("the dialog", () => {
  it("asks for every copy as it opens, counts one sticker per copy, and prints with the price in card number order", async () => {
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("3 stickers to print"));
    expect(mint).toHaveBeenCalledWith({ copyIds: ["c1", "c2"] });
    expect((within(dialog).getByRole("checkbox", { name: "Print the price" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    const pages = vi.mocked(printPriceStickers).mock.calls[0][0];
    expect(pages.map((p) => [p.caption, p.dollars])).toEqual([
      ["#12 Jones", 3],
      ["#38 Griffey", 38],
      ["#38 Griffey", 38],
    ]);
    expect(pages[0].url).toContain("neonbinder.io/s/");
    expect(pages[0].url).toContain("tok-2");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("prints with no price when Print the price is off", async () => {
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("3 stickers to print"));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Print the price" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printPriceStickers).mock.calls[0][0].every((p) => !("dollars" in p))).toBe(true);
  });

  it("Enter prints from the checkbox, Escape cancels, and focus goes back to the button", async () => {
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("3 stickers to print"));
    const box = within(dialog).getByRole("checkbox", { name: "Print the price" });
    box.focus();
    // Enter prints here and goes no further: whatever sits behind the dialog never sees it.
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    fireEvent.keyDown(box, { key: "Enter" });
    document.removeEventListener("keydown", behind);
    expect(behind).not.toHaveBeenCalled();
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(opener());

    vi.clearAllMocks();
    const again = await open();
    fireEvent.keyDown(again, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(printPriceStickers).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener());
  });

  it("Cancel closes without printing", async () => {
    show();
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(printPriceStickers).not.toHaveBeenCalled();
  });

  it("prints the rest and says what was left out and why", async () => {
    mint.mockResolvedValue({
      username: "slugger",
      stickers: [ok("c1", "tok-1", 38), no("c2", "no_price")],
    });
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("2 stickers to print"));
    expect(within(dialog).getByRole("heading", { name: "Left out" })).toBeTruthy();
    expect(within(dialog).getByText("No price yet: #12 Jones")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printPriceStickers).mock.calls[0][0]).toHaveLength(2);
  });

  it("a batch print asks the server to hold cards to the minimum, and says nothing about one left out under it (NEO-1074)", async () => {
    mint.mockResolvedValue({
      username: "slugger",
      stickers: [ok("c1", "tok-1", 38), no("c2", "under_minimum")],
    });
    show({ applyMinimum: true });
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("2 stickers to print"));
    expect(mint).toHaveBeenCalledWith({ copyIds: ["c1", "c2"], applyMinimum: true });
    expect(within(dialog).queryByRole("heading", { name: "Left out" })).toBeNull();
    expect(within(dialog).queryByText(/minimum|#12 Jones/)).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printPriceStickers).mock.calls[0][0].map((p) => p.caption)).toEqual(["#38 Griffey", "#38 Griffey"]);
  });

  it("with a card under the minimum and one with no price, lists only the no-price one (NEO-1074)", async () => {
    mint.mockResolvedValue({ username: "slugger", stickers: [no("c1", "under_minimum"), no("c2", "no_price")] });
    show({ applyMinimum: true });
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("No stickers to print"));
    const left = within(dialog).getByRole("region", { name: "Left out" });
    expect(within(left).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["No price yet: #12 Jones"]);
  });

  it("with every card under the minimum, says there is nothing to print and prints nothing (NEO-1074)", async () => {
    mint.mockResolvedValue({ username: "slugger", stickers: [no("c1", "under_minimum"), no("c2", "under_minimum")] });
    show({ applyMinimum: true });
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("No stickers to print"));
    expect(within(dialog).queryByRole("region", { name: "Left out" })).toBeNull();
    const print = within(dialog).getByRole("button", { name: "Print" });
    expect(print.getAttribute("aria-disabled")).toBe("true");
    await expectAccessibleInBothModes(dialog, { label: "price stickers dialog, nothing to print" });
    fireEvent.click(print);
    expect(printPriceStickers).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("a single print sends no minimum", async () => {
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("3 stickers to print"));
    expect(mint.mock.calls[0][0]).toEqual({ copyIds: ["c1", "c2"] });
  });

  it("prints the caption the server answered (a dealer's own), not the host's name for the card", async () => {
    mint.mockResolvedValue({ username: "slugger", stickers: [ok("c1", "tok-1", 38, "Gold /50"), ok("c2", "tok-2", 3)] });
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("3 stickers to print"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printPriceStickers).mock.calls[0][0].map((p) => p.caption)).toEqual([
      "#12 Jones",
      "Gold /50",
      "Gold /50",
    ]);
  });

  it("leaves a card whose caption is over 20 out, like one with no price, and prints the rest", async () => {
    mint.mockResolvedValue({ username: "slugger", stickers: [ok("c1", "tok-1", 38), no("c2", "caption_too_long")] });
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("2 stickers to print"));
    expect(within(dialog).getByText("Caption too long. Shorten it on the card: #12 Jones")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printPriceStickers).mock.calls[0][0]).toHaveLength(2);
  });

  it("says a slab with no cert needs one", async () => {
    mint.mockResolvedValue({
      username: "slugger",
      stickers: [ok("c1", "tok-1", 38), no("c2", "no_cert")],
    });
    show();
    const dialog = await open();
    expect(await within(dialog).findByText("Add the cert number to print a sticker: #12 Jones")).toBeTruthy();
  });

  it("with no public profile links to it, and Print stays aria-disabled", async () => {
    mint.mockResolvedValue({
      username: null,
      stickers: copies.map((c) => no(c.copyId, "no_profile")),
    });
    show();
    const dialog = await open();
    const link = await within(dialog).findByRole("link", { name: "Set up your public profile to print stickers" });
    expect(link.getAttribute("href")).toBe("/profile/public");
    const print = within(dialog).getByRole("button", { name: "Print" });
    expect(print.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(print);
    expect(printPriceStickers).not.toHaveBeenCalled();
  });

  it("holds Print while the stickers are getting ready", async () => {
    mint.mockReturnValue(new Promise(() => {}));
    show();
    const dialog = await open();
    expect(within(dialog).getByRole("status").textContent).toBe("Getting your stickers ready…");
    expect(within(dialog).getByRole("button", { name: "Print" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("says so when the stickers could not be made, and when the print fails", async () => {
    mint.mockRejectedValueOnce(new Error("down"));
    show();
    let dialog = await open();
    expect((await within(dialog).findByRole("alert")).textContent).toBe(STICKERS_NOT_READY);
    expect(within(dialog).getByRole("button", { name: "Print" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    vi.mocked(printPriceStickers).mockRejectedValueOnce(new Error("no"));
    dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("3 stickers to print"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(STICKERS_NOT_PRINTED);
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it("holds the page behind it inert", async () => {
    show();
    await open();
    expect(screen.getByRole("button", { name: "Before", hidden: true }).closest("[inert]")).not.toBeNull();
  });

  it("passes axe in light and dark, with a card left out", async () => {
    mint.mockResolvedValue({ username: "slugger", stickers: [ok("c1", "tok-1", 38), no("c2", "no_price")] });
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("2 stickers to print"));
    await expectAccessibleInBothModes(dialog, { label: "price stickers dialog" });
  });
});

describe("NEO-1102: what printed, and a button kept while there is nothing", () => {
  const dialogReady = async (status: string) => {
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe(status));
    return dialog;
  };
  const print = async (dialog: HTMLElement) => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };

  it("hands the host the copies that printed, only once the print has gone through", async () => {
    let finish = () => {};
    vi.mocked(printPriceStickers).mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const onPrinted = vi.fn();
    show({ onPrinted });
    const dialog = await dialogReady("3 stickers to print");
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(onPrinted).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onPrinted).toHaveBeenCalledTimes(1);
    expect(onPrinted).toHaveBeenCalledWith([copies[1], copies[0]]);
  });

  it("leaves out of what printed a copy the server refused", async () => {
    mint.mockResolvedValue({ username: "slugger", stickers: [ok("c1", "tok-1", 38), no("c2", "no_price")] });
    const onPrinted = vi.fn();
    show({ onPrinted });
    await print(await dialogReady("2 stickers to print"));
    expect(onPrinted).toHaveBeenCalledWith([copies[0]]);
  });

  it("reports nothing for Cancel or a print that failed", async () => {
    vi.mocked(printPriceStickers).mockRejectedValueOnce(new Error("no printer"));
    const onPrinted = vi.fn();
    show({ onPrinted });
    const dialog = await dialogReady("3 stickers to print");
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(STICKERS_NOT_PRINTED);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onPrinted).not.toHaveBeenCalled();
  });

  it("with keepWhenEmpty, stays in place held and opens nothing", () => {
    show({ copies: [], keepWhenEmpty: true });
    expect(opener().getAttribute("aria-disabled")).toBe("true");
    expect((opener() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(opener());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mint).not.toHaveBeenCalled();
  });

  it("with keepWhenEmpty, is still left out of the demo", () => {
    show({ copies: [], keepWhenEmpty: true }, false);
    expect(screen.queryByRole("button", { name: "Print price stickers" })).toBeNull();
  });

  it("is not held when there is something to print", () => {
    show({ keepWhenEmpty: true });
    expect(opener().getAttribute("aria-disabled")).toBeNull();
  });

  it("tells the host when its dialog opens and closes", async () => {
    const onOpenChange = vi.fn();
    show({ onOpenChange });
    const dialog = await open();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenLastCalledWith(false));
  });
});
