/**
 * NEO-854 — Group Parallels suggests a parallel only when the two inserts'
 * card counts allow it. The wizard step is strict (both counts known and
 * equal); the Set Builder popup drops only a known mismatch. A suggestion made
 * on counts the server later disagrees with is not applied.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ConvexError } from "convex/values";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { Id } from "../../convex/_generated/dataModel";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    selectorOptions: {
      getInsertTreeByVariantType: "getInsertTreeByVariantType",
      applyParallelGroupings: "applyParallelGroupings",
    },
  },
}));

const mockApply = vi.fn();
let tree: unknown;

vi.mock("convex/react", () => ({
  useMutation: () => mockApply,
  useQuery: (ref: string) => (ref === "getInsertTreeByVariantType" ? tree : undefined),
}));

/** The real `chunkGroupingPlan`, forced to a small limit only while a test sets one. */
let forcedChunkLimit: number | undefined;
vi.mock("../../convex/parallelGroupingPlan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../convex/parallelGroupingPlan")>();
  return {
    ...actual,
    chunkGroupingPlan: (plan: Parameters<typeof actual.chunkGroupingPlan>[0], limit?: number) =>
      actual.chunkGroupingPlan(plan, forcedChunkLimit ?? limit),
  };
});

/** A hand on the drag handlers, so a test can hold a drag open while counts change. */
const dnd: { onDragStart?: (e: { active: { id: string } }) => void; onDragCancel?: () => void } = {};
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  const Real = actual.DndContext;
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof Real>) => {
      dnd.onDragStart = props.onDragStart as typeof dnd.onDragStart;
      dnd.onDragCancel = props.onDragCancel as typeof dnd.onDragCancel;
      return <Real {...props} />;
    },
  };
});

let popupState = { counts: new Map<string, number>(), settled: true };
const popupHook = vi.fn((..._args: unknown[]) => popupState);
vi.mock("../SetUp/useRowCardCounts", () => ({
  useRowCardCountState: (...args: unknown[]) => popupHook(...args),
}));

import ParallelGroupingModal, {
  emptyGroupingState,
  groupingReducer,
  type GroupingCountCheck,
  type GroupingState,
} from "./ParallelGroupingModal";
import type { DialogFooterActions } from "../modules/DialogFrame";

const VARIANT_TYPE_ID = "vt1" as Id<"selectorOptions">;
const SET_ID = "set1" as Id<"selectorOptions">;

const ANGRY = "Angry Runs";
const ANGRY_AU = "Angry Runs Autographs";
const STADIUM = "Stadium Credentials";
const STADIUM_AU = "Stadium Credentials Autographs";
const STADIUM_BF = "Stadium Credentials Autographs Black Foil";

const flat = (...values: string[]) => values.map((v) => ({ insert: { _id: v, value: v }, parallels: [] }));

const check = (
  counts: Record<string, number>,
  mode: GroupingCountCheck["mode"] = "strict",
  settled = true,
): GroupingCountCheck => ({ mode, counts: new Map(Object.entries(counts)), settled });

function ui(props: Partial<React.ComponentProps<typeof ParallelGroupingModal>>, onClose = vi.fn()) {
  return (
    <Theme>
      <ParallelGroupingModal
        isOpen
        onClose={onClose}
        variantTypeId={VARIANT_TYPE_ID}
        presentation="embedded"
        {...props}
      />
    </Theme>
  );
}

const accept = () => screen.queryByText(/Accept all suggestions/);
const box = (name: string) => screen.getByRole("group", { name: `Parallels of "${name}"` });
const save = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Save \d+ change/ }));
  });

beforeEach(() => {
  mockApply.mockReset();
  mockApply.mockResolvedValue({ success: true, promoted: 0, demoted: 0, reparented: 0, skipped: [] });
  popupState = { counts: new Map(), settled: true };
  popupHook.mockClear();
  forcedChunkLimit = undefined;
});

afterEach(async () => {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
});

