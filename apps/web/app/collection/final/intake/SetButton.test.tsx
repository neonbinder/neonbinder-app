/**
 * NEO-781 — the demo Add cards tab's set pick follows the drill live, like the
 * real one: a pick the drill points at commits 800 ms after the last change,
 * and the demo's seed set (what the panel opens on) counts as committed.
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SetButton from "./SetButton";

const mocks = vi.hoisted(() => ({
  checklist: { id: "seed-variant", name: "Base" } as { id: string; name: string } | null,
  title: "2024 Topps Chrome Base" as string | null,
  /** What the drill points at above a checklist. */
  wideTitle: null as string | null,
  /** What "Drill elsewhere" moves the drill to. */
  next: { checklist: { id: "other-variant", name: "Refractor" }, title: "2024 Topps Chrome Refractor" },
}));

vi.mock("../data/store", () => ({
  useCard: () => ({ set: { id: "s1" }, variant: { path: { typeId: "t1", variantId: "seed-variant", subVariantId: null } } }),
}));
vi.mock("../catalog/useDrillState", () => ({
  useDrillState: () => ({
    checklist: mocks.checklist,
    checklistTitle: mocks.title,
    title: mocks.title ?? mocks.wideTitle,
    drill: { set: mocks.wideTitle },
    columns: [],
    pending: false,
  }),
}));
vi.mock("../catalog/Cascade", () => ({
  default: ({ onDrill }: { onDrill: (next: object) => void }) => (
    <>
      <button
        type="button"
        onClick={() => {
          mocks.checklist = mocks.next.checklist;
          mocks.title = mocks.next.title;
          onDrill({});
        }}
      >
        Drill elsewhere
      </button>
      <button
        type="button"
        onClick={() => {
          mocks.checklist = null;
          mocks.title = null;
          onDrill({});
        }}
      >
        Drill up
      </button>
      <button
        type="button"
        onClick={() => {
          mocks.checklist = null;
          mocks.title = null;
          mocks.wideTitle = "2024 Topps Chrome";
          onDrill({});
        }}
      >
        Drill to the set
      </button>
    </>
  ),
}));

const onPick = vi.fn();

function Harness() {
  const [open, setOpen] = useState(false);
  return <SetButton open={open} onOpenChange={setOpen} onPick={onPick} />;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.checklist = { id: "seed-variant", name: "Base" };
  mocks.title = "2024 Topps Chrome Base";
  mocks.wideTitle = null;
  mocks.next = { checklist: { id: "other-variant", name: "Refractor" }, title: "2024 Topps Chrome Refractor" };
  onPick.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const openPanel = () => fireEvent.click(screen.getByRole("button", { name: /^Set: / }));
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("demo SetButton settles live (NEO-781)", () => {
  it("opening the panel on the seed set commits nothing", () => {
    render(<Harness />);
    openPanel();
    wait(5000);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("a drill to another variant commits after 800 ms, with the panel still open", () => {
    render(<Harness />);
    openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Drill elsewhere" }));
    wait(799);
    expect(onPick).not.toHaveBeenCalled();
    wait(1);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ title: "2024 Topps Chrome Refractor", variant: "Refractor", wide: false }));
    expect(screen.getByRole("button", { name: "Drill elsewhere" })).toBeTruthy();
    expect(screen.getByText("Cards are matched in 2024 Topps Chrome Refractor.")).toBeTruthy();
  });

  it("the status is emptied 5 s after it is said and is empty when the panel opens again", () => {
    render(<Harness />);
    openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Drill elsewhere" }));
    wait(800);
    const line = "Cards are matched in 2024 Topps Chrome Refractor.";
    expect(screen.queryByText(line)).not.toBeNull();
    wait(4999);
    expect(screen.queryByText(line)).not.toBeNull();
    wait(1);
    expect(screen.queryByText(line)).toBeNull();
    // Said again, then the panel closes and opens inside the 5 s: nothing is replayed.
    mocks.next = { checklist: { id: "third-variant", name: "Prizm" }, title: "2024 Topps Chrome Prizm" };
    fireEvent.click(screen.getByRole("button", { name: "Drill elsewhere" }));
    wait(800);
    expect(screen.queryByText("Cards are matched in 2024 Topps Chrome Prizm.")).not.toBeNull();
    openPanel();
    openPanel();
    expect(screen.queryByText(/^Cards are matched in/)).toBeNull();
  });

  it("closing the panel with a pick pending commits it at once", () => {
    render(<Harness />);
    openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Drill elsewhere" }));
    openPanel();
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});

describe("demo SetButton's Use button and the still-matching line (NEO-781)", () => {
  it("the Use button names the full checklist title, the same as the Set button", () => {
    render(<Harness />);
    openPanel();
    expect(screen.getByRole("button", { name: "Use 2024 Topps Chrome Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set: 2024 Topps Chrome Base" })).toBeTruthy();
  });

  it("says what the run is still matching in while the drill sits above a variant, and only then", () => {
    render(<Harness />);
    openPanel();
    expect(screen.queryByText(/^Still matching in/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Drill up" }));
    expect(screen.getByText("Still matching in 2024 Topps Chrome Base.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();

    // A new variant lands; going back up names it.
    fireEvent.click(screen.getByRole("button", { name: "Drill elsewhere" }));
    wait(800);
    fireEvent.click(screen.getByRole("button", { name: "Drill up" }));
    expect(screen.getByText("Still matching in 2024 Topps Chrome Refractor.")).toBeTruthy();
  });

  it("says nothing when the run has no set yet", () => {
    mocks.checklist = null;
    mocks.title = null;
    render(<Harness />);
    openPanel();
    expect(screen.queryByText(/^Still matching in/)).toBeNull();
  });
});

describe("demo SetButton above a single checklist (NEO-939)", () => {
  it("waits for Use: nothing is committed by standing still or by closing the panel", () => {
    render(<Harness />);
    openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Drill to the set" }));
    wait(5000);
    expect(screen.getByText("Still matching in 2024 Topps Chrome Base.")).toBeTruthy();
    openPanel();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("Use gives the run the wide pick, folds the panel and names it on the Set button", () => {
    render(<Harness />);
    openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Drill to the set" }));
    fireEvent.click(screen.getByRole("button", { name: "Use 2024 Topps Chrome" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith({ title: "2024 Topps Chrome", variant: null, checklistId: null, wide: true });
    expect(screen.queryByRole("button", { name: "Drill to the set" })).toBeNull();
    expect(screen.getByRole("button", { name: "Set: 2024 Topps Chrome" })).toBeTruthy();
    openPanel();
    expect(screen.queryByText(/^Still matching in/)).toBeNull();
  });
});
