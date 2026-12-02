/**
 * NEO-681 — the wizard footer: Back on the left, one primary Next on the
 * right, held (never `disabled`) on a real blocker, and Enter pressing Next
 * only where Enter does not already mean something else.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import WizardFooter, { useWizardEnter } from "./WizardFooter";

describe("WizardFooter", () => {
  it("draws Back and the primary action, and each runs its own handler", () => {
    const onBack = vi.fn();
    const onNext = vi.fn();
    render(<WizardFooter onBack={onBack} nextLabel="Build it" onNext={onNext} />);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("leaves Back out on a first step, and keeps Next", () => {
    render(<WizardFooter nextLabel="Next" onNext={() => {}} />);
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
  });

  it("holds Next with aria-disabled, says why, and swallows the press", () => {
    const onNext = vi.fn();
    render(<WizardFooter nextLabel="Next" onNext={onNext} held reason="Fetching from the marketplaces…" />);
    const next = screen.getByRole("button", { name: "Next" });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(next.hasAttribute("disabled")).toBe(false);
    expect(screen.getByText("Fetching from the marketplaces…")).toBeTruthy();
    expect(next.getAttribute("aria-describedby")).toBe(screen.getByText("Fetching from the marketplaces…").id);
    fireEvent.click(next);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("says nothing about a hold that is not on", () => {
    render(<WizardFooter nextLabel="Next" onNext={() => {}} reason="Pick a set to go on." />);
    expect(screen.queryByText("Pick a set to go on.")).toBeNull();
    expect(screen.getByRole("button", { name: "Next" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("draws a pink Skip immediately before Next, and it runs onSkip, not onNext", () => {
    const onSkip = vi.fn();
    const onNext = vi.fn();
    render(<WizardFooter nextLabel="Next" onNext={onNext} held skip={{ onSkip }} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Skip", "Next"]);
    fireEvent.click(buttons[0]);
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("names Skip by its own label and draws none without the prop", () => {
    const { rerender } = render(<WizardFooter nextLabel="Next" onNext={() => {}} skip={{ label: "Pass", onSkip: () => {} }} />);
    expect(screen.getByRole("button", { name: "Pass" })).toBeTruthy();
    rerender(<WizardFooter nextLabel="Next" onNext={() => {}} />);
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
  });
});

function Harness({ onNext, enabled = true, modal = false }: { onNext: () => void; enabled?: boolean; modal?: boolean }) {
  useWizardEnter(onNext, enabled);
  return (
    <div>
      <input aria-label="A field" />
      <button type="button">A button</button>
      <h2 tabIndex={-1}>Heading</h2>
      {modal && <div role="dialog" aria-modal="true" aria-label="Nested" />}
    </div>
  );
}

describe("useWizardEnter", () => {
  it("presses Next on Enter from the heading", () => {
    const onNext = vi.fn();
    render(<Harness onNext={onNext} />);
    fireEvent.keyDown(screen.getByRole("heading", { name: "Heading" }), { key: "Enter" });
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter alone in a text field and on a control that answers it", () => {
    const onNext = vi.fn();
    render(<Harness onNext={onNext} />);
    fireEvent.keyDown(screen.getByLabelText("A field"), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("button", { name: "A button" }), { key: "Enter" });
    expect(onNext).not.toHaveBeenCalled();
  });

  it("leaves Enter alone with a modifier, while composing, or when switched off", () => {
    const onNext = vi.fn();
    const { rerender } = render(<Harness onNext={onNext} />);
    const heading = screen.getByRole("heading", { name: "Heading" });
    fireEvent.keyDown(heading, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(heading, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(heading, { key: "Enter", isComposing: true });
    rerender(<Harness onNext={onNext} enabled={false} />);
    fireEvent.keyDown(heading, { key: "Enter" });
    expect(onNext).not.toHaveBeenCalled();
  });

  it("leaves Enter to a nested dialog while one is open", () => {
    const onNext = vi.fn();
    render(<Harness onNext={onNext} modal />);
    fireEvent.keyDown(screen.getByRole("heading", { name: "Heading" }), { key: "Enter" });
    expect(onNext).not.toHaveBeenCalled();
  });

  it("leaves Enter alone during a drag", () => {
    const onNext = vi.fn();
    render(
      <>
        <Harness onNext={onNext} />
        <div aria-roledescription="draggable" aria-pressed="true" />
      </>,
    );
    fireEvent.keyDown(screen.getByRole("heading", { name: "Heading" }), { key: "Enter" });
    expect(onNext).not.toHaveBeenCalled();
  });
});