describe("ParallelGroupingModal — suggestions follow the card counts (NEO-854)", () => {
  test("Angry Runs 20 / Angry Runs Autographs 10: not Suggested, not counted, no Accept all", () => {
    tree = flat(ANGRY, ANGRY_AU);
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 10 }) }));

    expect(accept()).toBeNull();
    expect(screen.getByText("No changes yet")).toBeTruthy();
    // Both stay top-level inserts, each with an empty box.
    expect(within(box(ANGRY)).getByText("drop here")).toBeTruthy();
    expect(within(box(ANGRY_AU)).getByText("drop here")).toBeTruthy();
  });

  test("Stadium Credentials 30 / Autographs 18 / Autographs Black Foil 18: one suggestion, under the Autographs", () => {
    tree = flat(STADIUM, STADIUM_AU, STADIUM_BF);
    render(ui({ countCheck: check({ [STADIUM]: 30, [STADIUM_AU]: 18, [STADIUM_BF]: 18 }) }));

    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(STADIUM_AU)).getByText("1 parallel")).toBeTruthy();
    expect(within(box(STADIUM)).getByText("drop here")).toBeTruthy();
  });

  test("equal counts on unrelated names suggest nothing", () => {
    tree = flat("Angry Runs", "Slick Swings");
    render(ui({ countCheck: check({ "Angry Runs": 20, "Slick Swings": 20 }) }));
    expect(accept()).toBeNull();
  });

  test("strict (the wizard): a missing count suggests nothing", () => {
    tree = flat(ANGRY, ANGRY_AU);
    render(ui({ countCheck: check({ [ANGRY]: 20 }, "strict") }));
    expect(accept()).toBeNull();
  });

  test("the popup's rule: a missing count still suggests by name, a known mismatch does not", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { unmount } = render(ui({ countCheck: check({ [ANGRY]: 20 }, "mismatch") }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    unmount();

    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 10 }, "mismatch") }));
    expect(accept()).toBeNull();
  });

  test("with no counts handed in the dialog suggests every name match, as it always did", () => {
    tree = flat(ANGRY, ANGRY_AU);
    render(ui({}));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
  });
});

describe("ParallelGroupingModal — counts still loading (NEO-854)", () => {
  test("nothing is suggested until the counts settle, then the suggestions appear", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const loading = check({}, "strict", false);
    const { rerender } = render(ui({ countCheck: loading }));
    expect(accept()).toBeNull();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
  });

  test("the operator can place a row by hand meanwhile, and the late counts never move it", () => {
    tree = flat(ANGRY, ANGRY_AU, "Angry Runs Gold");
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));

    // By hand: Autographs under Angry Runs, though their counts will differ.
    fireEvent.click(screen.getByText(ANGRY_AU));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));
    expect(screen.getByText("1 promotions, 0 demotions".replace("1 promotions", "1 promotion"))).toBeTruthy();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 10, "Angry Runs Gold": 20 }) }));

    // The hand placement stays; Gold (20 = 20) is suggested around it.
    expect(within(box(ANGRY)).getByText("2 parallels")).toBeTruthy();
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
  });

  test("a row the operator took out stays out when the counts arrive", () => {
    tree = [
      { insert: { _id: ANGRY, value: ANGRY }, parallels: [{ _id: "p", value: "Angry Runs Gold" }] },
    ];
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    fireEvent.click(screen.getByLabelText("Remove Angry Runs Gold from parallels"));
    rerender(ui({ countCheck: check({ [ANGRY]: 5 }) }));
    expect(screen.getByText("0 promotions, 1 demotion")).toBeTruthy();
  });
});

describe("ParallelGroupingModal — live counts keep automatic placements honest (NEO-854)", () => {
  test("a still-automatic placement that stops qualifying goes back, and leaves Suggested and the count", () => {
    tree = flat(ANGRY, ANGRY_AU, "Angry Runs Gold");
    const { rerender } = render(
      ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, "Angry Runs Gold": 20 }) }),
    );
    expect(screen.getByText("Accept all suggestions (2)")).toBeTruthy();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 11, "Angry Runs Gold": 20 }) }));

    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(ANGRY)).getByText("1 parallel")).toBeTruthy();
    expect(within(box(ANGRY_AU)).getByText("drop here")).toBeTruthy();
  });

  test("a hand placement that stops qualifying stays, and saves unchecked", async () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    fireEvent.click(screen.getByText(ANGRY_AU));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 10 }) }));

    expect(within(box(ANGRY)).getByText("1 parallel")).toBeTruthy();
    await save();
    expect(mockApply).toHaveBeenCalledWith({
      variantTypeId: VARIANT_TYPE_ID,
      promotions: [{ insertId: ANGRY_AU, targetInsertId: ANGRY }],
      demotions: [],
      reparentings: [],
    });
  });
});

