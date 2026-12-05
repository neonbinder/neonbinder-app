/**
 * NEO-729 — the placement control on an unsaved Ready set: a parallel (the
 * default), a new insert, or an existing insert with no BSC link. Offered only
 * when the caller passes `insertPlacement`; the choice rides on the result item
 * as `placement` and is dialog state, nothing else.
 */

import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ReconciliationModal, {
  type InsertPlacementOptions,
  type PlatformItem,
} from "./ReconciliationModal";
import type { Id } from "../../convex/_generated/dataModel";

const BSC_A: PlatformItem = { value: "Refractor", platformValue: "bsc-refractor" };
const BSC_B: PlatformItem = { value: "Gold Wave", platformValue: "bsc-gold-wave" };

const INSERT_TYPE = "vtInsert" as Id<"selectorOptions">;
const PLACEMENT: InsertPlacementOptions = {
  insertTypeId: INSERT_TYPE,
  inserts: [
    { id: "insMojo" as Id<"selectorOptions">, title: "Mojo" },
    { id: "insSpeckle" as Id<"selectorOptions">, title: "Speckle" },
  ],
};

type InitialData = Parameters<typeof ReconciliationModal>[0]["initialData"];

/** Two BSC sets, both pending; pairing each alone makes it a Ready set. */
const twoPending = (): InitialData => ({
  autoMatched: [],
  unmatchedBsc: [BSC_A, BSC_B],
  unmatchedSl: [],
  slCandidates: [],
});

function renderModal(
  insertPlacement: InsertPlacementOptions | undefined,
  initialData: InitialData = twoPending(),
  existingRows?: Parameters<typeof ReconciliationModal>[0]["existingRows"],
) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(
    <ReconciliationModal
      isOpen
      onClose={vi.fn()}
      onConfirm={onConfirm}
      level="insert"
      initialData={initialData}
      insertPlacement={insertPlacement}
      existingRows={existingRows}
    />,
  );
  return { onConfirm };
}

/** Make a Ready set out of one pending BSC item: select it, then "Make its own set". */
function makeSet(label: string) {
  fireEvent.click(screen.getByLabelText(`Make its own set: ${label}`));
}

async function confirmedItems(onConfirm: ReturnType<typeof vi.fn>) {
  fireEvent.click(screen.getByText(/Save \d+ sets?/));
  await waitFor(() => expect(onConfirm).toHaveBeenCalled());
  return onConfirm.mock.calls[0][0].items as Array<{
    value: string;
    placement?: unknown;
    existingId?: string;
  }>;
}

