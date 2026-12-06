/**
 * NEO-381 — the stock photo viewer's keys are its own (`CatalogPhotosField`
 * wraps the viewer in a div that stops a keydown from going further):
 *
 *   - inside the set builder's card drawer (`CardDetailPanel`, whose ArrowUp /
 *     ArrowDown on `document` change cards), ArrowDown on the viewer's Turn
 *     button doesn't change cards;
 *   - inside the Tidy Up walk (whose dialog root's Enter is Save & next,
 *     `useTidyKeys`), Enter on the crop box doesn't save or advance.
 *
 * Each has a control: the same key outside the viewer does reach the drawer or
 * the walk, so the harness is live. The viewer itself is a stub portalled to
 * the body as the real one is (its `Overlay`): a Turn button and a crop box
 * (`role="application"`, which owns no Enter of its own in `useTidyKeys`).
 * Convex is mocked at the hook boundary and routed by function name.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { getFunctionName } from "convex/server";
import type { ReactNode } from "react";

vi.mock("convex/react", () => {
  const named = (ref: unknown) => {
    try {
      return getFunctionName(ref as never);
    } catch {
      return String(ref);
    }
  };
  return {
    useConvex: () => ({ mutation: vi.fn(), query: vi.fn() }),
    useQuery: (ref: unknown) =>
      named(ref) === "catalogPhotos:forCards"
        ? [
            {
              cardId: "card-1",
              front: {
                photoId: "f",
                imageUrl: "https://example.convex.site/catalog-photo/f/image",
                thumbUrl: "https://example.convex.site/catalog-photo/f/thumb",
              },
            },
          ]
        : undefined,
    useMutation: () => vi.fn(),
    useAction: () => vi.fn(),
  };
});

vi.mock("@/components/modules/CardPhotoViewer/CardPhotoViewer", () => ({
  default: () =>
    createPortal(
      <div role="dialog" aria-label="Photo viewer (stub)">
        <button type="button">Turn right</button>
        {/* An SVG group, as the real crop box is (`CropStage`). */}
        <svg>
          <g role="application" aria-roledescription="crop box" aria-label="Crop" tabIndex={0} />
        </svg>
      </div>,
      document.body,
    ),
}));

// The drawer's other sections read Convex on their own; their tests cover them.
vi.mock("@/components/SetSelector/CardLeagueRow", () => ({ default: () => null }));
vi.mock("@/components/SetSelector/TeamPicker", () => ({ default: () => null }));
vi.mock("@/components/SetSelector/PlayerPicker", () => ({ default: () => null }));

import CardDetailPanel from "@/components/SetSelector/CardDetailPanel";
import { useTidyKeys } from "@/components/SetSelector/tidy/useTidyKeys";
import CatalogPhotosField from "./CatalogPhotosField";
import type { Id } from "@/convex/_generated/dataModel";

afterEach(() => cleanup());

const openViewer = async () => {
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Open front of / })));
  return screen.getByRole("dialog", { name: "Photo viewer (stub)" });
};

describe("inside the card drawer (CardDetailPanel)", () => {
  function mountDrawer() {
    const onNext = vi.fn();
    const onPrev = vi.fn();
    render(
      <CardDetailPanel
        card={{
          _id: "card-1" as unknown as Id<"cardChecklist">,
          selectorOptionId: "vt-1" as unknown as Id<"selectorOptions">,
          cardNumber: "42",
          cardName: "Mike Trout",
          playerIds: [],
          teamOnCardIds: [],
          attributes: [],
          platformData: {},
          features: {},
        }}
        onClose={() => {}}
        onPrev={onPrev}
        onNext={onNext}
        hasPrev
        hasNext
      />,
    );
    return { onNext, onPrev };
  }

  it("ArrowDown and ArrowUp on the viewer's Turn button don't change cards", async () => {
    const { onNext, onPrev } = mountDrawer();
    const viewer = await openViewer();
    const turn = screen.getByRole("button", { name: "Turn right" });
    expect(viewer.contains(turn)).toBe(true);
    turn.focus();
    fireEvent.keyDown(turn, { key: "ArrowDown" });
    fireEvent.keyDown(turn, { key: "ArrowUp" });
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrev).not.toHaveBeenCalled();
  });

  it("control: ArrowDown on the drawer itself, outside the viewer, still goes to the next card", async () => {
    const { onNext } = mountDrawer();
    await openViewer();
    const add = screen.getByRole("button", { name: /^(Add|Replace) back$/ });
    add.focus();
    fireEvent.keyDown(add, { key: "ArrowDown" });
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});

describe("inside the Tidy Up walk (useTidyKeys on the dialog root)", () => {
  function Walk({ onSave, children }: { onSave: () => void; children: ReactNode }) {
    const onKeys = useTidyKeys({
      canSave: true,
      inlineOpen: false,
      closeTopInlinePart: () => false,
      onSave,
      onSaveForLater: () => {},
    });
    return (
      <div role="dialog" aria-label="Tidy Up" onKeyDown={onKeys}>
        <p data-testid="plain">Card</p>
        {children}
      </div>
    );
  }

  function mountWalk() {
    const onSave = vi.fn();
    render(
      <Walk onSave={onSave}>
        <CatalogPhotosField cardId={"card-1" as never} label="#42 Mike Trout" />
      </Walk>,
    );
    return { onSave };
  }

  it("Enter on the crop box doesn't save or advance", async () => {
    const { onSave } = mountWalk();
    await openViewer();
    const crop = screen.getByRole("application", { name: "Crop" });
    crop.focus();
    fireEvent.keyDown(crop, { key: "Enter" });
    expect(onSave).not.toHaveBeenCalled();
  });

  it("control: Enter on the walk outside any control is still Save & next", async () => {
    const { onSave } = mountWalk();
    await openViewer();
    fireEvent.keyDown(screen.getByTestId("plain"), { key: "Enter" });
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
