/**
 * NEO-381 — an admin's stock photo box (`CatalogPhotosField`): a Remove and a
 * Replace each leave an Undo that puts the old photo back
 * (`catalogPhotos.undoRemove` / `undoReplace`); a first Add, and a Remove
 * on a side the server found empty, leave none. The upload is resized to the
 * catalog's long edge before it goes up.
 *
 * Convex is mocked at the hook boundary and routed by function name; the
 * resize and the PUTs are mocked (happy-dom has no canvas, and the network
 * guard refuses XHR).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import CatalogPhotosField from "./CatalogPhotosField";

const calls: Array<[string, unknown]> = [];
const answers = new Map<string, (args: unknown) => unknown>();
let forCards: unknown = [];

vi.mock("convex/react", () => {
  const named = (ref: unknown) => getFunctionName(ref as never);
  const call = (ref: unknown) => async (args: unknown) => {
    const name = named(ref);
    calls.push([name, args]);
    const answer = answers.get(name);
    return answer ? answer(args) : null;
  };
  return {
    useQuery: (ref: unknown) => (named(ref) === "catalogPhotos:forCards" ? forCards : undefined),
    useMutation: call,
    useAction: call,
  };
});

const resize = vi.hoisted(() =>
  vi.fn(async () => ({
    contentType: "image/jpeg",
    image: new Blob(["image"], { type: "image/jpeg" }),
    thumb: new Blob(["thumb"], { type: "image/jpeg" }),
  })),
);
vi.mock("@/lib/collection/copy-photo-resize", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resizeCopyPhoto: resize,
}));
vi.mock("@/lib/collection/upload-with-retry", () => ({ uploadWithRetry: vi.fn(async () => undefined) }));

const CARD = "cardChecklist_1" as never;
const photo = (id: string) => ({
  photoId: id,
  imageUrl: `https://example.convex.site/catalog-photo/${id}/image`,
  thumbUrl: `https://example.convex.site/catalog-photo/${id}/thumb`,
});

function renderField() {
  render(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" />);
  return screen.getByRole("region", { name: /Stock photos/ });
}
const statusOf = (box: HTMLElement) => within(box).getByRole("status");
const pick = (box: HTMLElement, side: "front" | "back") =>
  fireEvent.change(box.querySelector<HTMLInputElement>(`[data-copy-photo-input="${side}"]`)!, {
    target: { files: [new File(["x"], "card.jpg", { type: "image/jpeg" })] },
  });
const namesCalled = () => calls.map(([name]) => name);

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  forCards = [{ cardId: CARD, front: photo("old-front") }];
  answers.set("catalogPhotos:startUpload", () => ({
    photoId: "new-photo",
    imageUploadUrl: "https://r2.example/image",
    thumbUploadUrl: "https://r2.example/thumb",
  }));
  answers.set("catalogPhotos:remove", () => ({ photoId: "old-front" }));
});
afterEach(() => cleanup());

describe("Undo after Remove", () => {
  it("removing a side offers Undo, which puts that photo back", async () => {
    const box = renderField();
    fireEvent.click(within(box).getByRole("button", { name: "Remove front" }));
    await waitFor(() => expect(statusOf(box).textContent).toBe("Front photo removed."));
    expect(calls).toContainEqual(["catalogPhotos:remove", { cardId: CARD, side: "front" }]);
    const undo = within(box).getByRole("button", { name: "Undo" });
    await act(async () => fireEvent.click(undo));
    await waitFor(() => expect(statusOf(box).textContent).toBe("Front photo is back."));
    expect(calls).toContainEqual(["catalogPhotos:undoRemove", { photoId: "old-front" }]);
    expect(within(box).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("a Remove the server found nothing to take off offers no Undo", async () => {
    answers.set("catalogPhotos:remove", () => null);
    const box = renderField();
    fireEvent.click(within(box).getByRole("button", { name: "Remove front" }));
    await waitFor(() => expect(statusOf(box).textContent).toBe("Front photo removed."));
    expect(within(box).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("the next write takes the last one's Undo with it", async () => {
    const box = renderField();
    fireEvent.click(within(box).getByRole("button", { name: "Remove front" }));
    await waitFor(() => within(box).getByRole("button", { name: "Undo" }));
    fireEvent.click(within(box).getByRole("button", { name: "Swap front and back" }));
    await waitFor(() => expect(statusOf(box).textContent).toBe("Front and back swapped."));
    expect(within(box).queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("Undo after Replace", () => {
  it("replacing a side uploads at the catalog size, says replaced, and Undo puts the old one back", async () => {
    const box = renderField();
    pick(box, "front");
    await waitFor(() => expect(statusOf(box).textContent).toBe("Front photo replaced."));
    expect(resize).toHaveBeenCalledWith(expect.any(File), 1000);
    expect(namesCalled()).toEqual(["catalogPhotos:startUpload", "catalogPhotos:finishUpload"]);
    expect(calls[0][1]).toMatchObject({ cardId: CARD, side: "front", contentType: "image/jpeg" });
    expect(calls[1][1]).toEqual({ photoId: "new-photo" });
    await act(async () => fireEvent.click(within(box).getByRole("button", { name: "Undo" })));
    await waitFor(() => expect(calls).toContainEqual(["catalogPhotos:undoReplace", { photoId: "new-photo" }]));
  });

  it("a first photo on an empty side is saved, with no Undo", async () => {
    const box = renderField();
    pick(box, "back");
    await waitFor(() => expect(statusOf(box).textContent).toBe("Back photo saved."));
    expect(within(box).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("a refused finish says why and offers no Undo", async () => {
    answers.set("catalogPhotos:finishUpload", () => {
      throw new Error("That photo is too small for a stock photo. It needs at least 500 pixels on its long side.");
    });
    const box = renderField();
    pick(box, "front");
    await waitFor(() => expect(within(box).getByRole("alert").textContent).toMatch(/too small for a stock photo/));
    expect(within(box).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(namesCalled()).not.toContain("catalogPhotos:undoReplace");
  });
});

describe("legacy imageUrls", () => {
  it("shows the old scans read-only only while the card has no stock photo", () => {
    forCards = [];
    render(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" legacy={{ front: "https://old/front.jpg" }} legacyAlt="Mike Trout" />);
    expect(screen.getByRole("img", { name: "Mike Trout front" })).toBeTruthy();
    cleanup();
    forCards = [{ cardId: CARD, front: photo("old-front") }];
    render(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" legacy={{ front: "https://old/front.jpg" }} legacyAlt="Mike Trout" />);
    expect(screen.queryByRole("img", { name: "Mike Trout front" })).toBeNull();
  });
});

describe("Undo's description", () => {
  it("Undo is described by the status line, which says what it takes back", async () => {
    const box = renderField();
    fireEvent.click(within(box).getByRole("button", { name: "Remove front" }));
    const undo = await waitFor(() => within(box).getByRole("button", { name: "Undo" }));
    const described = document.getElementById(undo.getAttribute("aria-describedby") ?? "");
    expect(described).toBe(statusOf(box));
    expect(described?.textContent).toBe("Front photo removed.");
  });
});

describe("while the photos load", () => {
  it("the box is busy and Add waits; a click opens no file picker. Once loaded, neither", async () => {
    forCards = undefined;
    const clicks = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    try {
      const { rerender } = render(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" />);
      const box = screen.getByRole("region", { name: /Stock photos/ });
      expect(box.getAttribute("aria-busy")).toBe("true");
      const add = within(box).getByRole("button", { name: "Add front" });
      expect(add.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(add);
      expect(clicks).not.toHaveBeenCalled();
      forCards = [];
      rerender(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" />);
      expect(box.getAttribute("aria-busy")).toBeNull();
      expect(within(box).getByRole("button", { name: "Add front" }).getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(within(box).getByRole("button", { name: "Add front" }));
      expect(clicks).toHaveBeenCalledTimes(1);
    } finally {
      clicks.mockRestore();
    }
  });

  it("shows quiet tiles, never \"No … photo yet\", until the photos are in", () => {
    forCards = undefined;
    const { rerender } = render(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" />);
    const box = screen.getByRole("region", { name: /Stock photos/ });
    expect(within(box).queryByText(/photo yet/)).toBeNull();
    forCards = [];
    rerender(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" />);
    expect(within(box).getByText("No front photo yet")).toBeTruthy();
  });
});

describe("the empty tiles' words", () => {
  it("beside the old scans, an empty side says it is the stock photo that is missing", () => {
    forCards = [];
    render(
      <CatalogPhotosField
        cardId={CARD}
        label="#38 Mike Trout"
        legacy={{ front: "https://old/front.jpg", back: "https://old/back.jpg" }}
        legacyAlt="Mike Trout"
      />,
    );
    const box = screen.getByRole("region", { name: /Stock photos/ });
    expect(within(box).getByText("No stock front photo yet")).toBeTruthy();
    expect(within(box).getByText("No stock back photo yet")).toBeTruthy();
    // The old scans are named for the card, not the label with its number.
    expect(screen.getByRole("img", { name: "Mike Trout front" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Mike Trout back" })).toBeTruthy();
  });

  it("with no old scans, an empty side reads as before", () => {
    forCards = [];
    render(<CatalogPhotosField cardId={CARD} label="#38 Mike Trout" />);
    const box = screen.getByRole("region", { name: /Stock photos/ });
    expect(within(box).getByText("No front photo yet")).toBeTruthy();
    expect(within(box).queryByText(/No stock/)).toBeNull();
  });
});
