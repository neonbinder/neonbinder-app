/**
 * NEO-645 — the drawn card at the top of the walk, drawn from the row until
 * `cardContext` lands, then from its names. NEO-381: it is the button that
 * uploads a stock photo (`TidyCardFace.upload.test.tsx` drives the upload).
 */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TidyCardFace, { SHORT_VIEWPORT } from "./TidyCardFace";
import type { TidyCardContext, TidyRow } from "./tile-types";

// NEO-381: the stock photo field reads Convex on its own; its own tests cover it.
// Hoisted so a test can hand the face a stock photo; undefined (still loading) by default.
const stock = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("@/components/modules/PhotoPairField/CatalogPhotosField", () => ({
  default: () => null,
  STOCK_PHOTO_ACCEPT: "image/jpeg",
  useStockPhotos: () => stock.current,
  useCatalogPhotoTarget: () => ({ put: vi.fn(), remove: vi.fn(), swap: vi.fn() }),
}));

const row = {
  _id: "card-1",
  cardNumber: "38b",
  cardName: "Mike Trout",
  attributes: ["RC", "AU"],
  printRun: 99,
} as unknown as TidyRow;

const context = {
  cardId: "card-1",
  names: [],
  players: [{ playerId: "p1", name: "Michael Trout", stints: [], stintsMore: false, sportId: "s1" }],
  playersMore: false,
  teams: [{ teamId: "t1", name: "Los Angeles Angels", onCard: true, candidate: false }],
  linkedFor: [],
} as unknown as TidyCardContext;

describe("TidyCardFace", () => {
  it("draws from the row alone while the context loads", () => {
    render(<TidyCardFace row={row} context={undefined} />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Mike Trout");
  });

  it("names the card's linked player and team once the context is here", () => {
    render(<TidyCardFace row={row} context={context} />);
    const label = screen.getByRole("img").getAttribute("aria-label") ?? "";
    expect(label).toContain("Michael Trout");
    expect(label).toContain("38b");
  });

  it("is one button, named for its upload, with the card's picture still inside it", () => {
    stock.current = {};
    render(<TidyCardFace row={row} context={context} />);
    const button = screen.getByRole("button");
    expect(button.getAttribute("aria-label")).toBe("Upload a new front stock photo for card #38b");
    const face = screen.getByRole("img");
    expect(button.contains(face)).toBe(true);
    expect(face.getAttribute("aria-label")).toContain("Michael Trout");
    stock.current = undefined;
  });
});

describe("TidyCardFace size", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stubShort = (short: boolean) => {
    const asked: string[] = [];
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => {
        asked.push(query);
        return {
          matches: short && query === SHORT_VIEWPORT,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        };
      }),
    );
    return asked;
  };

  const faceWidth = () => (screen.getByRole("img") as HTMLElement).style.width;

  it("draws the medium card on a tall window", () => {
    stubShort(false);
    render(<TidyCardFace row={row} context={context} />);
    expect(faceWidth()).toBe("9rem");
  });

  it("draws the small card when the window is short, so the tiles get the room", () => {
    const asked = stubShort(true);
    render(<TidyCardFace row={row} context={context} />);
    expect(faceWidth()).toBe("5.5rem");
    expect(asked).toContain("(max-height: 720px)");
  });

  it("draws the medium card where there is no matchMedia to ask", () => {
    vi.stubGlobal("matchMedia", undefined);
    render(<TidyCardFace row={row} context={context} />);
    expect(faceWidth()).toBe("9rem");
  });
});


describe("TidyCardFace picture order (NEO-381)", () => {
  beforeEach(() => {
    stock.current = undefined;
  });
  afterEach(() => {
    stock.current = undefined;
  });

  const STOCK = {
    front: { imageUrl: "https://img.test/stock-front.jpg", thumbUrl: "https://img.test/stock-front-t.jpg" },
  };
  const withLegacy = {
    ...row,
    imageUrls: { front: "https://img.test/legacy-front.jpg", back: "https://img.test/legacy-back.jpg" },
  } as unknown as TidyRow;

  const shownSrc = () => document.querySelector("img")?.getAttribute("src") ?? null;
  const description = () => {
    const face = screen.getByRole("img");
    const id = face.getAttribute("aria-describedby");
    return id ? document.getElementById(id)?.textContent ?? null : null;
  };

  it("shows the stock front over the card's old imageUrls", () => {
    stock.current = STOCK;
    render(<TidyCardFace row={withLegacy} context={context} />);
    expect(shownSrc()).toBe("https://img.test/stock-front-t.jpg");
  });

  it("shows the card's old imageUrls when it has no stock photo", () => {
    stock.current = {};
    render(<TidyCardFace row={withLegacy} context={context} />);
    expect(shownSrc()).toBe("https://img.test/legacy-front.jpg");
  });

  it("shows the old back when the card's old imageUrls have only a back", () => {
    const backOnly = { ...row, imageUrls: { back: "https://img.test/legacy-back.jpg" } } as unknown as TidyRow;
    render(<TidyCardFace row={backOnly} context={context} />);
    expect(shownSrc()).toBe("https://img.test/legacy-back.jpg");
  });

  it("draws the face when there is neither a stock photo nor old imageUrls", () => {
    stock.current = {};
    render(<TidyCardFace row={row} context={context} />);
    expect(shownSrc()).toBeNull();
    expect(description()).toBe("Drawn card");
  });

  it("describes a stock photo as a stock photo", () => {
    stock.current = STOCK;
    render(<TidyCardFace row={withLegacy} context={context} />);
    expect(description()).toBe("Stock photo");
  });

  it("describes the old imageUrls as a stock photo too, never the collector's own", () => {
    render(<TidyCardFace row={withLegacy} context={context} />);
    expect(description()).toBe("Stock photo");
  });
});
