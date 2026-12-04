/**
 * NEO-306 — the shared set-shape dialog: it fits under the site's sticky
 * header (the title was hidden under it at the 1024×629 E2E viewport), its
 * description is optional, and `ChoiceList` folds a settled answer to one
 * line with a `Change` button, reporting a deliberate pick (click / Enter)
 * apart from arrow-key browsing.
 *
 * The owners' flows (which list folds when, where focus goes next) are
 * covered in `MakeInsertControl.test.tsx` and `MakeParallelControl.test.tsx`.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import React, { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHANGE_LABEL, ChoiceList, SetShapeDialog, type Choice } from "./SetShapeDialog";

afterEach(() => {
  document.querySelectorAll("header[data-test-header]").forEach((h) => h.remove());
});

function dialogProps(overrides: Partial<React.ComponentProps<typeof SetShapeDialog>> = {}) {
  return {
    title: "Make “Red Ink” an insert",
    confirmLabel: "Make it an insert",
    busyLabel: "Moving…",
    busy: false,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

/** A page header pinned to the top edge, `bottom` pixels tall. */
function stickyHeader(bottom: number, position = "sticky") {
  const header = document.createElement("header");
  header.setAttribute("data-test-header", "");
  header.style.position = position;
  header.getBoundingClientRect = () =>
    ({ top: 0, bottom, left: 0, right: 1024, width: 1024, height: bottom, x: 0, y: 0 }) as DOMRect;
  document.body.prepend(header);
}

describe("SetShapeDialog — fits under the site header", () => {
  it("pads the overlay's top by the sticky header's bottom plus the 1rem margin", () => {
    stickyHeader(78);
    render(<SetShapeDialog {...dialogProps()} />);
    expect(screen.getByRole("dialog").style.paddingTop).toBe("94px");
  });

  it("ignores a header that scrolls with the page", () => {
    stickyHeader(78, "static");
    render(<SetShapeDialog {...dialogProps()} />);
    expect(screen.getByRole("dialog").style.paddingTop).toBe("16px");
  });

  it("re-measures when the viewport resizes (a phone's header wraps taller)", () => {
    stickyHeader(78);
    render(<SetShapeDialog {...dialogProps()} />);
    document.querySelector<HTMLElement>("header[data-test-header]")!.getBoundingClientRect = () =>
      ({ top: 0, bottom: 120 }) as DOMRect;
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("dialog").style.paddingTop).toBe("136px");
  });

  it("the panel is bounded by what the overlay leaves, with only the middle scrolling", () => {
    render(<SetShapeDialog {...dialogProps({ preview: <p>Bowman › Insert</p> })} />);
    const heading = screen.getByRole("heading", { name: "Make “Red Ink” an insert" });
    const panel = heading.parentElement!.parentElement!;
    expect(panel.className).toContain("max-h-full");
    expect(panel.className).not.toContain("90vh");
    // Title block, then the one scroller, then the pinned preview and buttons.
    const [, body] = Array.from(panel.children) as HTMLElement[];
    expect(body.className).toContain("overflow-y-auto");
  });
});

describe("SetShapeDialog — description is optional", () => {
  it("with none, renders no paragraph and no aria-describedby", () => {
    render(<SetShapeDialog {...dialogProps()} />);
    expect(screen.getByRole("dialog").getAttribute("aria-describedby")).toBeNull();
  });

  it("with one, describes the dialog by it, and by a refusal too", () => {
    render(<SetShapeDialog {...dialogProps({ description: "Lifts it out.", error: "Nope." })} />);
    const ids = (screen.getByRole("dialog").getAttribute("aria-describedby") ?? "").split(" ");
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Lifts it out.",
      "Nope.",
    ]);
  });
});

const CHOICES: Choice[] = [
  { id: "a", label: "Bowman", ariaLabel: "Insert of Bowman" },
  { id: "b", label: "Bowman Chrome", ariaLabel: "Insert of Bowman Chrome" },
];

/** A ChoiceList owner that folds on a pick and unfolds on Change. */
function Harness({ onPick }: { onPick?: (id: string) => void }) {
  const [selected, setSelected] = useState("a");
  const [folded, setFolded] = useState(true);
  return (
    <ChoiceList
      legend="Insert of"
      choices={CHOICES}
      selectedId={selected}
      onSelect={setSelected}
      onPick={(id) => {
        onPick?.(id);
        setFolded(true);
      }}
      filterLabel="Find a set"
      collapsed={folded}
      changeLabel="Change insert of"
      onExpand={() => setFolded(false)}
    />
  );
}

