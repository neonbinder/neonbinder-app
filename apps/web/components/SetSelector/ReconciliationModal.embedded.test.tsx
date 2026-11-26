/**
 * NEO-681 — Reconcile shown inline in a wizard step: no popup chrome, no focus
 * grab, no Escape, and the host's own footer in place of Cancel / Save.
 */

import { describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import ReconciliationModal, { type PlatformItem } from "./ReconciliationModal";
import type { RenderDialogFooter } from "../modules/DialogFrame";

const BSC_S1: PlatformItem = {
  value: "Dugout Collection Artist's Proofs Series 1",
  platformValue: "dcap-series-1",
};
const SL_COMBINED: PlatformItem = {
  value: "Dugout Collection Artists Proofs",
  platformValue: "884412",
};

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

function renderEmbedded(renderFooter?: RenderDialogFooter) {
  const onClose = vi.fn();
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(
    <Theme>
      <ReconciliationModal
        isOpen
        onClose={onClose}
        onConfirm={onConfirm}
        level="insert"
        initialData={{
          autoMatched: [],
          unmatchedBsc: [BSC_S1],
          unmatchedSl: [SL_COMBINED],
          slCandidates: [],
        }}
        presentation="embedded"
        renderFooter={renderFooter}
      />
    </Theme>,
  );
  return { onClose, onConfirm };
}

const promotePair = () => {
  fireEvent.click(screen.getByText(BSC_S1.value));
  fireEvent.click(screen.getByText(SL_COMBINED.value));
};

describe("ReconciliationModal — embedded in a wizard step", () => {
  test("renders inline as a named group, heading kept, nothing popup-shaped", () => {
    renderEmbedded();

    expect(screen.queryByRole("dialog")).toBeNull();
    const group = screen.getByRole("group", { name: /Reconcile/ });
    expect(group.className).not.toContain("fixed");
    expect(screen.getByRole("heading", { name: /Reconcile/ })).toBeTruthy();
    // Without a host footer the dialog's own buttons are still there.
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  test("takes no focus on open, and Escape and a click outside do nothing", () => {
    const { onClose } = renderEmbedded();
    expect(document.activeElement).toBe(document.body);

    const group = screen.getByRole("group", { name: /Reconcile/ });
    fireEvent.keyDown(group, { key: "Escape" });
    fireEvent.click(group);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("ReconciliationModal — renderFooter", () => {
  test("replaces Cancel and Save with the host's buttons", () => {
    renderEmbedded(hostFooter);

    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByText(/^Save \d+ sets$/)).toBeNull();
    const next = screen.getByRole("button", {
      name: "Wizard next: Save 0 sets",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
  });

  test("a promoted set turns confirm on, and confirm() saves exactly as Save does", async () => {
    const { onConfirm } = renderEmbedded(hostFooter);
    promotePair();

    const next = screen.getByRole("button", {
      name: "Wizard next: Save 1 sets",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(next);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].items).toHaveLength(1);
  });

  test("cancel() is the dialog's own guarded close", () => {
    const { onClose } = renderEmbedded(hostFooter);

    fireEvent.click(screen.getByRole("button", { name: "Wizard back" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    promotePair();
    fireEvent.click(screen.getByRole("button", { name: "Wizard back" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    const confirm = screen.getByRole("dialog", { name: /Discard/ });
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: /Discard/ })).toBeNull();
  });
});