describe("ParallelGroupingModal — saving automatic placements (NEO-854)", () => {
  test("a suggestion saved without Accept all, and one saved after it, both carry the marker; a hand move drops it", async () => {
    tree = flat(ANGRY, ANGRY_AU, "Angry Runs Gold", "Slick");
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, "Angry Runs Gold": 20 }) }));

    // Accept all clears "Suggested" but not the automatic origin.
    fireEvent.click(screen.getByText(/Accept all suggestions/));
    expect(accept()).toBeNull();
    // A hand move of one of them: ✕ it out and place it back by hand.
    fireEvent.click(screen.getByLabelText("Remove Angry Runs Gold from parallels"));
    fireEvent.click(screen.getByText("Angry Runs Gold"));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));

    await save();
    const sent = mockApply.mock.calls[0][0] as { promotions: Array<Record<string, string>> };
    expect(sent.promotions).toEqual(
      expect.arrayContaining([
        { insertId: ANGRY_AU, targetInsertId: ANGRY, automatic: "strict" },
        { insertId: "Angry Runs Gold", targetInsertId: ANGRY },
      ]),
    );
    expect(sent.promotions).toHaveLength(2);
  });

  test("a suggestion never accepted is saved as automatic too, under the host's rule", async () => {
    tree = flat(ANGRY, ANGRY_AU);
    render(ui({ countCheck: check({ [ANGRY]: 20 }, "mismatch") }));
    await save();
    expect((mockApply.mock.calls[0][0] as { promotions: unknown[] }).promotions).toEqual([
      { insertId: ANGRY_AU, targetInsertId: ANGRY, automatic: "mismatch" },
    ]);
  });

  test("counts that diverge before save: the server skips it, the dialog stays open, says so, and does not suggest it again", async () => {
    tree = flat(ANGRY, ANGRY_AU, STADIUM, STADIUM_AU);
    const onClose = vi.fn();
    mockApply.mockResolvedValue({ success: true, promoted: 1, demoted: 0, reparented: 0, skipped: [ANGRY_AU] });
    render(
      ui(
        { countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, [STADIUM]: 4, [STADIUM_AU]: 4 }) },
        onClose,
      ),
    );

    await save();

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("1 insert stayed separate: its card count doesn't match.")).toBeTruthy();
    // A note, not an error: nothing is announced as an alert.
    expect(screen.queryByRole("alert")).toBeNull();
    // Rebuilt from the live tree (the mock tree does not change here): the
    // refused row is not suggested again, the other suggestion is.
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(ANGRY)).getByText("drop here")).toBeTruthy();
    expect(within(box(ANGRY_AU)).getByText("drop here")).toBeTruthy();
  });

  test("the popup stays mounted when closed: a reopen has no message and suggests the row again", async () => {
    tree = flat(ANGRY, ANGRY_AU);
    mockApply.mockResolvedValue({ success: true, promoted: 0, demoted: 0, reparented: 0, skipped: [ANGRY_AU] });
    const counts = check({ [ANGRY]: 20, [ANGRY_AU]: 20 });
    const { rerender } = render(ui({ countCheck: counts }));
    await save();
    expect(screen.getByText(/stayed separate/)).toBeTruthy();
    expect(accept()).toBeNull();

    rerender(ui({ countCheck: counts, isOpen: false }));
    rerender(ui({ countCheck: counts }));

    expect(screen.queryByText(/stayed separate/)).toBeNull();
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
  });

  test("a save with nothing skipped closes as ever", async () => {
    tree = flat(ANGRY, ANGRY_AU);
    const onClose = vi.fn();
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }, onClose));
    await save();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("ParallelGroupingModal — the popup reads its own counts (NEO-854)", () => {
  test("given a set, it checks the counts under the popup's rule and shows none of them", () => {
    tree = flat(ANGRY, ANGRY_AU);
    popupState = { counts: new Map([[ANGRY, 20], [ANGRY_AU, 10]]), settled: true };
    render(ui({ setId: SET_ID, presentation: "modal" }));

    expect(popupHook).toHaveBeenCalledWith(SET_ID, expect.any(Array), true);
    expect(accept()).toBeNull();
    expect(screen.queryByText(/\bcards?$/)).toBeNull();
  });

  test("the popup waits for its counts, then suggests by name where one is missing", () => {
    tree = flat(ANGRY, ANGRY_AU);
    popupState = { counts: new Map(), settled: false };
    const { rerender } = render(ui({ setId: SET_ID, presentation: "modal" }));
    expect(accept()).toBeNull();

    popupState = { counts: new Map([[ANGRY, 20]]), settled: true };
    rerender(ui({ setId: SET_ID, presentation: "modal" }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
  });
});

const readStatus = (attr: string) => document.querySelector(`[${attr}]`)?.textContent ?? null;
const tickOf = (name: string) => screen.getByRole("checkbox", { name: `Select ${name}` });

const rowsOf = (...values: string[]) => {
  const rows = new Map<Id<"selectorOptions">, never>();
  const placement = new Map<Id<"selectorOptions">, { kind: "ungrouped" }>();
  for (const value of values) {
    const id = value as Id<"selectorOptions">;
    rows.set(id, {
      _id: id,
      value,
      originalKind: "insert",
      originalParentId: null,
      originalHadParallels: false,
    } as never);
    placement.set(id, { kind: "ungrouped" });
  }
  return { rows: rows as never, placement: placement as never };
};
const initState = (...values: string[]): GroupingState =>
  groupingReducer(emptyGroupingState, { type: "INIT", ...rowsOf(...values) });
const suggest = (
  state: GroupingState,
  c: GroupingCountCheck,
  extra: { dragging?: string[]; announce?: boolean } = {},
) =>
  groupingReducer(state, {
    type: "SUGGEST",
    check: c,
    declined: new Set(),
    dragging: new Set((extra.dragging ?? []) as Id<"selectorOptions">[]),
    announce: extra.announce ?? true,
  });

describe("counts that change after the dialog is up (NEO-854)", () => {
  test("a count arriving later, on settled counts, yields the suggestion; one that drops the pair withdraws it; one that agrees again suggests it again", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({ [ANGRY]: 20 }, "strict") }));
    expect(accept()).toBeNull();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 11 }) }));
    expect(accept()).toBeNull();
    expect(within(box(ANGRY_AU)).getByText("drop here")).toBeTruthy();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(ANGRY)).getByText("1 parallel")).toBeTruthy();
  });

  test("a row the operator took out is not suggested again, whatever the counts do", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    fireEvent.click(screen.getByLabelText(`Remove ${ANGRY_AU} from parallels`));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 11 }) }));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(accept()).toBeNull();
  });

  test("the reducer step returns the SAME state when nothing changes (no render loop)", () => {
    const c = check({ [ANGRY]: 20, [ANGRY_AU]: 20 });
    const once = suggest(initState(ANGRY, ANGRY_AU), c);
    expect(once.placement.get(ANGRY_AU as Id<"selectorOptions">)).toEqual({
      kind: "child",
      parentId: ANGRY,
    });
    expect(suggest(once, c)).toBe(once);
    expect(suggest(once, check({ [ANGRY]: 20, [ANGRY_AU]: 20 }))).toBe(once);
  });

  test("withdrawing and suggesting again is one step", () => {
    const c1 = check({ A: 5, "A B": 5, "A B C": 5 });
    const s1 = suggest(initState("A", "A B", "A B C"), c1);
    // A B stops agreeing with A: it goes back, and A B C (still 5) goes under A directly.
    const s2 = suggest(s1, check({ A: 5, "A B": 9, "A B C": 5 }));
    expect(s2.placement.get("A B" as Id<"selectorOptions">)).toEqual({ kind: "ungrouped" });
    expect(s2.placement.get("A B C" as Id<"selectorOptions">)).toEqual({ kind: "child", parentId: "A" });
    expect(s2.change).toMatchObject({ added: expect.any(Number), withdrawn: 1 });
  });
});

