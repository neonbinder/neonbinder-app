/**
 * NEO-657 — AddStintEntry with the real CareerTeamEntry beneath it: the
 * prefilled form (Enter on a year adds once and closes it) and the hand-opened
 * one (no draft reported to the host).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";

vi.mock("../../../../convex/_generated/api", () => ({
  api: {
    teams: { pickerCandidates: "teams.pickerCandidates" },
    selectorOptions: { getSelectorOptions: "selectorOptions.getSelectorOptions" },
  },
}));

// One array, as Convex hands back: the form holds the last answer by identity.
const NO_TEAMS: unknown[] = [];
vi.mock("convex/react", () => ({
  useQuery: (_ref: string, args: unknown) => (args === "skip" ? undefined : NO_TEAMS),
}));

import AddStintEntry from "./AddStintEntry";

const SPORT = "sport-1" as unknown as Id<"selectorOptions">;
const LEAF = "leaf-1" as unknown as Id<"selectorOptions">;
const PADRES = "team-pad" as unknown as Id<"teams">;
const prefill = { teamId: PADRES, name: "San Diego Padres", fromYear: 2024, toYear: 2024 };

const GROUP = "New stint for Jackson Merrill, prefilled from the card";

type Opts = {
  prefill?: typeof prefill;
  cleared?: boolean;
  addToCareer?: { prefill: typeof prefill; multi: boolean; describedBy?: string; onPress?: () => void };
};

function element(
  onAdd: () => Promise<boolean>,
  onDraft: () => void,
  onEmptyChange: (empty: boolean) => void,
  opts: Opts,
) {
  return (
    <AddStintEntry
      playerName="Jackson Merrill"
      sportId={SPORT}
      leafId={LEAF}
      disabled={false}
      onAdd={onAdd}
      onDraft={onDraft}
      onEmptyChange={onEmptyChange}
      {...opts}
    />
  );
}

function mount(opts: Opts = {}) {
  const onAdd = vi.fn(async () => true);
  const onDraft = vi.fn();
  const onEmptyChange = vi.fn();
  const view = render(element(onAdd, onDraft, onEmptyChange, opts));
  return {
    onAdd,
    onDraft,
    onEmptyChange,
    /** Re-render the same instance with other props (no remount). */
    rerender: (next: Opts) => view.rerender(element(onAdd, onDraft, onEmptyChange, next)),
    /** Re-render the same instance with a different prefill (no remount). */
    setPrefill: (next: typeof prefill | undefined) =>
      view.rerender(element(onAdd, onDraft, onEmptyChange, { prefill: next })),
  };
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    cb();
    return 0;
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("AddStintEntry (NEO-657)", () => {
  it("Enter on a year field of the prefilled form adds the stint once and closes the form", async () => {
    const { onAdd } = mount({ prefill });
    const from = screen.getByLabelText(/^From year/);
    await act(async () => {
      fireEvent.keyDown(from, { key: "Enter" });
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith({
      name: "San Diego Padres",
      fromYear: 2024,
      toYear: 2024,
      teamId: PADRES,
    });
    expect(screen.queryByLabelText(/^From year/)).toBeNull();
    expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" })).toBeTruthy();
  });

  it("with Manager ticked, the stint it adds is a manager stint (NEO-678)", async () => {
    const { onAdd } = mount({ prefill });
    fireEvent.click(screen.getByRole("checkbox", { name: "Manager for Jackson Merrill" }));
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText(/^From year/), { key: "Enter" });
    });
    expect(onAdd).toHaveBeenCalledWith({
      name: "San Diego Padres",
      fromYear: 2024,
      toYear: 2024,
      role: "manager",
      teamId: PADRES,
    });
  });

  it("a manager prefill opens with the Manager box ticked and adds a manager stint (NEO-715)", async () => {
    const { onAdd } = mount({ prefill: { ...prefill, role: "manager" } as typeof prefill });
    const box = screen.getByRole("checkbox", { name: "Manager for Jackson Merrill" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText(/^From year/), { key: "Enter" });
    });
    expect(onAdd).toHaveBeenCalledWith({
      name: "San Diego Padres",
      fromYear: 2024,
      toYear: 2024,
      role: "manager",
      teamId: PADRES,
    });
  });

  it("with Coach ticked, the stint it adds is a coach stint, and Coach and Manager clear each other (NEO-858)", async () => {
    const { onAdd } = mount({ prefill });
    const manager = () => screen.getByRole("checkbox", { name: "Manager for Jackson Merrill" }) as HTMLInputElement;
    const coach = () => screen.getByRole("checkbox", { name: "Coach for Jackson Merrill" }) as HTMLInputElement;
    fireEvent.click(manager());
    fireEvent.click(coach());
    expect(manager().checked).toBe(false);
    expect(coach().checked).toBe(true);
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText(/^From year/), { key: "Enter" });
    });
    expect(onAdd).toHaveBeenCalledWith({
      name: "San Diego Padres",
      fromYear: 2024,
      toYear: 2024,
      role: "coach",
      teamId: PADRES,
    });
  });

  it("a coach prefill opens with the Coach box ticked and adds a coach stint (NEO-858)", async () => {
    const { onAdd } = mount({ prefill: { ...prefill, role: "coach" } as typeof prefill });
    expect((screen.getByRole("checkbox", { name: "Coach for Jackson Merrill" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Manager for Jackson Merrill" }) as HTMLInputElement).checked).toBe(false);
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText(/^From year/), { key: "Enter" });
    });
    expect(onAdd).toHaveBeenCalledWith({
      name: "San Diego Padres",
      fromYear: 2024,
      toYear: 2024,
      role: "coach",
      teamId: PADRES,
    });
  });

  it("a prefill without a role leaves the Manager box unticked (NEO-715)", () => {
    mount({ prefill });
    const box = screen.getByRole("checkbox", { name: "Manager for Jackson Merrill" }) as HTMLInputElement;
    expect(box.checked).toBe(false);
  });

  it("a hand-opened form reports no draft", async () => {
    const { onDraft } = mount();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }));
    });
    expect(screen.getByLabelText(/^From year/)).toBeTruthy();
    expect(onDraft).not.toHaveBeenCalled();
  });

  it("the auto-opened prefilled form takes focus on From year", () => {
    mount({ prefill });
    expect(document.activeElement).toBe(screen.getByLabelText(/^From year/));
  });

  it("the prefilled form is a named group", () => {
    mount({ prefill });
    expect(screen.getByRole("group", { name: GROUP })).toBeTruthy();
  });

  it("the hand-opened form is not a named group", async () => {
    mount();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }));
    });
    expect(screen.getByLabelText(/^From year/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: GROUP })).toBeNull();
  });

  it("focus returns to '+ Add stint' after + Add on the prefilled form", async () => {
    // A real frame later, as in the browser: the button exists by then.
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
    const { onAdd } = mount({ prefill });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add career team for Jackson Merrill" }));
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }),
      ),
    );
  });

  it("the prefill going away with focus in the form returns focus to '+ Add stint'", async () => {
    const view = mount({ prefill });
    const from = screen.getByLabelText(/^From year/);
    from.focus();
    expect(document.activeElement).toBe(from);
    await act(async () => {
      view.setPrefill(undefined);
    });
    expect(screen.queryByLabelText(/^From year/)).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }),
    );
  });

  it("the prefill going away with focus elsewhere leaves focus alone", async () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    try {
      const view = mount({ prefill });
      outside.focus();
      expect(document.activeElement).toBe(outside);
      await act(async () => {
        view.setPrefill(undefined);
      });
      expect(screen.queryByLabelText(/^From year/)).toBeNull();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it("a prefill arriving later opens the form; going away closes it", async () => {
    const view = mount();
    expect(screen.queryByLabelText(/^From year/)).toBeNull();
    await act(async () => {
      view.setPrefill(prefill);
    });
    expect((screen.getByLabelText(/^From year/) as HTMLInputElement).value).toBe("2024");
    expect(screen.getByRole("group", { name: GROUP })).toBeTruthy();
    await act(async () => {
      view.setPrefill(undefined);
    });
    expect(screen.queryByLabelText(/^From year/)).toBeNull();
    expect(screen.queryByRole("group", { name: GROUP })).toBeNull();
  });

  describe("Add to career and Clear (NEO-842)", () => {
    const gap = { prefill, multi: false };
    const addToCareerButton = () => screen.getByRole("button", { name: "Add to career" });

    it("'Add to career' opens the form prefilled with the gap's stint, and writes nothing", async () => {
      const { onAdd } = mount({ addToCareer: gap });
      expect(screen.queryByRole("button", { name: /\+ Add stint/ })).toBeNull();
      await act(async () => {
        fireEvent.click(addToCareerButton());
      });
      expect(onAdd).not.toHaveBeenCalled();
      expect((screen.getByLabelText(/^From year/) as HTMLInputElement).value).toBe("2024");
      expect((screen.getByLabelText(/^To year/) as HTMLInputElement).value).toBe("2024");
      expect((screen.getByLabelText(/^Career team name/) as HTMLInputElement).value).toBe("San Diego Padres");
      expect(screen.getByRole("group", { name: GROUP })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByLabelText(/^From year/));
    });

    it("an open-ended default (a current-year set) opens with To year empty", async () => {
      mount({ addToCareer: { ...gap, prefill: { teamId: PADRES, name: "San Diego Padres", fromYear: 2026 } } });
      await act(async () => {
        fireEvent.click(addToCareerButton());
      });
      expect((screen.getByLabelText(/^From year/) as HTMLInputElement).value).toBe("2026");
      expect((screen.getByLabelText(/^To year/) as HTMLInputElement).value).toBe("");
    });

    it("is not rendered while the form is open, and the form's + Add reports the stint", async () => {
      const { onAdd, onDraft } = mount({ addToCareer: gap });
      await act(async () => {
        fireEvent.click(addToCareerButton());
      });
      expect(screen.queryByRole("button", { name: "Add to career" })).toBeNull();
      expect(onDraft).toHaveBeenLastCalledWith({ name: "San Diego Padres", fromYear: 2024, toYear: 2024, teamId: PADRES });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Add career team for Jackson Merrill" }));
      });
      expect(onAdd).toHaveBeenCalledTimes(1);
    });

    it("names the player when more than one gap is on the card, and carries the hint's id", () => {
      mount({ addToCareer: { ...gap, multi: true, describedBy: "hint-1" } });
      const button = screen.getByRole("button", { name: "Add to career for Jackson Merrill" });
      expect(button.getAttribute("aria-describedby")).toBe("hint-1");
    });

    it("pressing it tells the host, so a remembered clear is forgotten", async () => {
      const onPress = vi.fn();
      mount({ addToCareer: { ...gap, onPress } });
      await act(async () => {
        fireEvent.click(addToCareerButton());
      });
      expect(onPress).toHaveBeenCalledTimes(1);
    });

    it("without a gap the closed button is '+ Add stint', as before", () => {
      mount();
      expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Add to career" })).toBeNull();
    });

    it("Esc (Enter on an empty form) closes the form with focus on the button that replaced it", async () => {
      vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
      mount({ addToCareer: gap });
      await act(async () => {
        fireEvent.click(addToCareerButton());
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Clear career team for Jackson Merrill" }));
      });
      await act(async () => {
        fireEvent.keyDown(screen.getByLabelText(/^From year/), { key: "Enter" });
      });
      await waitFor(() => expect(document.activeElement).toBe(addToCareerButton()));
    });

    it("Clear empties team, both years and Manager, keeps the form open, and focuses the team box", async () => {
      const { onDraft, onEmptyChange } = mount({ prefill: { ...prefill, role: "manager" } as typeof prefill });
      const clear = screen.getByRole("button", { name: "Clear career team for Jackson Merrill" }) as HTMLButtonElement;
      expect(clear.disabled).toBe(false);
      expect(onEmptyChange).toHaveBeenLastCalledWith(false);
      await act(async () => {
        fireEvent.click(clear);
      });
      expect((screen.getByLabelText(/^Career team name/) as HTMLInputElement).value).toBe("");
      expect((screen.getByLabelText(/^From year/) as HTMLInputElement).value).toBe("");
      expect((screen.getByLabelText(/^To year/) as HTMLInputElement).value).toBe("");
      expect((screen.getByRole("checkbox", { name: "Manager for Jackson Merrill" }) as HTMLInputElement).checked).toBe(false);
      expect((screen.getByRole("checkbox", { name: "Coach for Jackson Merrill" }) as HTMLInputElement).checked).toBe(false);
      expect(document.activeElement).toBe(screen.getByLabelText(/^Career team name/));
      expect(onDraft).toHaveBeenLastCalledWith(null);
      expect(onEmptyChange).toHaveBeenLastCalledWith(true);
      expect(screen.getByRole("group", { name: GROUP })).toBeTruthy();
      expect(clear.disabled).toBe(true);
    });

    it("a form emptied by hand reads empty to the host, exactly like Clear", async () => {
      const { onDraft, onEmptyChange } = mount({ prefill });
      fireEvent.change(screen.getByLabelText(/^Career team name/), { target: { value: "" } });
      fireEvent.change(screen.getByLabelText(/^From year/), { target: { value: "" } });
      expect(onEmptyChange).not.toHaveBeenLastCalledWith(true);
      fireEvent.change(screen.getByLabelText(/^To year/), { target: { value: "" } });
      expect(onEmptyChange).toHaveBeenLastCalledWith(true);
      expect(onDraft).toHaveBeenLastCalledWith(null);
      expect((screen.getByRole("button", { name: "Clear career team for Jackson Merrill" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("refilling a cleared form reports it non-empty and addable again", async () => {
      const { onDraft, onEmptyChange } = mount({ prefill });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Clear career team for Jackson Merrill" }));
      });
      fireEvent.change(screen.getByLabelText(/^From year/), { target: { value: "2020" } });
      expect(onEmptyChange).toHaveBeenLastCalledWith(false);
      expect((screen.getByRole("button", { name: "Clear career team for Jackson Merrill" }) as HTMLButtonElement).disabled).toBe(false);
      expect(onDraft).toHaveBeenLastCalledWith(null);
    });

    it("a hand-opened plain form has Clear, disabled while empty, and reports nothing", async () => {
      const { onEmptyChange } = mount();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }));
      });
      expect((screen.getByRole("button", { name: "Clear career team for Jackson Merrill" }) as HTMLButtonElement).disabled).toBe(true);
      expect(onEmptyChange).not.toHaveBeenCalled();
    });

    it("a remembered clear keeps the form from opening by itself: '+ Add stint' is what shows", async () => {
      const { onEmptyChange } = mount({ prefill, cleared: true });
      expect(screen.queryByLabelText(/^From year/)).toBeNull();
      expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" })).toBeTruthy();
      expect(onEmptyChange).not.toHaveBeenCalled();
    });

    it("a remembered clear also stops a prefill that arrives later from opening the form", async () => {
      const view = mount({ cleared: true });
      await act(async () => {
        view.rerender({ prefill, cleared: true });
      });
      expect(screen.queryByLabelText(/^From year/)).toBeNull();
      expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" })).toBeTruthy();
    });

    it("a prefill that arrives while a hand-opened form is up on a cleared gap closes it, and focus goes to its button", async () => {
      const view = mount({ cleared: true });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }));
      });
      const from = screen.getByLabelText(/^From year/) as HTMLInputElement;
      await act(async () => {
        from.focus();
      });
      expect(document.activeElement).toBe(from);
      await act(async () => {
        view.rerender({ prefill, cleared: true });
      });
      expect(screen.queryByLabelText(/^From year/)).toBeNull();
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" })),
      );
    });
  });
});
