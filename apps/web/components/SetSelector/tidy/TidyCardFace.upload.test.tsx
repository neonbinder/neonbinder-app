/**
 * NEO-381 — Tidy Up's card face uploads a stock photo: it opens the file
 * picker, and the photo picked goes up through the stock photo box's own path
 * (`useCatalogPhotoTarget`: resized to the catalog's long edge, then
 * `catalogPhotos.startUpload` / `finishUpload`) on the side the face shows.
 * Enter on it is the button's, never the walk's Save & next.
 *
 * Convex is mocked at the hook boundary and routed by function name; the
 * resize and the PUTs are mocked (happy-dom has no canvas, and the network
 * guard refuses XHR), as in `CatalogPhotosField.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import TidyCardFace from "./TidyCardFace";
import { useTidyKeys } from "./useTidyKeys";
import type { TidyRow } from "./tile-types";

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

const CARD = "cardChecklist_1";
const row = { _id: CARD, cardNumber: "38b", cardName: "Mike Trout", attributes: [] } as unknown as TidyRow;
const photo = (id: string) => ({
  photoId: id,
  imageUrl: `https://example.convex.site/catalog-photo/${id}/image`,
  thumbUrl: `https://example.convex.site/catalog-photo/${id}/thumb`,
});

const faceButton = () => screen.getByRole("button", { name: /stock photo for card #38b$/ });
const pick = () =>
  fireEvent.change(document.querySelector<HTMLInputElement>("input[type=file]")!, {
    target: { files: [new File(["x"], "card.jpg", { type: "image/jpeg" })] },
  });
const startedWith = () => calls.find(([name]) => name === "catalogPhotos:startUpload")?.[1];

beforeEach(() => {
  calls.length = 0;
  answers.clear();
  resize.mockClear();
  forCards = [];
  answers.set("catalogPhotos:startUpload", () => ({
    photoId: "new-photo",
    imageUploadUrl: "https://r2.example/image",
    thumbUploadUrl: "https://r2.example/thumb",
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TidyCardFace upload", () => {
  it("opens the file picker when the face is activated", () => {
    const opened = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render(<TidyCardFace row={row} context={undefined} />);
    fireEvent.click(faceButton());
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("waits, as the box's Add does, while the stock photos load", () => {
    forCards = undefined;
    const opened = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render(<TidyCardFace row={row} context={undefined} />);
    expect(faceButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(faceButton());
    expect(opened).not.toHaveBeenCalled();
  });

  it("with no photo, saves the pick as the front through the catalog path", async () => {
    render(<TidyCardFace row={row} context={undefined} />);
    expect(faceButton().getAttribute("aria-label")).toBe("Upload a new front stock photo for card #38b");
    pick();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Front photo saved."));
    expect(resize).toHaveBeenCalledWith(expect.any(File), 1000);
    expect(calls.map(([name]) => name)).toEqual(["catalogPhotos:startUpload", "catalogPhotos:finishUpload"]);
    expect(startedWith()).toMatchObject({ cardId: CARD, side: "front", contentType: "image/jpeg" });
  });

  it("with a front, replaces the front and says so in the box's words", async () => {
    forCards = [{ cardId: CARD, front: photo("old-front"), back: photo("old-back") }];
    render(<TidyCardFace row={row} context={undefined} />);
    expect(faceButton().getAttribute("aria-label")).toBe("Upload a new front stock photo for card #38b");
    pick();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Front photo replaced."));
    expect(startedWith()).toMatchObject({ cardId: CARD, side: "front" });
  });

  it("with only a back, uploads to the back", async () => {
    forCards = [{ cardId: CARD, back: photo("old-back") }];
    render(<TidyCardFace row={row} context={undefined} />);
    expect(faceButton().getAttribute("aria-label")).toBe("Upload a new back stock photo for card #38b");
    pick();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Back photo replaced."));
    expect(startedWith()).toMatchObject({ cardId: CARD, side: "back" });
  });

  it("a refused upload clears the status and says why in the alert", async () => {
    answers.set("catalogPhotos:finishUpload", () => {
      throw new Error("A stock photo is 500 to 1000 px on its long side.");
    });
    render(<TidyCardFace row={row} context={undefined} />);
    pick();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("A stock photo is 500 to 1000 px on its long side."),
    );
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("TidyCardFace and the walk's Enter", () => {
  function Walk({ onSave }: { onSave: () => void }) {
    const onKeyDown = useTidyKeys({
      canSave: true,
      inlineOpen: false,
      closeTopInlinePart: () => false,
      onSave,
      onSaveForLater: () => {},
    });
    return (
      <div onKeyDown={onKeyDown}>
        <TidyCardFace row={row} context={undefined} />
        <p tabIndex={-1}>Walk body</p>
      </div>
    );
  }

  it("Enter on the face is the button's, never Save & next", () => {
    const onSave = vi.fn();
    render(<Walk onSave={onSave} />);
    const button = faceButton();
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
    expect(onSave).not.toHaveBeenCalled();
    // Outside a control the same Enter does save: the walk is listening.
    fireEvent.keyDown(screen.getByText("Walk body"), { key: "Enter" });
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
