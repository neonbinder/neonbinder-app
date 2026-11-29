/**
 * NEO-681 — Group Parallels shown inline in a wizard step: no popup chrome, no
 * focus grab, no Escape, and the host's own footer in place of Cancel / Save.
 * What Save does is unchanged (the existing suite covers it as a popup).
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { Id } from "../../convex/_generated/dataModel";
import type { RenderDialogFooter } from "../modules/DialogFrame";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    selectorOptions: {
      getInsertTreeByVariantType: "getInsertTreeByVariantType",
      applyParallelGroupings: "applyParallelGroupings",
    },
  },
}));

const mockApply = vi.fn().mockResolvedValue(undefined);
let tree: unknown = undefined;

vi.mock("convex/react", () => ({
  useMutation: () => mockApply,
  useQuery: (ref: string) =>
    ref === "getInsertTreeByVariantType" ? tree : undefined,
}));

import ParallelGroupingModal from "./ParallelGroupingModal";

const VARIANT_TYPE_ID = "vt1" as Id<"selectorOptions">;

function oneParallel() {
  return [
    {
      insert: { _id: "i1", value: "Refractor" },
      parallels: [{ _id: "p1", value: "Gold" }],
    },
  ];
}

const hostFooter: RenderDialogFooter = (a) => (
  <div>
    <button type="button" onClick={a.cancel}>
      Wizard back
    </button>
    <button
      type="button"
      onClick={a.confirm}
      disabled={!a.canConfirm}
      aria-busy={a.busy || undefined}
    >
      {`Wizard next: ${a.confirmLabel}`}
    </button>
  </div>
);

function renderEmbedded(extra: { withFooter?: boolean } = {}) {
  const onClose = vi.fn();
  render(
    <Theme>
      <ParallelGroupingModal
        isOpen
        onClose={onClose}
        variantTypeId={VARIANT_TYPE_ID}
        presentation="embedded"
        renderFooter={extra.withFooter === false ? undefined : hostFooter}
      />
    </Theme>,
  );
  return { onClose };
}

beforeEach(() => {
  tree = oneParallel();
  mockApply.mockClear();
});

afterEach(async () => {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
});

describe("ParallelGroupingModal — embedded in a wizard step", () => {
  test("renders inline as a named group, heading kept, nothing popup-shaped", () => {
    renderEmbedded({ withFooter: false });

    expect(screen.queryByRole("dialog")).toBeNull();
    const group = screen.getByRole("group", { name: "Group Parallels" });
    expect(group.className).not.toContain("fixed");
    expect(screen.getByRole("heading", { name: "Group Parallels" })).toBeTruthy();
  });

  test("takes no focus on open, and Escape and a click outside do nothing", () => {
    const { onClose } = renderEmbedded({ withFooter: false });
    expect(document.activeElement).toBe(document.body);

    const group = screen.getByRole("group", { name: "Group Parallels" });
    fireEvent.keyDown(group, { key: "Escape" });
    fireEvent.click(group);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("ParallelGroupingModal — heading and header layout", () => {
  test("embedded: the step's own heading size and inset, no popup padding or footer rule", () => {
    renderEmbedded({ withFooter: false });
    const heading = screen.getByRole("heading", { name: "Group Parallels" });
    expect(heading.className).toContain("text-lg");
    expect(heading.className).not.toContain("text-xl");
    const group = screen.getByRole("group", { name: "Group Parallels" });
    expect(group.innerHTML).not.toContain("px-6");
    expect(group.innerHTML).not.toContain("border-t");
  });

  test("the header stacks on a phone: the text takes the row and wraps instead of squeezing", () => {
    renderEmbedded({ withFooter: false });
    const header = screen.getByRole("heading", { name: "Group Parallels" }).parentElement!.parentElement!;
    expect(header.className).toContain("flex-col");
    expect(header.className).toContain("sm:flex-row");
    expect(screen.getByRole("heading", { name: "Group Parallels" }).parentElement!.className).toContain("min-w-0 flex-1");
  });

  test("as a popup it keeps its own inset, size and footer rule", () => {
    render(
      <Theme>
        <ParallelGroupingModal isOpen onClose={vi.fn()} variantTypeId={VARIANT_TYPE_ID} />
      </Theme>,
    );
    const heading = screen.getByRole("heading", { name: "Group Parallels" });
    expect(heading.className).toContain("text-xl");
    const dialog = screen.getByRole("dialog", { name: "Group Parallels" });
    expect(dialog.innerHTML).toContain("px-6");
    expect(dialog.innerHTML).toContain("border-t");
  });
});

describe("ParallelGroupingModal — renderFooter", () => {
  test("replaces Cancel and Save, keeping the counts beside them", () => {
    renderEmbedded();

    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByText(/^Save \d+ change/)).toBeNull();
    expect(screen.getByText("No changes yet")).toBeTruthy();
    // Nothing to save: the host's confirm is off, labelled as the dialog's is.
    const next = screen.getByRole("button", {
      name: "Wizard next: No changes",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
  });

  test("a move turns confirm on with the dialog's own label, and confirm() saves", async () => {
    renderEmbedded();
    fireEvent.click(screen.getByLabelText("Remove Gold from parallels"));

    const next = screen.getByRole("button", {
      name: "Wizard next: Save 1 change",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(next);
    });
    expect(mockApply).toHaveBeenCalledTimes(1);
  });

  test("cancel() is the dialog's own guarded close", () => {
    const { onClose } = renderEmbedded();

    // Untouched: closes at once.
    fireEvent.click(screen.getByRole("button", { name: "Wizard back" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // After a move it asks first, through the same discard confirm.
    fireEvent.click(screen.getByLabelText("Remove Gold from parallels"));
    fireEvent.click(screen.getByRole("button", { name: "Wizard back" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    const confirm = screen.getByRole("dialog", { name: "Discard 1 pending move?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: /Discard/ })).toBeNull();
  });
});
