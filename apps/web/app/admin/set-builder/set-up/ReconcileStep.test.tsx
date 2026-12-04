/**
 * NEO-681 — a hosted form's own Close or Cancel never moves the wizard on by
 * itself: only a save that went through does (Next's own press, or the form's
 * Close after it held a notice open). A failed save, a Cancel after a failed
 * sync and a Close with nothing saved stay on the step.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import ReconcileStep from "./ReconcileStep";

const hoisted = vi.hoisted(() => ({
  saveOk: true,
  callsDone: true,
  hang: false,
  busy: false,
  // NEO-729: what the fetch lines subscription answers, and the counts the form was handed.
  lines: [] as unknown[],
  cardCounts: undefined as ReadonlyMap<string, number> | undefined,
}));

vi.mock("convex/react", () => ({
  useQuery: () => ({ lines: hoisted.lines, truncated: false }),
}));

vi.mock("@/components/SetUp/footer-host", () => ({
  StepFooter: ({
    nextLabel,
    onNext,
    onBack,
    fallback,
    held,
    reason,
  }: {
    nextLabel: string;
    onNext: () => void;
    onBack?: () => void;
    fallback?: boolean;
    held?: boolean;
    reason?: string;
  }) =>
    fallback ? (
      <footer aria-label="Fallback">
        {held && reason && <p>{reason}</p>}
        <button type="button" onClick={onNext} aria-disabled={held || undefined}>
          {nextLabel}
        </button>
      </footer>
    ) : (
      <footer>
        {onBack && (
          <button type="button" onClick={onBack}>
            Back
          </button>
        )}
        {held && reason && <p>{reason}</p>}
        <button type="button" onClick={onNext}>
          {nextLabel}
        </button>
      </footer>
    ),
}));

vi.mock("@/components/SetSelector/VariantForm", () => ({
  default: function FakeVariantForm({
    onDone,
    onBusyChange,
    renderFooter,
    cardCounts,
  }: {
    onDone: () => void;
    cardCounts?: ReadonlyMap<string, number>;
    onBusyChange?: (busy: boolean) => void;
    renderFooter: (a: {
      confirm: () => void;
      cancel: () => void;
      canConfirm: boolean;
      confirmLabel: string;
      busy: boolean;
    }) => React.ReactNode;
  }) {
    const [open, setOpen] = useState(true);
    const [busy, setBusy] = useState(false);
    hoisted.cardCounts = cardCounts;
    useEffect(() => {
      onBusyChange?.(hoisted.busy);
    }, [onBusyChange]);
    const confirm = async () => {
      setBusy(true);
      if (hoisted.hang) await new Promise(() => {});
      await Promise.resolve();
      if (hoisted.saveOk) {
        setOpen(false);
        if (hoisted.callsDone) onDone();
      }
      setBusy(false);
    };
    return (
      <div>
        {open && renderFooter({ confirm: () => void confirm(), cancel: onDone, canConfirm: true, confirmLabel: "Save", busy })}
        <button type="button" onClick={onDone}>
          Form close
        </button>
      </div>
    );
  },
}));

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const facts = { insertType: { _id: "vt1" as Id<"selectorOptions"> } } as never;

function renderStep() {
  return render(<ReconcileStep which="inserts" setId={"set1" as Id<"selectorOptions">} facts={facts} go={go} />);
}

/** Lets the save finish, the footer re-render, and the watch's own tick run. */
async function settle() {
  for (let i = 0; i < 2; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

beforeEach(() => {
  hoisted.saveOk = true;
  hoisted.callsDone = true;
  hoisted.hang = false;
  hoisted.busy = false;
  hoisted.lines = [];
  hoisted.cardCounts = undefined;
  go.next.mockClear();
  go.back.mockClear();
});

describe("Reconcile step advance", () => {
  it("stays when the form's own Close is pressed with nothing saved", () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).not.toHaveBeenCalled();
  });

  it("goes on after Next saved", async () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("goes on at the form's Close once a save has gone through and the form held a notice open", async () => {
    hoisted.callsDone = false;
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(go.next).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("does not let a failed save turn a later dismissal into Next", async () => {
    hoisted.saveOk = false;
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).not.toHaveBeenCalled();
    expect(go.back).not.toHaveBeenCalled();
  });

  it("Back still goes back", () => {
    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(go.back).toHaveBeenCalledTimes(1);
  });

  it("says Saving… while a save runs, not that there is nothing to save", async () => {
    hoisted.hang = true;
    renderStep();
    expect(screen.queryByText("Nothing to save yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saving…")).toBeTruthy();
    expect(screen.queryByText("Nothing to save yet.")).toBeNull();
  });
});

describe("Reconcile step while the form is still loading", () => {
  it("holds the step's own Next with a reason, and lets go when the form is done loading", () => {
    hoisted.busy = true;
    const { unmount } = renderStep();
    const fallback = screen.getByRole("contentinfo", { name: "Fallback" });
    expect(fallback.textContent).toContain("Still loading.");
    expect(fallback.querySelector("button")?.getAttribute("aria-disabled")).toBe("true");
    unmount();

    hoisted.busy = false;
    renderStep();
    expect(screen.queryByText("Still loading.")).toBeNull();
  });
});


describe("Reconcile step card counts (NEO-729)", () => {
  it("hands the form each marketplace set's count from the fetch lines, this type's first", () => {
    hoisted.lines = [
      { side: "bsc", kind: "checklist", status: "ok", platformValue: "b1", variantTypeId: "vt1", rowCount: 30 },
      { side: "bsc", kind: "checklist", status: "ok", platformValue: "b1", variantTypeId: "vt1", rowCount: 12 },
      { side: "bsc", kind: "checklist", status: "ok", platformValue: "b1", variantTypeId: "vtOther", rowCount: 99 },
      { side: "sportlots", kind: "checklist", status: "ok", platformValue: "s1", variantTypeId: "vtOther", rowCount: 8 },
      { side: "sportlots", kind: "checklist", status: "failed", platformValue: "s2", variantTypeId: "vt1", rowCount: 5 },
    ];
    renderStep();
    expect(Object.fromEntries(hoisted.cardCounts ?? [])).toEqual({ "bsc:b1": 42, "sportlots:s1": 8 });
  });

  it("hands an empty map while no line has fetched", () => {
    renderStep();
    expect(hoisted.cardCounts?.size).toBe(0);
  });
});
