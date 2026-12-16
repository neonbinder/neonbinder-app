/**
 * NEO-854 — Group Parallels suggests a parallel only when the two inserts'
 * card counts allow it. The wizard step is strict (both counts known and
 * equal); the Set Builder popup drops only a known mismatch. Nothing about the
 * dialog's look changes: the suggestions are made once, when the counts are in.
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
  test("the dialog stays in its loading state until the counts settle, then shows the suggestions", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({}, "strict", false) }));
    // Loading: no boxes, no suggestions yet.
    expect(screen.queryByRole("group", { name: `Parallels of "${ANGRY}"` })).toBeNull();
    expect(accept()).toBeNull();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(ANGRY)).getByText("1 parallel")).toBeTruthy();
  });

  test("suggestions are made once: later count changes move nothing", () => {
    tree = flat(ANGRY, ANGRY_AU);
    const { rerender } = render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();

    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 10 }) }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
    expect(within(box(ANGRY)).getByText("1 parallel")).toBeTruthy();
  });
});

describe("ParallelGroupingModal — saving (NEO-854)", () => {
  test("hand moves carry no marker", async () => {
    tree = flat(ANGRY, ANGRY_AU);
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 10 }) }));
    fireEvent.click(screen.getByText(ANGRY_AU));
    fireEvent.click(screen.getByText(`Parallels of "${ANGRY}"`));

    await save();
    expect(mockApply).toHaveBeenCalledWith({
      variantTypeId: VARIANT_TYPE_ID,
      promotions: [{ insertId: ANGRY_AU, targetInsertId: ANGRY }],
      demotions: [],
      reparentings: [],
    });
  });

  test("a suggestion saved without Accept all, and one saved after it, both carry the marker; a hand move drops it", async () => {
    tree = flat(ANGRY, ANGRY_AU, "Angry Runs Gold", "Slick");
    render(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 20, "Angry Runs Gold": 20 }) }));

    // Accept all clears "Suggested" but not the automatic origin.
    fireEvent.click(screen.getByText(/Accept all suggestions/));
    expect(accept()).toBeNull();
    // A hand move of one of them: remove it and place it back by hand.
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

  test("a save whose result has skipped rows closes as ever, and a reopen shows both separate", async () => {
    tree = flat(ANGRY, ANGRY_AU);
    const onClose = vi.fn();
    mockApply.mockResolvedValue({ success: true, promoted: 0, demoted: 0, reparented: 0, skipped: [ANGRY_AU] });
    const counts = check({ [ANGRY]: 20, [ANGRY_AU]: 20 });
    const { rerender } = render(ui({ countCheck: counts }, onClose));
    await save();
    expect(onClose).toHaveBeenCalledTimes(1);

    // The tree is unchanged (the row stayed an insert): reopened, the dialog
    // builds from it as it does for any open.
    rerender(ui({ countCheck: counts, isOpen: false }, onClose));
    rerender(ui({ countCheck: check({ [ANGRY]: 20, [ANGRY_AU]: 10 }), isOpen: true }, onClose));
    expect(within(box(ANGRY)).getByText("drop here")).toBeTruthy();
    expect(within(box(ANGRY_AU)).getByText("drop here")).toBeTruthy();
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
    expect(screen.queryByRole("group", { name: `Parallels of "${ANGRY}"` })).toBeNull();

    popupState = { counts: new Map([[ANGRY, 20]]), settled: true };
    rerender(ui({ setId: SET_ID, presentation: "modal" }));
    expect(screen.getByText("Accept all suggestions (1)")).toBeTruthy();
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
