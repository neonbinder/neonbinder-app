/**
 * NEO-988 — "Auto crop" in a copy line's live photo box (`CopyPhotosField`).
 * One press starts a crop of every side with a photo and leaves the box
 * usable; each side's outcome arrives in the photos' `pending`, and the status
 * line says it: cropped (with Undo), or that side's own reason. A crop is
 * followed by its row's id: landed only once that id is a side's live photo.
 * A store that can't auto crop (the demo) never shows the button.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import CopyPhotosField from "./CopyPhotosField";
import PublicCollectionDemo from "./PublicCollectionDemo";
import { TakeDownDeclined } from "@/lib/marketplace/take-down";
import { initialCollectionState } from "./store";
import type { AutoCropEdit, CopyPhotosExtension } from "./data/store";
import type { Copy, CopyPhotos, PhotoUrls } from "./data/types";
import type { PendingPhotoEdit } from "@/lib/photo-edit/geometry";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({}));

const COPY = { id: "copy_1", cardId: "card_1", variantId: "variant_1", quantity: 1 } as unknown as Copy;
/** A saved photo, named by its row id: a landed crop's is its edit's id. */
const photo = (id: string, pending?: PendingPhotoEdit): PhotoUrls => ({
  imageUrl: `https://x/${id}`,
  thumbUrl: `https://x/${id}-thumb`,
  photoId: id,
  ...(pending ? { pending } : {}),
});
const rendering = (photoId: string): PendingPhotoEdit => ({
  status: "rendering",
  edit: { turns: 0, crop: null },
  auto: true,
  photoId,
});
const failed = (photoId: string, error: string): PendingPhotoEdit => ({ ...rendering(photoId), status: "failed", error });

const BOTH: CopyPhotos = { front: photo("front"), back: photo("back") };
const EDITS: AutoCropEdit[] = [
  { side: "front", photoId: "edit_front" },
  { side: "back", photoId: "edit_back" },
];

function extWith(over: Partial<CopyPhotosExtension> = {}) {
  const ext: CopyPhotosExtension = {
    usePhotos: () => undefined,
    addPhoto: vi.fn(async () => undefined),
    removePhoto: vi.fn(async () => undefined),
    swapPhotos: vi.fn(async () => undefined),
    useCardImages: () => undefined,
    useSuggestion: () => null,
    suggestPhotos: vi.fn(async () => undefined),
    autoCropPhotos: vi.fn(async () => EDITS),
    undoPhotoEdit: vi.fn(async () => undefined),
    ...over,
  };
  return ext;
}

function renderBox(photos: CopyPhotos | undefined, ext: CopyPhotosExtension) {
  const field = (now: CopyPhotos | undefined) => (
    <MemoryRouter>
      <CopyPhotosField copy={COPY} line="Raw, Mint" photos={now} ext={ext} />
    </MemoryRouter>
  );
  const view = render(field(photos));
  const box = screen.getByRole("region", { name: /Photos/ });
  return {
    box,
    show: (next: CopyPhotos | undefined) => act(async () => view.rerender(field(next))),
    status: () => within(box).getByRole("status").textContent,
    button: () => within(box).getByRole("button", { name: "Auto crop" }),
    undo: () => within(box).queryByRole("button", { name: "Undo" }),
  };
}
const press = (button: HTMLElement) => act(async () => fireEvent.click(button));

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("when Auto crop shows", () => {
  it("sits between Swap front and back and Suggest for the catalog", () => {
    const { box } = renderBox(BOTH, extWith());
    const names = within(box)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names.slice(names.indexOf("Swap front and back"))).toEqual([
      "Swap front and back",
      "Auto crop",
      "Suggest for the catalog",
    ]);
  });

  it("shows for a private card's copy too, but not without a photo or a store that can", () => {
    renderBox(undefined, extWith());
    expect(screen.queryByRole("button", { name: "Auto crop" })).toBeNull();
    cleanup();
    renderBox(BOTH, extWith({ autoCropPhotos: undefined }));
    expect(screen.queryByRole("button", { name: "Auto crop" })).toBeNull();
  });

  it("the demo has no button", () => {
    const stack = initialCollectionState().copies.find((c) => c.quantity === 3)!;
    URL.createObjectURL = vi.fn(() => "blob:demo");
    URL.revokeObjectURL = vi.fn();
    render(
      <Theme>
        <MemoryRouter initialEntries={[`/binder-tracking?demo=on&tab=cards&detail=${stack.cardId}`]}>
          <PublicCollectionDemo onExit={vi.fn()} keepParams={{ demo: "on" }} />
        </MemoryRouter>
      </Theme>,
    );
    const drawer = screen.getByRole("dialog");
    fireEvent.click(drawer.querySelector<HTMLButtonElement>(`[data-copy-edit="${stack.id}"]`)!);
    const box = within(drawer).getByRole("region", { name: /^Photos of / });
    fireEvent.change(drawer.querySelector<HTMLInputElement>(`[data-copy-photo-input="front"]`)!, {
      target: { files: [new File(["x"], "card.jpg", { type: "image/jpeg" })] },
    });
    expect(within(box).queryByRole("button", { name: "Auto crop" })).toBeNull();
  });
});

