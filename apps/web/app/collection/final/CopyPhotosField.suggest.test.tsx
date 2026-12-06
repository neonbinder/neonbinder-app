/**
 * NEO-381 — "Suggest for the catalog" in a copy line's live photo box
 * (`CopyPhotosField`). It shows only on a catalog card's copy (a private
 * card's copy has no variant), only with at least one photo, and only once the
 * store says the collector has no suggestion open for the card (`null`); while
 * that read loads (`undefined`) nothing shows, and with one open the box links
 * to its request (plain words in the demo, which has none). A store that
 * can't suggest never shows it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import CopyPhotosField from "./CopyPhotosField";
import type { CopyPhotosExtension } from "./data/store";
import type { CardId, Copy, CopyPhotos, PhotoSuggestion } from "./data/types";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("convex/react", () => ({}));

const CATALOG_COPY = { id: "copy_1", cardId: "card_1", variantId: "variant_1", quantity: 1 } as unknown as Copy;
const PRIVATE_COPY = { id: "copy_2", cardId: "private_1", quantity: 1 } as unknown as Copy;
const FRONT: CopyPhotos = { front: { imageUrl: "https://x/front", thumbUrl: "https://x/front-thumb" } };
const BACK: CopyPhotos = { back: { imageUrl: "https://x/back", thumbUrl: "https://x/back-thumb" } };

function extWith(over: Partial<CopyPhotosExtension> = {}) {
  const suggestion: { current: PhotoSuggestion | null | undefined } = { current: null };
  const asked: Array<CardId | null> = [];
  const ext: CopyPhotosExtension = {
    usePhotos: () => undefined,
    addPhoto: vi.fn(async () => undefined),
    removePhoto: vi.fn(async () => undefined),
    swapPhotos: vi.fn(async () => undefined),
    useCardImages: () => undefined,
    useSuggestion: (cardId) => {
      asked.push(cardId);
      return suggestion.current;
    },
    suggestPhotos: vi.fn(async () => undefined),
    ...over,
  };
  return { ext, suggestion, asked };
}

function renderBox(copy: Copy, photos: CopyPhotos | undefined, ext: CopyPhotosExtension) {
  render(
    <MemoryRouter>
      <CopyPhotosField copy={copy} line="Raw, Mint" photos={photos} ext={ext} />
    </MemoryRouter>,
  );
  return screen.getByRole("region", { name: /Photos/ });
}
const suggestButton = (box: HTMLElement) => within(box).queryByRole("button", { name: "Suggest for the catalog" });

afterEach(() => cleanup());

describe("when Suggest shows", () => {
  it("a catalog card's copy with a front and no open suggestion shows it", () => {
    const { ext, asked } = extWith();
    const box = renderBox(CATALOG_COPY, FRONT, ext);
    expect(suggestButton(box)).toBeTruthy();
    expect(asked.at(-1)).toBe("card_1");
  });

  it("a back alone is a photo too", () => {
    const { ext } = extWith();
    expect(suggestButton(renderBox(CATALOG_COPY, BACK, ext))).toBeTruthy();
  });

  it("no photo: no Suggest, and the open-suggestion read asks about nothing", () => {
    const { ext, asked } = extWith();
    const box = renderBox(CATALOG_COPY, undefined, ext);
    expect(suggestButton(box)).toBeNull();
    expect(asked.every((id) => id === null)).toBe(true);
  });

  it("a private card's copy (no variant): no Suggest, even with photos", () => {
    const { ext, asked } = extWith();
    const box = renderBox(PRIVATE_COPY, FRONT, ext);
    expect(suggestButton(box)).toBeNull();
    expect(asked.every((id) => id === null)).toBe(true);
  });

  it("while the open-suggestion read loads: nothing shows", () => {
    const { ext, suggestion } = extWith();
    suggestion.current = undefined;
    const box = renderBox(CATALOG_COPY, FRONT, ext);
    expect(suggestButton(box)).toBeNull();
    expect(within(box).queryByText("Suggested for the catalog")).toBeNull();
  });

  it("with a suggestion open for the card: no button, the box links to the request", () => {
    const { ext, suggestion } = extWith();
    suggestion.current = { requestId: "request_1" };
    const box = renderBox(CATALOG_COPY, FRONT, ext);
    expect(suggestButton(box)).toBeNull();
    const link = within(box).getByRole("link", { name: "Suggested for the catalog, see your request" });
    expect(link.getAttribute("href")).toBe("/requests?request=request_1");
  });

  it("a suggestion with no request to open (the demo): plain words, no link", () => {
    const { ext, suggestion } = extWith();
    suggestion.current = {};
    const box = renderBox(CATALOG_COPY, FRONT, ext);
    expect(within(box).getByText("Suggested for the catalog")).toBeTruthy();
    expect(within(box).queryByRole("link", { name: /Suggested for the catalog/ })).toBeNull();
  });

  it("a store that can't suggest (the demo before it learned) never shows it", () => {
    const { ext } = extWith({ suggestPhotos: undefined, useSuggestion: undefined });
    expect(suggestButton(renderBox(CATALOG_COPY, FRONT, ext))).toBeNull();
  });
});

describe("sending", () => {
  it("Suggest sends the line and says so in the box's status line: one side is \"it\"", async () => {
    const { ext } = extWith();
    const box = renderBox(CATALOG_COPY, FRONT, ext);
    fireEvent.click(suggestButton(box)!);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toBe("Sent! Our crew will give it a look."));
    expect(ext.suggestPhotos).toHaveBeenCalledWith(CATALOG_COPY);
  });

  it("both sides sent: \"them\"", async () => {
    const { ext } = extWith();
    const box = renderBox(CATALOG_COPY, { ...FRONT, ...BACK }, ext);
    fireEvent.click(suggestButton(box)!);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toBe("Sent! Our crew will give them a look."));
  });

  it("while it sends, one side says \"photo\", two say \"photos\"", async () => {
    const { ext } = extWith({ suggestPhotos: vi.fn(() => new Promise<void>(() => {})) });
    let box = renderBox(CATALOG_COPY, FRONT, ext);
    fireEvent.click(suggestButton(box)!);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toBe("Sending your photo to our crew…"));
    cleanup();
    box = renderBox(CATALOG_COPY, { ...FRONT, ...BACK }, ext);
    fireEvent.click(suggestButton(box)!);
    await waitFor(() => expect(within(box).getByRole("status").textContent).toBe("Sending your photos to our crew…"));
  });

  it("a refusal shows in the box's alert", async () => {
    const { ext } = extWith({
      suggestPhotos: vi.fn(async () => {
        throw new Error("You've already suggested a photo for this card. It's with our crew.");
      }),
    });
    const box = renderBox(CATALOG_COPY, FRONT, ext);
    fireEvent.click(suggestButton(box)!);
    await waitFor(() => expect(within(box).getByRole("alert").textContent).toMatch(/already suggested/));
  });
});
