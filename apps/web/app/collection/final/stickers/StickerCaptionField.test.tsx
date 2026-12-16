import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { CollectionStoreContext } from "../data/store";
import { REAL_CAPABILITIES, type StickerCaptionView } from "../data/types";
import { stubListing } from "../inventory/listing/stubListing";
import StickerCaptionField, {
  CAPTION_BLUE_NOTE,
  CAPTION_CLEARED,
  CAPTION_EDIT_HINT,
  CAPTION_PINK_NOTE,
  CAPTION_SAVED,
  CAPTION_TOO_LONG_NOT_SAVED,
} from "./StickerCaptionField";

/**
 * NEO-831 — the card panel's "Sticker caption": it shows what the sticker will
 * print, Enter saves, Escape puts the saved caption back, and nothing over 20
 * characters is ever sent.
 */
const save = vi.fn<(cardId: string, caption: string) => Promise<void>>();
let view: StickerCaptionView | null | undefined;

function show(over: { setStickerCaption?: undefined } | object = {}, listing = true) {
  const store = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    listing: stubListing({ useStickerCaption: () => view, setStickerCaption: save, ...over }),
  } as never;
  const body = <StickerCaptionField cardId="card-1" />;
  return render(
    <Theme>{listing ? <CollectionStoreContext.Provider value={store}>{body}</CollectionStoreContext.Provider> : body}</Theme>,
  );
}

const field = () => screen.getByRole("textbox", { name: "Sticker caption" }) as HTMLInputElement;
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const enter = () => fireEvent.keyDown(field(), { key: "Enter" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  view = undefined;
});

describe("Sticker caption on the card panel", () => {
  it("shows the caption the sticker will print, with no note at 15 or fewer characters", () => {
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    show();
    expect(field().value).toBe("#38 Griffey");
    expect(screen.queryByText(CAPTION_BLUE_NOTE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use the card's caption" })).toBeNull();
  });

  it("holds its place, empty and disabled, while the caption loads, so the form under it does not move", () => {
    view = undefined;
    show();
    expect(field().disabled).toBe(true);
    expect(field().value).toBe("");
    expect(screen.queryByRole("button", { name: "Use the card's caption" })).toBeNull();
    cleanup();
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    show();
    expect(field().disabled).toBe(false);
    expect(field().value).toBe("#38 Griffey");
  });

  it("is left out of the demo, for a card with no box copy, and in a store without sticker captions", () => {
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    show({}, false);
    expect(screen.queryByRole("textbox", { name: "Sticker caption" })).toBeNull();
    cleanup();
    view = null;
    show();
    expect(screen.queryByRole("textbox", { name: "Sticker caption" })).toBeNull();
    cleanup();
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    show({ setStickerCaption: undefined });
    expect(screen.queryByRole("textbox", { name: "Sticker caption" })).toBeNull();
    cleanup();
    show({ useStickerCaption: undefined });
    expect(screen.queryByRole("textbox", { name: "Sticker caption" })).toBeNull();
  });

  it("says a 16 to 20 character caption prints smaller, in blue, and a card's own over 20 can't print", () => {
    view = { caption: "Dugout Griffey /25", override: false, level: "check" };
    show();
    expect(screen.getByText(CAPTION_BLUE_NOTE)).toBeTruthy();
    cleanup();
    view = { caption: "Dugout Collection Griffey", override: false, level: "fix" };
    show();
    expect(screen.getAllByText(CAPTION_PINK_NOTE).length).toBeGreaterThan(0);
    expect(field().getAttribute("aria-invalid")).toBe("true");
  });

  it("says the full caption didn't fit for a card's caption of 15 or fewer that the server grades blue", () => {
    view = { caption: "#38 Griffey", override: false, level: "check" };
    show();
    expect(screen.getByText("The full caption didn't fit, so this uses the number and name.")).toBeTruthy();
    expect(screen.queryByText(CAPTION_BLUE_NOTE)).toBeNull();
  });

  it("Enter saves a typed caption, says so, and goes back to following what is saved", async () => {
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    save.mockResolvedValue();
    show();
    type("  Gold   /50 ");
    expect(screen.getByText(CAPTION_EDIT_HINT)).toBeTruthy();
    enter();
    await waitFor(() => expect(save).toHaveBeenCalledWith("card-1", "Gold /50"));
    expect((await screen.findByRole("status")).textContent).toBe(CAPTION_SAVED);
    expect(screen.queryByText(CAPTION_EDIT_HINT)).toBeNull();
  });

  it("refuses over 20 characters with the limit in words, in the field and again on Enter, and never sends it", () => {
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    show();
    type("123456789012345678901");
    expect(screen.getByText("Caption is 21 characters; the limit is 20.")).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    // The over-20 flip is said once by a live region; the note above it is the visible line.
    expect(screen.getByText(CAPTION_PINK_NOTE).getAttribute("aria-live")).toBe("polite");
    enter();
    // A refused Enter is an alert, said at once.
    expect(screen.getByRole("alert").textContent).toBe(CAPTION_TOO_LONG_NOT_SAVED);
    expect(save).not.toHaveBeenCalled();
  });

  it("exactly 20 characters saves, graded blue", async () => {
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    save.mockResolvedValue();
    show();
    type("12345678901234567890");
    expect(screen.getByText(`${CAPTION_BLUE_NOTE} ${CAPTION_EDIT_HINT}`)).toBeTruthy();
    enter();
    await waitFor(() => expect(save).toHaveBeenCalledWith("card-1", "12345678901234567890"));
  });

  it("Escape puts the saved caption back and stops there; a clean field lets Escape through", () => {
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    const outer = vi.fn();
    render(
      <Theme>
        <CollectionStoreContext.Provider
          value={{ kind: "convex", capabilities: REAL_CAPABILITIES, listing: stubListing({ useStickerCaption: () => view, setStickerCaption: save }) } as never}
        >
          <div onKeyDown={outer}>
            <StickerCaptionField cardId="card-1" />
          </div>
        </CollectionStoreContext.Provider>
      </Theme>,
    );
    type("Gold");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field().value).toBe("#38 Griffey");
    expect(outer).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(outer).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it("a blank saved over the dealer's own goes back to the card's caption", async () => {
    view = { caption: "Gold /50", override: true, level: "clean" };
    save.mockResolvedValue();
    show();
    type("   ");
    enter();
    await waitFor(() => expect(save).toHaveBeenCalledWith("card-1", ""));
    expect((await screen.findByRole("status")).textContent).toBe(CAPTION_CLEARED);
  });

  it("Use the card's caption is there only for the dealer's own, and clears it", async () => {
    view = { caption: "Gold /50", override: true, level: "clean" };
    save.mockResolvedValue();
    show();
    fireEvent.click(screen.getByRole("button", { name: "Use the card's caption" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("card-1", ""));
    expect((await screen.findByRole("status")).textContent).toBe(CAPTION_CLEARED);
  });

  it("says why when the server refuses", async () => {
    view = { caption: "#38 Griffey", override: false, level: "clean" };
    save.mockRejectedValue(new Error("Add this card to a box to set its sticker caption."));
    show();
    type("Gold");
    enter();
    expect((await screen.findByRole("alert")).textContent).toBe("Add this card to a box to set its sticker caption.");
    // The draft is kept, so the dealer can fix it.
    expect(field().value).toBe("Gold");
  });
});
