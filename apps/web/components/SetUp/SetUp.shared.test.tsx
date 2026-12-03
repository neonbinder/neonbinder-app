/**
 * NEO-681 — the Set Up wizard's shared pieces: the step order (skipped steps
 * stepped over), the one-footer host (a step's own footer yields to a hosted
 * dialog's), and the Fetch ledger (a side a line does not have stays empty;
 * a failed side has its own Retry).
 */
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import FetchLedger, { fetchHeading, fetchedLineCount, type FetchLedgerLine } from "./FetchLedger";
import { FooterHostProvider, StepFooter } from "./footer-host";
import { STEP_KEYS, nextStepKey, previousStepKey, type StepKey } from "./steps";
import { ChoiceChip } from "./ui";

describe("step order", () => {
  it("steps over a skipped step in both directions", () => {
    const skipped = { inserts: "Not in this set", group: "Not in this set" };
    expect(nextStepKey("base", skipped)).toBe("parallels");
    expect(nextStepKey("parallels", {})).toBe("group");
    expect(nextStepKey("parallels", { group: "Not in this set" })).toBe("attributes");
    expect(previousStepKey("parallels", skipped)).toBe("base");
    expect(previousStepKey("attributes", skipped)).toBe("parallels");
  });

  it("goes past the steps the rail shows checked, to the first that still needs the admin (NEO-724)", () => {
    const done = new Set<StepKey>(["checklist", "fetch", "base", "parallels"]);
    expect(nextStepKey("checklist", {}, done)).toBe("inserts");
    expect(nextStepKey("inserts", {}, done)).toBe("group");
    // A checked step that is also skipped is passed once, not twice.
    expect(nextStepKey("inserts", { group: "Not in this set" }, done)).toBe("attributes");
  });

  it("lands on Build when every following step is checked, and never on the step it leaves", () => {
    const all = new Set<StepKey>(STEP_KEYS);
    expect(nextStepKey("checklist", {}, all)).toBe("build");
    expect(nextStepKey("attributes", {}, all)).toBe("build");
    expect(nextStepKey("build", {}, all)).toBeNull();
    // The leaving step's own mark is irrelevant: it is not after itself.
    expect(nextStepKey("base", {}, new Set<StepKey>(["base"]))).toBe("inserts");
  });

  it("ends at Build and starts at Checklist", () => {
    expect(nextStepKey("build", {})).toBeNull();
    expect(previousStepKey("checklist", {})).toBeNull();
    expect(STEP_KEYS).toEqual([
      "checklist",
      "fetch",
      "base",
      "inserts",
      "parallels",
      "group",
      "attributes",
      "build",
    ]);
  });
});

function Host({ hosted, onFallback, onHosted }: { hosted: boolean; onFallback: () => void; onHosted: () => void }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <FooterHostProvider value={{ slot, goBack: null, setEnter: () => {} }}>
      <div>
        <StepFooter fallback nextLabel="Next" onNext={onFallback} first />
        {hosted && <StepFooter nextLabel="Save 4 sets" onNext={onHosted} first />}
      </div>
      <div ref={setSlot} />
    </FooterHostProvider>
  );
}

describe("footer host", () => {
  it("draws the step's own footer alone, then yields to a hosted dialog's", () => {
    const onFallback = vi.fn();
    const onHosted = vi.fn();
    const { rerender } = render(<Host hosted={false} onFallback={onFallback} onHosted={onHosted} />);
    expect(screen.getAllByRole("button", { name: "Next" })).toHaveLength(1);

    rerender(<Host hosted onFallback={onFallback} onHosted={onHosted} />);
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save 4 sets" }));
    expect(onHosted).toHaveBeenCalledTimes(1);
    expect(onFallback).not.toHaveBeenCalled();

    rerender(<Host hosted={false} onFallback={onFallback} onHosted={onHosted} />);
    expect(screen.getAllByRole("button", { name: "Next" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Save 4 sets" })).toBeNull();
  });
});

describe("Fetch ledger", () => {
  const lines: FetchLedgerLine[] = [
    { key: "a", name: "Base", bsc: { status: "fetched", text: "200 cards" } },
    { key: "b", name: "Prospects", sl: { status: "failed", text: "Didn't answer", onRetry: vi.fn() } },
    { key: "c", name: "Chrome", bsc: { status: "waiting", text: "After Map Base" }, sl: { status: "skipped", text: "Skipped" } },
  ];

  it("names each side's state and gives only a failed side its Retry", () => {
    render(<FetchLedger heading="Fetching 1 of 3" lines={lines} />);
    expect(screen.getByRole("list", { name: "Fetch results" })).toBeTruthy();
    expect(screen.getByText("200 cards", { exact: false })).toBeTruthy();
    expect(screen.getByText("After Map Base", { exact: false })).toBeTruthy();
    const retries = screen.getAllByRole("button", { name: /^Retry/ });
    expect(retries).toHaveLength(1);
    expect(retries[0].getAttribute("aria-label")).toBe("Retry SportLots for Prospects");
    fireEvent.click(retries[0]);
    expect(lines[1].sl?.onRetry).toHaveBeenCalledTimes(1);
  });

  it("draws its sleeve strip for several lines, never for a lone one", () => {
    const { container, rerender } = render(<FetchLedger heading="Fetching 1 of 3" lines={lines} />);
    expect(container.querySelectorAll("[title]")).toHaveLength(3);
    rerender(<FetchLedger heading="Nothing to fetch" lines={lines.slice(0, 1)} />);
    expect(container.querySelectorAll("[title]")).toHaveLength(0);
  });

  it("counts a row done only when none of its sides is waiting, fetching or failed", () => {
    expect(fetchedLineCount(lines)).toBe(1);
    expect(fetchedLineCount([{ key: "x", name: "X", bsc: { status: "skipped", text: "Skipped" } }])).toBe(1);
  });

  it("words the headline for running, partly failed and finished", () => {
    expect(fetchHeading({ running: true, failed: 0, done: 2, total: 5 })).toBe("Fetching 2 of 5");
    expect(fetchHeading({ running: false, failed: 1, done: 4, total: 5 })).toBe("Fetched 4 of 5");
    expect(fetchHeading({ running: false, failed: 0, done: 5, total: 5 })).toBe("Fetched");
  });
});

describe("toggle chip", () => {
  it("draws an unpressed chip's edge in the control role (3:1), not the decorative rule", () => {
    render(
      <>
        <ChoiceChip pressed={false} onClick={() => {}}>
          Off
        </ChoiceChip>
        <ChoiceChip pressed onClick={() => {}}>
          On
        </ChoiceChip>
      </>,
    );
    const off = screen.getByRole("button", { name: "Off" });
    expect(off.className).toContain("border-control");
    expect(off.className).not.toContain("border-rule-strong");
    expect(off.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "On" }).className).toContain("border-neon-blue-text");
  });
});