describe("Save and Next wait for the first suggestions (NEO-854)", () => {
  test("the footer is told the dialog is checking until the counts settle, and Back/Cancel stay live", () => {
    tree = flat(ANGRY, ANGRY_AU);
    let actions!: DialogFooterActions;
    const renderFooter = (a: DialogFooterActions) => {
      actions = a;
      return null;
    };
    const { rerender } = render(ui({ countCheck: check({}, "strict", false), renderFooter }));
    expect(actions.checking).toBe(true);

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }), renderFooter }));
    expect(actions.checking).toBe(false);
  });

  test("a press before the first pass does nothing; the popup's Save is aria-disabled and says why", async () => {
    tree = flat(ANGRY, ANGRY_AU, "Slick Swings");
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    // A hand move makes Save live otherwise.
    fireEvent.click(screen.getByText("Slick Swings"));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));
    const saveBtn = screen.getByRole("button", { name: /^Save 1 change/ });
    expect(saveBtn.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Checking card counts…")).toBeTruthy();
    await save();
    expect(mockApply).not.toHaveBeenCalled();
    // Cancel is live.
    expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.queryByText("Checking card counts…")).toBeNull();
    expect(screen.getByRole("button", { name: /^Save \d+ changes?/ }).getAttribute("aria-disabled")).toBeNull();
  });

  test("a counts change while a save is in flight adds no placements to it", async () => {
    tree = flat(ANGRY, ANGRY_AU, STADIUM, STADIUM_AU);
    let finish!: (v: unknown) => void;
    mockApply.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const { rerender } = render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    const pressed = save();
    await pressed;
    // Stadium pair becomes eligible mid-save.
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, [STADIUM]: 4, [STADIUM_AU]: 4 }) }));
    // Still only the Angry Runs suggestion that was being saved.
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(STADIUM)).getByText("drop here")).toBeTruthy();
    expect(mockApply).toHaveBeenCalledTimes(1);
    await act(async () => finish({ success: true, promoted: 1, demoted: 0, reparented: 0, skipped: [] }));
  });
});