describe("ReconciliationModal — placement control (NEO-729)", () => {
  test("is absent without the insertPlacement prop (the demo and every other caller)", () => {
    renderModal(undefined);
    makeSet("Refractor");
    expect(screen.queryByText("File as: Parallel")).toBeNull();
    expect(screen.queryByRole("button", { name: /is filed/ })).toBeNull();
  });

  test("an unsaved set shows one folded line, defaulting to Parallel", () => {
    renderModal(PLACEMENT);
    makeSet("Refractor");
    expect(screen.getByText("File as: Parallel")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Change where Refractor is filed" }),
    ).toBeTruthy();
    // Folded: the list is not on screen yet.
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  test("the default sends no placement", async () => {
    const { onConfirm } = renderModal(PLACEMENT);
    makeSet("Refractor");
    const items = await confirmedItems(onConfirm);
    expect(items).toHaveLength(1);
    expect("placement" in items[0]).toBe(false);
  });

  test("Change opens a list with accessible names for each choice, Parallel checked", () => {
    renderModal(PLACEMENT);
    makeSet("Refractor");
    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));

    const group = screen.getByRole("radiogroup");
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => [r.getAttribute("aria-label"), r.getAttribute("aria-checked")]),
    ).toEqual([
      ["Parallel, Refractor", "true"],
      ["New insert, Refractor", "false"],
      ["Add to insert Mojo, Refractor", "false"],
      ["Add to insert Speckle, Refractor", "false"],
    ]);
  });

  test("the join choice reads as joining: visible text, and a name that contains it", () => {
    renderModal(PLACEMENT);
    makeSet("Refractor");
    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));
    const mojo = screen.getByRole("radio", { name: "Add to insert Mojo, Refractor" });
    expect(mojo.textContent).toContain("Add to insert Mojo");
    // WCAG 2.5.3: the accessible name contains the visible text.
    expect(mojo.getAttribute("aria-label")?.toLowerCase()).toContain(
      "add to insert mojo",
    );
  });

  test("unfolding scrolls the group into view at the nearest edge", () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      renderModal(PLACEMENT);
      makeSet("Refractor");
      scrollIntoView.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));
      expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "nearest" }));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  test("C3: each set's radiogroup is named with its set, the visible legend still reads File as", () => {
    renderModal(PLACEMENT);
    makeSet("Refractor");
    makeSet("Gold Wave");
    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));
    fireEvent.click(screen.getByRole("button", { name: "Change where Gold Wave is filed" }));

    expect(screen.getByRole("radiogroup", { name: "File as, Refractor" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "File as, Gold Wave" })).toBeTruthy();
    expect(screen.getAllByText("File as")).toHaveLength(2);
  });

  test("C4: a set filed as an insert counts in the discard confirm", () => {
    renderModal(PLACEMENT);
    makeSet("Refractor");
    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));
    fireEvent.click(screen.getByRole("radio", { name: "New insert, Refractor" }));

    fireEvent.click(screen.getByText("Cancel"));
    // The promote (1) and where it is filed (1).
    expect(screen.getByRole("dialog", { name: "Discard 2 set changes?" })).toBeTruthy();
  });

  test("choosing New insert puts it on the result item and folds the list", async () => {
    const { onConfirm } = renderModal(PLACEMENT);
    makeSet("Refractor");
    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));
    fireEvent.click(screen.getByRole("radio", { name: "New insert, Refractor" }));

    expect(screen.getByText("File as: New insert")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    // Focus returns to Change, not to <body>.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Change where Refractor is filed" }),
    );

    const items = await confirmedItems(onConfirm);
    expect(items[0].placement).toEqual({ kind: "newInsert" });
  });

  test("choosing an existing insert sends joinInsert with that insert's id", async () => {
    const { onConfirm } = renderModal(PLACEMENT);
    makeSet("Refractor");
    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));
    fireEvent.click(screen.getByRole("radio", { name: "Add to insert Speckle, Refractor" }));

    expect(screen.getByText("File as: part of insert Speckle")).toBeTruthy();
    const items = await confirmedItems(onConfirm);
    expect(items[0].placement).toEqual({ kind: "joinInsert", insertId: "insSpeckle" });
  });

  test("the folded line is the Change button's description", () => {
    renderModal(PLACEMENT);
    makeSet("Refractor");
    const change = screen.getByRole("button", { name: "Change where Refractor is filed" });
    const line = screen.getByText("File as: Parallel").closest("p");
    expect(line?.id).toBeTruthy();
    expect(change.getAttribute("aria-describedby")).toBe(line?.id);
  });

  test("joining an insert shows that insert's title read-only; switching back restores the field and what was typed", () => {
    renderModal(PLACEMENT);
    makeSet("Refractor");
    const title = () =>
      screen.getByLabelText(/^NeonBinder set name for /) as HTMLInputElement;
    fireEvent.change(title(), { target: { value: "Refractor Rainbow" } });
    fireEvent.blur(title());
    expect(title().readOnly).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor Rainbow is filed" }));
    fireEvent.click(screen.getByRole("radio", { name: "Add to insert Speckle, Refractor Rainbow" }));
    expect(title().readOnly).toBe(true);
    expect(title().value).toBe("Speckle");

    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor Rainbow is filed" }));
    fireEvent.click(screen.getByRole("radio", { name: "Parallel, Refractor Rainbow" }));
    expect(title().readOnly).toBe(false);
    expect(title().value).toBe("Refractor Rainbow");
  });

  test("the arrow keys browse and Enter chooses; Escape folds without closing the dialog", async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(
      <ReconciliationModal
        isOpen
        onClose={onClose}
        onConfirm={onConfirm}
        level="insert"
        initialData={twoPending()}
        insertPlacement={PLACEMENT}
      />,
    );
    makeSet("Refractor");
    fireEvent.click(screen.getByRole("button", { name: "Change where Refractor is filed" }));
    const parallel = screen.getByRole("radio", { name: "Parallel, Refractor" });
    parallel.focus();
    fireEvent.keyDown(parallel, { key: "ArrowDown" });
    expect(
      screen.getByRole("radio", { name: "New insert, Refractor" }).getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.keyDown(screen.getByRole("radio", { name: "New insert, Refractor" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // The choice made while browsing stands.
    expect(screen.getByText("File as: New insert")).toBeTruthy();
  });

  test("each set has its own choice", async () => {
    const { onConfirm } = renderModal(PLACEMENT);
    makeSet("Refractor");
    makeSet("Gold Wave");
    fireEvent.click(screen.getByRole("button", { name: "Change where Gold Wave is filed" }));
    fireEvent.click(screen.getByRole("radio", { name: "New insert, Gold Wave" }));

    const items = await confirmedItems(onConfirm);
    const byValue = Object.fromEntries(items.map((i) => [i.value, i]));
    expect("placement" in byValue["Refractor"]).toBe(false);
    expect(byValue["Gold Wave"].placement).toEqual({ kind: "newInsert" });
  });

  test("a saved set (it has an existingId) is not offered the control", () => {
    renderModal(
      PLACEMENT,
      { autoMatched: [], unmatchedBsc: [], unmatchedSl: [], slCandidates: [] },
      [
        {
          existingId: "row1" as Id<"selectorOptions">,
          value: "Saved Parallel",
          platformData: { bsc: ["bsc-saved"] },
        },
      ],
    );
    expect(screen.getByLabelText("NeonBinder set name for Saved Parallel")).toBeTruthy();
    expect(screen.queryByText(/^File as:/)).toBeNull();
  });
});