describe("a press", () => {
  it("starts both sides, keeps the box usable, holds Auto crop while they render, then offers Undo for both", async () => {
    const ext = extWith();
    const view = renderBox(BOTH, ext);
    await press(view.button());
    expect(ext.autoCropPhotos).toHaveBeenCalledWith(COPY);
    expect(view.status()).toBe("Cropping the photos…");

    await view.show({ front: photo("front", rendering("edit_front")), back: photo("back", rendering("edit_back")) });
    expect(view.button().getAttribute("aria-disabled")).toBe("true");
    await press(view.button());
    expect(ext.autoCropPhotos).toHaveBeenCalledTimes(1);
    // The box is not locked: the other buttons still work.
    expect(within(view.box).getByRole("button", { name: "Replace front" }).getAttribute("aria-disabled")).toBeNull();
    expect(within(view.box).getByRole("button", { name: "Swap front and back" }).getAttribute("aria-disabled")).toBeNull();
    expect(within(view.box).getAllByText("Touching it up…")).toHaveLength(2);
    expect(view.undo()).toBeNull();

    await view.show({ front: photo("edit_front"), back: photo("back", rendering("edit_back")) });
    await waitFor(() => expect(view.status()).toBe("Front photo cropped. Still cropping the back photo…"));
    expect(view.button().getAttribute("aria-disabled")).toBe("true");

    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    await waitFor(() => expect(view.status()).toBe("Front and back photos cropped."));
    expect(view.button().getAttribute("aria-disabled")).toBeNull();

    await press(view.undo()!);
    expect((ext.undoPhotoEdit as ReturnType<typeof vi.fn>).mock.calls).toEqual([
      [COPY, "edit_front"],
      [COPY, "edit_back"],
    ]);
    expect(view.status()).toBe("Front and back photos are back.");
    expect(view.undo()).toBeNull();
  });

  it("one side: says that side, and Undo takes it back", async () => {
    const ext = extWith({ autoCropPhotos: vi.fn(async () => [EDITS[1]]) });
    const view = renderBox({ back: photo("back") }, ext);
    await press(view.button());
    expect(view.status()).toBe("Cropping the photo…");
    await view.show({ back: photo("back", rendering("edit_back")) });
    await view.show({ back: photo("edit_back") });
    await waitFor(() => expect(view.status()).toBe("Back photo cropped."));
    await press(view.undo()!);
    expect(view.status()).toBe("Back photo is back.");
  });

  it("a crop that landed before the photos showed it pending still says so", async () => {
    const view = renderBox({ front: photo("front") }, extWith({ autoCropPhotos: vi.fn(async () => [EDITS[0]]) }));
    await press(view.button());
    await view.show({ front: photo("edit_front") });
    await waitFor(() => expect(view.status()).toBe("Front photo cropped."));
  });

  it("a failed side says its own reason, with no Try again wording and no Undo; pressing again retries", async () => {
    const ext = extWith();
    const view = renderBox(BOTH, ext);
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")), back: photo("back", rendering("edit_back")) });
    await view.show({
      front: photo("front", failed("edit_front", "This photo is already cropped.")),
      back: photo("back", failed("edit_back", "We couldn't find the card's edges. You can crop it by hand.")),
    });
    await waitFor(() =>
      expect(view.status()).toBe(
        "Front: This photo is already cropped.Back: We couldn't find the card's edges. You can crop it by hand.",
      ),
    );
    expect(view.status()).not.toContain("didn’t save");
    expect(within(view.box).getAllByText("Not cropped")).toHaveLength(2);
    expect(view.undo()).toBeNull();
    expect(view.button().getAttribute("aria-disabled")).toBeNull();
    await press(view.button());
    expect(ext.autoCropPhotos).toHaveBeenCalledTimes(2);
  });

  it("one side cropped, the other not: both said, Undo only for the cropped one", async () => {
    const ext = extWith();
    const view = renderBox(BOTH, ext);
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")), back: photo("back", rendering("edit_back")) });
    await view.show({ front: photo("edit_front"), back: photo("back", failed("edit_back", "This photo is already cropped.")) });
    await waitFor(() => expect(view.status()).toBe("Front photo cropped.Back: This photo is already cropped."));
    await press(view.undo()!);
    expect((ext.undoPhotoEdit as ReturnType<typeof vi.fn>).mock.calls).toEqual([[COPY, "edit_front"]]);
  });

  it("a single photo swapped mid-crop lands on its new side: words, Undo and focus say that side", async () => {
    const ext = extWith({ autoCropPhotos: vi.fn(async () => [EDITS[0]]) });
    const view = renderBox({ front: photo("front") }, ext);
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")) });
    await view.show({ back: photo("front", rendering("edit_front")) });
    expect(view.status()).toBe("Cropping the photo…");
    await view.show({ back: photo("edit_front") });
    await waitFor(() => expect(view.status()).toBe("Back photo cropped."));
    await press(view.undo()!);
    expect((ext.undoPhotoEdit as ReturnType<typeof vi.fn>).mock.calls).toEqual([[COPY, "edit_front"]]);
    expect(view.status()).toBe("Back photo is back.");
    expect(document.activeElement?.textContent).toBe("Replace back");
  });

  it("a refusal is said in the alert, and nothing is followed", async () => {
    const view = renderBox(
      BOTH,
      extWith({
        autoCropPhotos: vi.fn(async () => {
          throw Object.assign(new Error("x"), { data: { message: "Hang tight." } });
        }),
      }),
    );
    await press(view.button());
    await waitFor(() => expect(within(view.box).getByRole("alert").textContent).toBe("Hang tight."));
    expect(view.status()).toBe("");
    expect(view.button().getAttribute("aria-disabled")).toBeNull();
  });
});