describe("ChoiceList — folding", () => {
  it("folded, it is one line of text and a Change button, not a radio group", () => {
    render(<Harness />);
    expect(screen.getByText("Insert of: Bowman")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    const change = screen.getByRole("button", { name: "Change insert of" });
    expect(change.textContent).toBe(CHANGE_LABEL);
    expect(change.getAttribute("id")).toBeNull();
  });

  it("Change (click or a synthetic Enter) unfolds it with the choice still checked", () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Change insert of" }), { key: "Enter" });
    expect(screen.getByRole("radiogroup", { name: "Insert of" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Insert of Bowman" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("a click or Enter is a pick; an arrow key is not", () => {
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    fireEvent.click(screen.getByRole("button", { name: "Change insert of" }));
    fireEvent.keyDown(screen.getByRole("radio", { name: "Insert of Bowman" }), { key: "ArrowDown" });
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByRole("radiogroup", { name: "Insert of" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("radio", { name: "Insert of Bowman Chrome" }), {
      key: "Enter",
    });
    expect(onPick).toHaveBeenCalledWith("b");
    expect(screen.getByText("Insert of: Bowman Chrome")).toBeTruthy();
  });

  it("never folds while nothing is chosen", () => {
    render(
      <ChoiceList
        legend="Insert of"
        choices={CHOICES}
        selectedId={null}
        onSelect={vi.fn()}
        filterLabel="Find a set"
        collapsed
        changeLabel="Change insert of"
        onExpand={vi.fn()}
      />,
    );
    expect(screen.getByRole("radiogroup", { name: "Insert of" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change insert of" })).toBeNull();
  });

  it("takeFocus lands on Change when folded and on the checked radio when open, once", () => {
    const onTookFocus = vi.fn();
    const props = {
      legend: "Insert of",
      choices: CHOICES,
      selectedId: "b",
      onSelect: vi.fn(),
      filterLabel: "Find a set",
      changeLabel: "Change insert of",
      onExpand: vi.fn(),
      takeFocus: true,
      onTookFocus,
    };
    const { rerender } = render(<ChoiceList {...props} collapsed />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change insert of" }));
    rerender(<ChoiceList {...props} collapsed={false} />);
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Insert of Bowman Chrome" }));
    expect(onTookFocus).toHaveBeenCalled();
  });
});

describe("ChoiceList — unavailable choices", () => {
  const base = {
    legend: "Where it goes",
    selectedId: null,
    onSelect: vi.fn(),
    filterLabel: "Find one",
  };

  it("says each unavailable row's reason under that row, tied to it by aria-describedby", () => {
    const choices: Choice[] = [
      { id: "a", label: "Alpha", ariaLabel: "Add to Alpha" },
      { id: "b", label: "Beta", ariaLabel: "Add to Beta", unavailable: "Already linked" },
      { id: "c", label: "Gamma", ariaLabel: "Add to Gamma", unavailable: "Would make it a parallel" },
    ];
    render(<ChoiceList {...base} choices={choices} />);
    const beta = screen.getByRole("radio", { name: "Add to Beta" });
    const gamma = screen.getByRole("radio", { name: "Add to Gamma" });
    expect(beta.getAttribute("aria-disabled")).toBe("true");
    const reason = screen.getByText("Already linked");
    expect(beta.nextElementSibling).toBe(reason);
    expect(beta.getAttribute("aria-describedby")).toBe(reason.id);
    expect(gamma.getAttribute("aria-describedby")).toBe(screen.getByText("Would make it a parallel").id);
    // Not repeated as a tooltip or as the word "unavailable".
    expect(beta.getAttribute("title")).toBeNull();
    expect(screen.queryByText("unavailable")).toBeNull();
    expect(screen.getByRole("radio", { name: "Add to Alpha" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("an owner-supplied reasonId lands on the row's reason", () => {
    const choices: Choice[] = [
      { id: "a", label: "Alpha", ariaLabel: "Add to Alpha" },
      { id: "b", label: "Beta", ariaLabel: "Add to Beta", unavailable: "Name taken", reasonId: "mine" },
    ];
    render(<ChoiceList {...base} choices={choices} />);
    expect(screen.getByText("Name taken").id).toBe("mine");
    expect(screen.getByRole("radio", { name: "Add to Beta" }).getAttribute("aria-describedby")).toBe("mine");
  });

  it("when every row is unavailable for one reason it is left to the owner's note, and stays a tooltip", () => {
    const choices: Choice[] = [
      { id: "a", label: "Alpha", ariaLabel: "Add to Alpha", unavailable: "Already holds the link" },
      { id: "b", label: "Beta", ariaLabel: "Add to Beta", unavailable: "Already holds the link" },
    ];
    render(<ChoiceList {...base} choices={choices} />);
    expect(screen.queryByText("Already holds the link")).toBeNull();
    const alpha = screen.getByRole("radio", { name: "Add to Alpha" });
    expect(alpha.getAttribute("title")).toBe("Already holds the link");
    expect(alpha.getAttribute("aria-describedby")).toBeNull();
  });

  it("a reason the owner says once is left off the rows that carry it, when two or more do", () => {
    const choices: Choice[] = [
      { id: "a", label: "Alpha", ariaLabel: "Add to Alpha" },
      { id: "b", label: "Beta", ariaLabel: "Add to Beta", unavailable: "Would make it a parallel" },
      { id: "c", label: "Gamma", ariaLabel: "Add to Gamma", unavailable: "Would make it a parallel" },
      { id: "d", label: "Delta", ariaLabel: "Add to Delta", unavailable: "Already linked" },
    ];
    render(<ChoiceList {...base} choices={choices} reasonSaidOnce="Would make it a parallel" />);
    expect(screen.queryByText("Would make it a parallel")).toBeNull();
    expect(screen.getByText("Already linked")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Add to Beta" }).getAttribute("aria-describedby")).toBeNull();
    expect(screen.getAllByText("unavailable")).toHaveLength(2);
  });

  it("a reason line sits inside its row's block, under the radio, as a caption", () => {
    const choices: Choice[] = [
      { id: "a", label: "Alpha", ariaLabel: "Add to Alpha" },
      { id: "b", label: "Beta", ariaLabel: "Add to Beta", unavailable: "Already linked" },
    ];
    render(<ChoiceList {...base} choices={choices} />);
    const beta = screen.getByRole("radio", { name: "Add to Beta" });
    const reason = screen.getByText("Already linked");
    expect(reason.parentElement).toBe(beta.parentElement);
    expect(reason.className).not.toMatch(/opacity/);
  });

  it("a lone unavailable row still says why", () => {
    render(
      <ChoiceList
        {...base}
        choices={[{ id: "a", label: "Alpha", ariaLabel: "Add to Alpha", unavailable: "Nothing here yet" }]}
      />,
    );
    expect(screen.getByText("Nothing here yet")).toBeTruthy();
  });
});

describe("ChoiceList — folded and filter words", () => {
  const choices: Choice[] = [
    { id: "a", label: "Parallel", ariaLabel: "Parallel, X" },
    {
      id: "b",
      label: "Add to insert Mojo",
      foldedLabel: "part of insert Mojo",
      filterText: "Mojo",
      ariaLabel: "Add to insert Mojo, X",
    },
  ];

  it("the folded line uses foldedLabel when a choice has one", () => {
    render(
      <ChoiceList
        legend="File as"
        choices={choices}
        selectedId="b"
        onSelect={vi.fn()}
        filterLabel="Find"
        collapsed
        onExpand={vi.fn()}
        changeLabel="Change"
      />,
    );
    expect(screen.getByText("File as: part of insert Mojo")).toBeTruthy();
  });

  it("the filter matches filterText instead of the visible label", () => {
    const many: Choice[] = [
      ...choices,
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `x${i}`,
        label: `Filler ${i}`,
        ariaLabel: `Filler ${i}`,
      })),
    ];
    render(<ChoiceList legend="File as" choices={many} selectedId="a" onSelect={vi.fn()} filterLabel="Find" />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find" }), { target: { value: "add to" } });
    expect(screen.queryByRole("radio", { name: "Add to insert Mojo, X" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find" }), { target: { value: "mojo" } });
    expect(screen.getByRole("radio", { name: "Add to insert Mojo, X" })).toBeTruthy();
  });
});