describe("pruning and drags (NEO-854)", () => {
  test("a selected row that becomes a parent by a late suggestion is dropped from the selection", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    fireEvent.click(tickOf(ANGRY));
    expect(screen.getByText("1 selected")).toBeTruthy();
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.queryByText("1 selected")).toBeNull();
  });

  test("the reducer prunes selected, anchor and rangeBase with MOVE's filter, for a withdrawal too", () => {
    let s = suggest(initState(ANGRY, ANGRY_AU, STADIUM), check({}, "mismatch"));
    s = groupingReducer(s, { type: "SELECT_ONLY", rowId: ANGRY as Id<"selectorOptions"> });
    expect(s.selected).toEqual([]); // already a parent: not pickable
    const fresh = initState(ANGRY, ANGRY_AU, STADIUM);
    const picked = groupingReducer(
      groupingReducer(fresh, { type: "SELECT_ONLY", rowId: ANGRY as Id<"selectorOptions"> }),
      { type: "TOGGLE", rowId: STADIUM as Id<"selectorOptions"> },
    );
    const after = suggest(picked, check({}, "mismatch"));
    expect(after.selected).toEqual([STADIUM]);
    expect(after.anchor).toBe(STADIUM);
    expect(after.rangeBase).toEqual([]);
  });

  test("a row in an active drag is not placed, nor made a parent; it is suggested once the drag ends", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    act(() => dnd.onDragStart?.({ active: { id: ANGRY_AU } }));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(accept()).toBeNull();

    act(() => dnd.onDragCancel?.());
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
  });

  test("a dragged would-be parent takes no child either", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    act(() => dnd.onDragStart?.({ active: { id: ANGRY } }));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(accept()).toBeNull();
    act(() => dnd.onDragCancel?.());
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
  });

  test("the reducer never places a dragged row, as a child or as a parent", () => {
    const c = check({ [ANGRY]: 20, [ANGRY_AU]: 20 });
    expect(suggest(initState(ANGRY, ANGRY_AU), c, { dragging: [ANGRY_AU] }).suggested.size).toBe(0);
    expect(suggest(initState(ANGRY, ANGRY_AU), c, { dragging: [ANGRY] }).suggested.size).toBe(0);
  });
});