describe("a crop is landed only when its row is a side's live photo", () => {
  /** Both sides pressed, both showing as rendering. */
  async function cooking(ext = extWith()) {
    const view = renderBox(BOTH, ext);
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")), back: photo("back", rendering("edit_back")) });
    return view;
  }
  const calls = (ext: CopyPhotosExtension) => (ext.undoPhotoEdit as ReturnType<typeof vi.fn>).mock.calls;

  it("the photos not yet showing the press: still waiting", async () => {
    const view = renderBox(BOTH, extWith());
    await press(view.button());
    await view.show({ ...BOTH });
    expect(view.status()).toBe("Cropping the photos…");
    expect(view.button().getAttribute("aria-disabled")).toBe("true");
  });

  it("removed mid-crop: no cropped words, no Undo, and the button is freed", async () => {
    const view = renderBox({ front: photo("front"), back: photo("back") }, extWith({ autoCropPhotos: vi.fn(async () => [EDITS[0]]) }));
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")), back: photo("back") });
    await view.show({ back: photo("back") });
    expect(view.status()).not.toContain("cropped");
    expect(view.undo()).toBeNull();
    expect(view.button().getAttribute("aria-disabled")).toBeNull();
  });

  it.each([
    ["replaced by a new photo", "other"],
    ["dismissed or superseded, the old photo still there", "front"],
  ])("%s: not a landing", async (_what, id) => {
    const view = renderBox({ front: photo("front") }, extWith({ autoCropPhotos: vi.fn(async () => [EDITS[0]]) }));
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")) });
    await view.show({ front: photo(id) });
    expect(view.status()).not.toContain("cropped");
    expect(view.undo()).toBeNull();
    expect(view.button().getAttribute("aria-disabled")).toBeNull();
  });

  it("one side lands and is then replaced while the other cooks: only the other is said and undone", async () => {
    const ext = extWith();
    const view = await cooking(ext);
    await view.show({ front: photo("edit_front"), back: photo("back", rendering("edit_back")) });
    expect(view.undo()).not.toBeNull();
    // Replaced somewhere other than this box (the viewer, another tab): its Undo goes with it.
    await view.show({ front: photo("new_front"), back: photo("back", rendering("edit_back")) });
    expect(view.undo()).toBeNull();
    await view.show({ front: photo("new_front"), back: photo("edit_back") });
    await waitFor(() => expect(view.status()).toBe("Back photo cropped."));
    await press(view.undo()!);
    expect(calls(ext)).toEqual([[COPY, "edit_back"]]);
  });

  it("a crop that settles during another write is said after it, keeping that write's words", async () => {
    let swapped!: () => void;
    const ext = extWith({ swapPhotos: vi.fn(() => new Promise<void>((resolve) => (swapped = resolve))) });
    const view = await cooking(ext);
    await press(within(view.box).getByRole("button", { name: "Swap front and back" }));
    // Swapped, and the front's crop (now on the back) lands before the write answers.
    await view.show({ front: photo("back", rendering("edit_back")), back: photo("edit_front") });
    expect(view.status()).toBe("Swapping the photos…");
    await act(async () => swapped());
    await waitFor(() =>
      expect(view.status()).toBe("Front and back swapped. Back photo cropped. Still cropping the front photo…"),
    );
    await press(view.undo()!);
    expect(calls(ext)).toEqual([[COPY, "edit_front"]]);
  });

  it("an Undo that fails on the second side says which came back and keeps Undo for the other", async () => {
    let fail = true;
    const undoPhotoEdit = vi.fn(async (_copy: Copy, id: string) => {
      if (id === "edit_back" && fail) {
        fail = false;
        throw Object.assign(new Error("x"), { data: { message: "Not just now." } });
      }
    });
    const view = await cooking(extWith({ undoPhotoEdit }));
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    await press(view.undo()!);
    await waitFor(() => expect(view.status()).toBe("Front photo is back. The back photo is still cropped."));
    expect(within(view.box).getByRole("alert").textContent).toBe("Not just now.");
    await view.show({ front: photo("front"), back: photo("edit_back") });
    await press(view.undo()!);
    expect(undoPhotoEdit.mock.calls.map((c) => c[1])).toEqual(["edit_front", "edit_back", "edit_back"]);
    expect(view.status()).toBe("Back photo is back.");
    expect(view.undo()).toBeNull();
  });

  it("an Undo that fails on the first side says why, never that a photo is back", async () => {
    const view = await cooking(
      extWith({
        undoPhotoEdit: vi.fn(async () => {
          throw Object.assign(new Error("x"), { data: { message: "Not just now." } });
        }),
      }),
    );
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    await press(view.undo()!);
    await waitFor(() => expect(within(view.box).getByRole("alert").textContent).toBe("Not just now."));
    expect(view.status()).not.toContain("is back");
  });

  it("Undo gone after a Swap stays gone when one photo is then replaced", async () => {
    const view = await cooking();
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    expect(view.undo()).not.toBeNull();
    await press(within(view.box).getByRole("button", { name: "Swap front and back" }));
    expect(view.undo()).toBeNull();
    await view.show({ front: photo("edit_back"), back: photo("edit_front") });
    await view.show({ front: photo("new_front"), back: photo("edit_front") });
    expect(view.status()).toBe("Front and back swapped.");
    expect(view.undo()).toBeNull();
  });

  it("a failure that settles during a swap: the swap's words are kept, then the reason", async () => {
    let swapped!: () => void;
    const view = renderBox(
      BOTH,
      extWith({
        autoCropPhotos: vi.fn(async () => [EDITS[0]]),
        swapPhotos: vi.fn(() => new Promise<void>((resolve) => (swapped = resolve))),
      }),
    );
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")), back: photo("back") });
    await press(within(view.box).getByRole("button", { name: "Swap front and back" }));
    await view.show({ front: photo("back"), back: photo("front", failed("edit_front", "No edges.")) });
    await act(async () => swapped());
    await waitFor(() => expect(view.status()).toBe("Front and back swapped.Back: No edges."));
  });

  it("a crop that lands during a declined write replaces the words put back, never follows them", async () => {
    let decline!: () => void;
    const ext = extWith({
      swapPhotos: vi.fn(() => new Promise<void>((_resolve, reject) => (decline = () => reject(new TakeDownDeclined())))),
    });
    const view = await cooking(ext);
    await view.show({ front: photo("edit_front"), back: photo("back", rendering("edit_back")) });
    await waitFor(() => expect(view.status()).toBe("Front photo cropped. Still cropping the back photo…"));
    await press(within(view.box).getByRole("button", { name: "Swap front and back" }));
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    await act(async () => decline());
    await waitFor(() => expect(view.status()).toBe("Front and back photos cropped."));
  });

  it("after a declined write, a crop that lands during the next one follows its words again", async () => {
    let swapped!: () => void;
    const swapPhotos = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new TakeDownDeclined())
      .mockImplementation(() => new Promise<void>((resolve) => (swapped = resolve)));
    const view = await cooking(extWith({ swapPhotos }));
    await view.show({ front: photo("edit_front"), back: photo("back", rendering("edit_back")) });
    const swap = () => press(within(view.box).getByRole("button", { name: "Swap front and back" }));
    await swap();
    await swap();
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    await act(async () => swapped());
    await waitFor(() => expect(view.status()).toBe("Front and back swapped. Front and back photos cropped."));
  });

  it.each([
    ["front", "Replace front", { front: photo("new_front"), back: photo("new_back") }],
    ["removed front", "Add front", { back: photo("new_back") }],
  ])("a focused Undo taken back (%s) leaves the keyboard on %s", async (_what, name, next) => {
    const view = await cooking();
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    view.undo()!.focus();
    await view.show(next);
    expect(view.undo()).toBeNull();
    expect(document.activeElement).toBe(within(view.box).getByRole("button", { name }));
  });

  it("an Undo that stays keeps the keyboard, and one that goes unfocused moves nothing", async () => {
    const view = await cooking();
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    const undo = view.undo()!;
    undo.focus();
    await view.show({ front: photo("new_front"), back: photo("edit_back") });
    expect(document.activeElement).toBe(undo);
    view.button().focus();
    await view.show({ front: photo("new_front"), back: photo("new_back") });
    expect(view.undo()).toBeNull();
    expect(document.activeElement).toBe(view.button());
  });

  it("while a hand edit renders the held button says so, not that it is cropping", () => {
    const hand: PendingPhotoEdit = { status: "rendering", edit: { turns: 1, crop: null }, photoId: "hand" };
    const view = renderBox({ front: photo("front", hand) }, extWith());
    expect(view.button().getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(view.button().getAttribute("aria-describedby")!)?.textContent).toBe(
      "Still touching it up.",
    );
  });

  it("while a side renders the held button says why, also in a form opened again", async () => {
    const view = await cooking();
    const reason = () => document.getElementById(view.button().getAttribute("aria-describedby") ?? "")?.textContent;
    expect(reason()).toBe("Still cropping.");
    await view.show({ front: photo("edit_front"), back: photo("edit_back") });
    await waitFor(() => expect(view.button().getAttribute("aria-describedby")).toBeNull());
    cleanup();

    const again = renderBox({ front: photo("front", rendering("edit_front")) }, extWith());
    expect(again.button().getAttribute("aria-disabled")).toBe("true");
    expect(again.button().getAttribute("aria-describedby")).not.toBeNull();
    expect(within(again.box).getByText("Still cropping.").className).toBe("sr-only");
  });
});
