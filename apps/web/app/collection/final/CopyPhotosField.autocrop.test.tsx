/**
 * NEO-988 — "Auto crop" in a copy line's live photo box (`CopyPhotosField`).
 * One press starts a crop of every side with a photo and leaves the box
 * usable; each side's outcome arrives in the photos' `pending`, and the status
 * line says it: cropped (with Undo), or that side's own reason. A store that
 * can't auto crop (the demo) never shows the button.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import CopyPhotosField from "./CopyPhotosField";
import PublicCollectionDemo from "./PublicCollectionDemo";
import { initialCollectionState } from "./store";
import type { AutoCropEdit, CopyPhotosExtension } from "./data/store";
import type { Copy, CopyPhotos, PhotoUrls } from "./data/types";
import type { PendingPhotoEdit } from "@/lib/photo-edit/geometry";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({}));

const COPY = { id: "copy_1", cardId: "card_1", variantId: "variant_1", quantity: 1 } as unknown as Copy;
const photo = (name: string, pending?: PendingPhotoEdit): PhotoUrls => ({
  imageUrl: `https://x/${name}`,
  thumbUrl: `https://x/${name}-thumb`,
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

    await view.show({ front: photo("front2"), back: photo("back", rendering("edit_back")) });
    await waitFor(() => expect(view.status()).toBe("Front photo cropped. Still cropping the back photo…"));
    expect(view.button().getAttribute("aria-disabled")).toBe("true");

    await view.show({ front: photo("front2"), back: photo("back2") });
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
    await view.show({ back: photo("back2") });
    await waitFor(() => expect(view.status()).toBe("Back photo cropped."));
    await press(view.undo()!);
    expect(view.status()).toBe("Back photo is back.");
  });

  it("a crop that landed before the photos showed it pending still says so", async () => {
    const view = renderBox({ front: photo("front") }, extWith({ autoCropPhotos: vi.fn(async () => [EDITS[0]]) }));
    await press(view.button());
    await view.show({ front: photo("front2") });
    await waitFor(() => expect(view.status()).toBe("Front photo cropped."));
  });

  it("a failed side says its own reason, with no Try again wording and no Undo; pressing again retries", async () => {
    const ext = extWith();
    const view = renderBox(BOTH, ext);
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")), back: photo("back", rendering("edit_back")) });
    await view.show({
      front: photo("front", failed("edit_front", "This photo is already cropped.")),
      back: photo("back", failed("edit_back", "We couldn't find the card's edges. Open the photo to crop it by hand.")),
    });
    await waitFor(() =>
      expect(view.status()).toBe(
        "Front: This photo is already cropped.Back: We couldn't find the card's edges. Open the photo to crop it by hand.",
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
    await view.show({ front: photo("front2"), back: photo("back", failed("edit_back", "This photo is already cropped.")) });
    await waitFor(() => expect(view.status()).toBe("Front photo cropped.Back: This photo is already cropped."));
    await press(view.undo()!);
    expect((ext.undoPhotoEdit as ReturnType<typeof vi.fn>).mock.calls).toEqual([[COPY, "edit_front"]]);
  });

  it("a photo swapped mid-crop is followed by its edit, not its side", async () => {
    const view = renderBox({ front: photo("front") }, extWith({ autoCropPhotos: vi.fn(async () => [EDITS[0]]) }));
    await press(view.button());
    await view.show({ front: photo("front", rendering("edit_front")) });
    await view.show({ back: photo("front"), front: photo("other", rendering("edit_front")) });
    expect(view.status()).toBe("Cropping the photo…");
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