describe("saved parents keep their children out of shorter names (NEO-854)", () => {
  const SC_TREE = (hadParallels: boolean) => [
    { insert: { _id: STADIUM, value: STADIUM }, parallels: [] },
    {
      insert: { _id: STADIUM_AU, value: STADIUM_AU },
      parallels: hadParallels ? [{ _id: "saved", value: "Saved Parallel" }] : [],
    },
    { insert: { _id: "gold", value: `${STADIUM_AU} Gold` }, parallels: [] },
  ];

  test("popup rule: Stadium unknown, Autographs 18 with saved parallels, Gold 10: Gold stays out", () => {
    tree = SC_TREE(true);
    render(ui({ countCheck: check({ [STADIUM_AU]: 18, gold: 10 }, "mismatch") }));
    expect(accept()).toBeNull();
    expect(within(box(STADIUM)).getByText("drop here")).toBeTruthy();
  });

  test("wizard rule: Stadium 30, Autographs 18 (saved parallels), Gold 30: Gold stays out", () => {
    tree = SC_TREE(true);
    render(ui({ countCheck: check({ [STADIUM]: 30, [STADIUM_AU]: 18, gold: 30 }) }));
    expect(accept()).toBeNull();
  });

  test("an Autographs WITHOUT saved parallels keeps the fallback (Gold may go under Stadium)", () => {
    tree = SC_TREE(false);
    render(ui({ countCheck: check({ [STADIUM]: 30, [STADIUM_AU]: 18, gold: 30 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(STADIUM)).getByText("1 parallel")).toBeTruthy();
  });
});

describe("announcements and the stayed-separate note (NEO-854)", () => {
  test("silent on the first paint with counts already settled", () => {
    tree = flat(ANGRY, ANGRY_AU);
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(readStatus("data-suggestion-change")).toBe("");
  });

  test("says when suggestions are added late, and when they are withdrawn", () => {
    tree = flat(ANGRY, ANGRY_AU, "Angry Runs Gold");
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    expect(readStatus("data-suggestion-change")).toBe("");

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, "Angry Runs Gold": 20 }) }));
    expect(readStatus("data-suggestion-change")).toBe("2 parallels suggested");

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 9, "Angry Runs Gold": 20 }) }));
    expect(readStatus("data-suggestion-change")).toBe("1 suggestion withdrawn");
  });

  test("a pass that changes nothing says nothing new", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    const said = readStatus("data-suggestion-change");
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(readStatus("data-suggestion-change")).toBe(said);
  });

  test("the note is its own element: the pending count stays, and a first hand move clears it", async () => {
    tree = flat(ANGRY, ANGRY_AU, "Slick Swings");
    mockApply.mockResolvedValue({ success: true, promoted: 0, demoted: 0, reparented: 0, skipped: [ANGRY_AU] });
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    await save();

    const note = document.querySelector("[data-skipped-note]") as HTMLElement;
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toBe("1 insert stayed separate: its card count doesn't match.");
    // The pending-changes line is still its own thing.
    expect(screen.getByText("No changes yet")).toBeTruthy();

    fireEvent.click(screen.getByText("Slick Swings"));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));
    expect(note.textContent).toBe("");
    expect(screen.getByText("1 promotion, 0 demotions")).toBeTruthy();
  });

  test("a save clears the note; closing does too", async () => {
    tree = flat(ANGRY, ANGRY_AU, "Slick Swings");
    mockApply.mockResolvedValueOnce({ success: true, promoted: 0, demoted: 0, reparented: 0, skipped: [ANGRY_AU] });
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    await save();
    expect(screen.getByText(/stayed separate/)).toBeTruthy();
    fireEvent.click(screen.getByText("Slick Swings"));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));
    mockApply.mockResolvedValueOnce({ success: true, promoted: 1, demoted: 0, reparented: 0, skipped: [] });
    await save();
    expect(screen.queryByText(/stayed separate/)).toBeNull();
  });
});

