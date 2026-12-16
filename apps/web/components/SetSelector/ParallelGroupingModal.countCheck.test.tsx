/**
 * NEO-854 — Group Parallels suggests a parallel only when the two inserts'
 * card counts allow it. The wizard step is strict (both counts known and
 * equal); the Set Builder popup drops only a known mismatch. A suggestion made
 * on counts the server later disagrees with is not applied.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

let popupState = { counts: new Map<string, number>(), settled: true };
const popupHook = vi.fn((..._args: unknown[]) => popupState);
vi.mock("../SetUp/useRowCardCounts", () => ({
  useRowCardCountState: (...args: unknown[]) => popupHook(...args),
}));

import ParallelGroupingModal, { type GroupingCountCheck } from "./ParallelGroupingModal";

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
    expect(screen.getByRole("alert").textContent).toBe("1 insert stayed separate: its card count doesn't match.");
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
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(accept()).toBeNull();

    rerender(ui({ countCheck: counts, isOpen: false }));
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(ui({ countCheck: counts }));

    expect(screen.queryByRole("alert")).toBeNull();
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