describe("a save in several chunks that leave rows separate (NEO-854)", () => {
  const skipEverything = async (args: { promotions: Array<{ insertId: string }> }) => ({
    success: true,
    promoted: 0,
    demoted: 0,
    reparented: 0,
    skipped: args.promotions.map((p) => p.insertId),
  });

  test("every chunk skips rows: the total, the plural copy, and every id is declined", async () => {
    forcedChunkLimit = 1;
    tree = flat(ANGRY, ANGRY_AU, STADIUM, STADIUM_AU);
    mockApply.mockImplementation(skipEverything);
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, [STADIUM]: 4, [STADIUM_AU]: 4 }) }));
    await save();

    expect(mockApply).toHaveBeenCalledTimes(2);
    expect(screen.getByText("2 inserts stayed separate: their card counts don't match.")).toBeTruthy();
    // Neither is suggested again.
    expect(accept()).toBeNull();
    expect(within(box(ANGRY_AU)).getByText("drop here")).toBeTruthy();
    expect(within(box(STADIUM_AU)).getByText("drop here")).toBeTruthy();
  });

  test("a later chunk is refused after an earlier one skipped rows: both are told, the skipped row is still declined", async () => {
    forcedChunkLimit = 1;
    tree = flat(ANGRY, ANGRY_AU, STADIUM, STADIUM_AU);
    const refusal = '"Stadium Credentials" has moved since you opened this. Refresh and try again.';
    mockApply.mockImplementationOnce(skipEverything);
    mockApply.mockRejectedValueOnce(new ConvexError(refusal));
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, [STADIUM]: 4, [STADIUM_AU]: 4 }) }));
    await save();

    expect(screen.getByRole("alert").textContent).toBe(refusal);
    expect(screen.getByText("1 insert stayed separate: its card count doesn't match.")).toBeTruthy();
    // Rebuilt: the skipped row (Angry Runs Autographs) is not suggested again.
    expect(within(box(ANGRY_AU)).getByText("drop here")).toBeTruthy();
  });
});

describe("focus follows a row a late suggestion moves (NEO-854)", () => {
  test("the focused control of a row that moves to the other pane keeps focus on the moved row", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    const before = tickOf(ANGRY_AU);
    act(() => before.focus());
    expect(document.activeElement).toBe(before);

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    const after = tickOf(ANGRY_AU);
    expect(after).not.toBe(before);
    expect(document.activeElement).toBe(after);
    expect(within(box(ANGRY)).getByRole("checkbox", { name: `Select ${ANGRY_AU}` })).toBe(after);
  });

  test("focus somewhere else is never taken", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    const filter = screen.getByLabelText("Filter inserts");
    act(() => filter.focus());
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(document.activeElement).toBe(filter);
  });

  test("a focused row that does not move keeps focus", () => {
    tree = flat(ANGRY, ANGRY_AU, "Slick Swings");
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    const slick = tickOf("Slick Swings");
    act(() => slick.focus());
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(document.activeElement).toBe(slick);
  });
});

describe("a suggest pass runs on a real count change, not on every drag or save (NEO-854)", () => {
  const AUT = "Angry Runs Autographs";
  const GOLD = "Angry Runs Autographs Gold";
  const SLICK = "Slick Swings";
  const dragAndDrop = (id: string) => {
    act(() => dnd.onDragStart?.({ active: { id } }));
    act(() => dnd.onDragCancel?.());
  };
  /** Popup rule. Angry Runs 30, Autographs unknown, Gold 18: Autographs goes under Angry Runs; Gold stays out. */
  const popupCounts = () => check({ [ANGRY]: 30, [GOLD]: 18 }, "mismatch");
  /** Accept all, then ✕ Autographs by hand: Gold could now go under it, but only a pass would put it there. */
  const afterHandRemove = () => {
    fireEvent.click(screen.getByText(/Accept all suggestions/));
    fireEvent.click(screen.getByLabelText(`Remove ${AUT} from parallels`));
    expect(accept()).toBeNull();
  };

  test("a drag start and a drop of an unrelated row suggest nothing new", () => {
    tree = flat(ANGRY, AUT, GOLD, SLICK);
    render(ui({ countCheck: popupCounts() }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    afterHandRemove();

    act(() => dnd.onDragStart?.({ active: { id: SLICK } }));
    expect(accept()).toBeNull();
    act(() => dnd.onDragCancel?.());
    expect(accept()).toBeNull();
    expect(within(box(AUT)).getByText("drop here")).toBeTruthy();
  });

  test("a new Map with the same values runs no pass", () => {
    tree = flat(ANGRY, AUT, GOLD);
    const { rerender } = render(ui({ countCheck: popupCounts() }));
    afterHandRemove();
    rerender(ui({ countCheck: popupCounts() }));
    expect(accept()).toBeNull();
    expect(within(box(AUT)).getByText("drop here")).toBeTruthy();
  });

  test("a row dragged under H before the counts settle, and out again after: H is not suggested on the drop", () => {
    const H = "Angry Runs Gold";
    tree = flat(ANGRY, H, "Slick", "Other");
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    fireEvent.click(screen.getByText("Slick"));
    fireEvent.click(screen.getByText(`Parallels of "${H}"`));

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [H]: 20 }) }));
    // H holds Slick, so it is not a candidate child at the settle.
    expect(accept()).toBeNull();

    fireEvent.click(screen.getByLabelText("Remove Slick from parallels"));
    dragAndDrop("Other");
    expect(accept()).toBeNull();
    expect(within(box(ANGRY)).getByText("drop here")).toBeTruthy();
  });

  test("a real change during a drag applies once, after it ends", () => {
    tree = flat(ANGRY, ANGRY_AU, SLICK);
    const { rerender } = render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 11 }) }));
    expect(accept()).toBeNull();

    act(() => dnd.onDragStart?.({ active: { id: SLICK } }));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(accept()).toBeNull();

    act(() => dnd.onDragCancel?.());
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    // Taken out by hand, it is not put back by the next drag: the counts did not change again.
    fireEvent.click(screen.getByLabelText(`Remove ${ANGRY_AU} from parallels`));
    dragAndDrop(SLICK);
    expect(accept()).toBeNull();
  });

  test("a real change during a save applies once, after it; a refused save suggests nothing by itself", async () => {
    tree = flat(ANGRY, ANGRY_AU, STADIUM, STADIUM_AU);
    let refuse!: (e: unknown) => void;
    mockApply.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    const { rerender } = render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, [STADIUM]: 4 }) }));
    await save();
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, [STADIUM]: 4, [STADIUM_AU]: 4 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();

    await act(async () => refuse(new ConvexError("Something in this grouping was removed. Refresh and try again.")));
    // The count change that landed mid-save is suggested once, now.
    expect(screen.getByText("Accept all suggestions (2)")).toBeTruthy();
  });

  test("a refused save, with no count change, suggests nothing", async () => {
    tree = flat(ANGRY, AUT, GOLD, SLICK);
    mockApply.mockRejectedValueOnce(new ConvexError("Something in this grouping was removed. Refresh and try again."));
    render(ui({ countCheck: popupCounts() }));
    afterHandRemove();
    fireEvent.click(screen.getByText(SLICK));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));
    await save();

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(accept()).toBeNull();
    expect(within(box(AUT)).getByText("drop here")).toBeTruthy();
  });

  test("a rebuild after a skipped save is a first settle again", async () => {
    tree = flat(ANGRY, ANGRY_AU, STADIUM, STADIUM_AU);
    mockApply.mockResolvedValueOnce({ success: true, promoted: 1, demoted: 0, reparented: 0, skipped: [ANGRY_AU] });
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, [STADIUM]: 4, [STADIUM_AU]: 4 }) }));
    await save();
    // Rebuilt from the tree: Angry Runs Autographs is declined, Stadium is suggested afresh.
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(STADIUM)).getByText("1 parallel")).toBeTruthy();
  });
});
