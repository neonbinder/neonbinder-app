/**
 * NEO-716 — a mapping takes one pick per source column.
 *
 * Clicking an item picks it (at most one per column: a click in a column that
 * already holds a pick swaps it, a click on a pick unpicks it). Once every
 * column that has something to pick holds a pick, the set is made at once; with
 * fewer, "Keep" in the bar above the columns makes it and "Clear" drops the
 * picks. A Ready set clicked while picks exist takes all of them. A drag from
 * one item onto another picks both. Nothing here moves focus.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ReconciliationModal, {
  type PlatformItem,
  type ReconcileChecklistSection,
} from "./ReconciliationModal";
import { keyboardDrag, stubLayout } from "../../lib/testing/keyboard-drag";

type Props = Parameters<typeof ReconciliationModal>[0];
type SavedItem = {
  value: string;
  platformData: { bsc?: string[]; sportlots?: string[] };
  checklistSectionKeys?: string[];
};

const BSC: PlatformItem = { value: "Retro Futures", platformValue: "bsc-1" };
const BSC_2: PlatformItem = { value: "Neon Nights", platformValue: "bsc-2" };
const SL: PlatformItem = { value: "Retro Futures Insert", platformValue: "sl-1" };
const SL_2: PlatformItem = { value: "Neon Nights Insert", platformValue: "sl-2" };
const SECTION: ReconcileChecklistSection = {
  sectionKey: "retro futures cl",
  name: "Retro Futures CL",
  rowCount: 10,
  kind: "other",
};

function renderModal(extra: Partial<Props> = {}, withChecklist = true) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(
    <ReconciliationModal
      isOpen
      onClose={vi.fn()}
      onConfirm={onConfirm}
      level="insert"
      initialData={{
        autoMatched: [],
        unmatchedBsc: [BSC, BSC_2],
        unmatchedSl: [SL, SL_2],
        slCandidates: [],
      }}
      checklist={
        withChecklist
          ? { sections: [SECTION], matches: [], scope: "all", rowLinks: [] }
          : undefined
      }
      {...extra}
    />,
  );
  return { onConfirm };
}

const bscRow = (name = BSC.value) => screen.getByRole("button", { name: `BSC ${name}` });
const slRow = (name = SL.value) => screen.getByRole("button", { name: `SL ${name}` });
const clRow = () => screen.getByRole("button", { name: `Checklist ${SECTION.name}` });
const isPicked = (handle: HTMLElement) =>
  handle.parentElement!.className.includes("ring-selection");
const bar = () => screen.queryByRole("group", { name: "Picked items" });
const keep = () => screen.getByRole("button", { name: "Keep picks as one set" });
const clear = () => screen.getByRole("button", { name: "Clear picks" });
const readyCount = (n: number) => screen.getByRole("heading", { name: `Ready (${n})` });

async function save(onConfirm: ReturnType<typeof vi.fn>): Promise<SavedItem[]> {
  fireEvent.click(screen.getByText(/^Save \d+ sets?$/));
  await waitFor(() => expect(onConfirm).toHaveBeenCalled());
  return onConfirm.mock.calls[0][0].items as SavedItem[];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("picks: one per column", () => {
  test("a click picks, a click in the same column swaps, a click on the pick unpicks", () => {
    renderModal();
    fireEvent.click(bscRow());
    expect(isPicked(bscRow())).toBe(true);

    fireEvent.click(bscRow(BSC_2.value));
    expect(isPicked(bscRow())).toBe(false);
    expect(isPicked(bscRow(BSC_2.value))).toBe(true);

    fireEvent.click(bscRow(BSC_2.value));
    expect(isPicked(bscRow(BSC_2.value))).toBe(false);
    expect(readyCount(0)).toBeTruthy();
  });

  test("a pick in each of two columns waits for the third; no set yet", () => {
    renderModal();
    fireEvent.click(bscRow());
    expect(bar()).toBeNull();
    fireEvent.click(slRow());
    expect(readyCount(0)).toBeTruthy();
    expect(isPicked(bscRow())).toBe(true);
    expect(isPicked(slRow())).toBe(true);
  });
});

describe("picks: the set is made at once when every column holds one", () => {
  test("three columns: the third pick makes the set, BSC's title, all three links, picks cleared", async () => {
    const { onConfirm } = renderModal();
    fireEvent.click(clRow());
    fireEvent.click(slRow());
    fireEvent.click(bscRow());

    expect(readyCount(1)).toBeTruthy();
    expect(bar()).toBeNull();
    // The other rows are untouched and unpicked.
    expect(isPicked(bscRow(BSC_2.value))).toBe(false);

    const items = await save(onConfirm);
    expect(items).toEqual([
      expect.objectContaining({
        value: "Retro Futures",
        platformData: { bsc: ["bsc-1"], sportlots: ["sl-1"] },
        checklistSectionKeys: ["retro futures cl"],
      }),
    ]);
  });

  test("two columns shown: two clicks make the set, as ever", () => {
    renderModal({}, false);
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    expect(readyCount(1)).toBeTruthy();
    expect(bar()).toBeNull();
  });

  test("a column with nothing pending does not count: two picks of the other two make the set", () => {
    renderModal({
      initialData: { autoMatched: [], unmatchedBsc: [BSC], unmatchedSl: [], slCandidates: [] },
    });
    fireEvent.click(bscRow());
    fireEvent.click(clRow());
    expect(readyCount(1)).toBeTruthy();
  });

  test("a paused column does not count", () => {
    renderModal({ pausedSides: ["sportlots"] });
    fireEvent.click(bscRow());
    fireEvent.click(clRow());
    expect(readyCount(1)).toBeTruthy();
  });
});

describe("picks: the bar, Keep and Clear", () => {
  test("two of three show the bar with each pick's badge and name, then Keep makes the set", async () => {
    const { onConfirm } = renderModal();
    fireEvent.click(bscRow());
    expect(bar()).toBeNull();
    fireEvent.click(clRow());

    const group = bar()!;
    expect(group).toBeTruthy();
    expect(within(group).getByText("BSC")).toBeTruthy();
    expect(within(group).getByText("Retro Futures")).toBeTruthy();
    expect(within(group).getByText("Checklist")).toBeTruthy();
    expect(within(group).getByText("Retro Futures CL")).toBeTruthy();
    expect(within(group).getByText("Keep")).toBeTruthy();
    expect(within(group).getByText("Clear")).toBeTruthy();

    fireEvent.click(keep());
    expect(readyCount(1)).toBeTruthy();
    expect(bar()).toBeNull();
    expect(isPicked(bscRow(BSC_2.value))).toBe(false);

    const items = await save(onConfirm);
    expect(items).toEqual([
      expect.objectContaining({
        value: "Retro Futures",
        platformData: { bsc: ["bsc-1"] },
        checklistSectionKeys: ["retro futures cl"],
      }),
    ]);
  });

  test("Clear drops every pick and the bar goes", () => {
    renderModal();
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    fireEvent.click(clear());
    expect(bar()).toBeNull();
    expect(isPicked(bscRow())).toBe(false);
    expect(isPicked(slRow())).toBe(false);
    expect(readyCount(0)).toBeTruthy();
  });

  test("unpicking back to one pick takes the bar away", () => {
    renderModal();
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    expect(bar()).toBeTruthy();
    fireEvent.click(slRow());
    expect(bar()).toBeNull();
  });

  test("the bar's box is always in the Pending heading row, shown or not", () => {
    renderModal();
    const row = screen.getByRole("heading", { name: /^Pending/ }).parentElement!.parentElement!;
    const reserved = () => row.lastElementChild as HTMLElement;
    expect(reserved().className).toContain("min-h-14");
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    expect(reserved().contains(bar())).toBe(true);
    expect(reserved().className).toContain("min-h-14");
  });
});

describe("picks: a Ready set takes every pick", () => {
  test("clicking a Ready set while two are picked attaches both, then clears the picks", async () => {
    const { onConfirm } = renderModal();
    // A Ready set to attach to: the second SportLots row, on its own.
    fireEvent.click(screen.getByRole("button", { name: `Make its own set: ${SL_2.value}` }));
    expect(readyCount(1)).toBeTruthy();

    fireEvent.click(bscRow());
    fireEvent.click(clRow());
    fireEvent.click(screen.getByRole("button", { name: /^Add .* to this set, / }));

    expect(bar()).toBeNull();
    // Both left Pending for the set; the rows still there are unpicked.
    expect(screen.queryByRole("button", { name: `BSC ${BSC.value}` })).toBeNull();
    expect(isPicked(bscRow(BSC_2.value))).toBe(false);
    expect(readyCount(1)).toBeTruthy();
    const items = await save(onConfirm);
    expect(items).toEqual([
      expect.objectContaining({
        platformData: { bsc: ["bsc-1"], sportlots: ["sl-2"] },
        checklistSectionKeys: ["retro futures cl"],
      }),
    ]);
  });

  test("one pick still attaches exactly as before", async () => {
    const { onConfirm } = renderModal();
    fireEvent.click(screen.getByRole("button", { name: `Make its own set: ${SL_2.value}` }));
    fireEvent.click(bscRow());
    fireEvent.click(screen.getByRole("button", { name: /^Add .* to this set, / }));
    const items = await save(onConfirm);
    expect(items[0].platformData).toEqual({ bsc: ["bsc-1"], sportlots: ["sl-2"] });
  });
});

describe("picks: a drag from one item onto another picks both", () => {
  async function dragBscOntoSl() {
    const handle = bscRow();
    const restore = stubLayout(
      new Map([
        [handle.parentElement!, { top: 100, left: 0, width: 300, height: 36 }],
        [slRow().parentElement!, { top: 100, left: 400, width: 300, height: 36 }],
      ]),
    );
    try {
      await keyboardDrag(handle, Array(10).fill("ArrowRight"));
    } finally {
      restore();
    }
  }

  test("with three columns the drop adds both to the picks and waits", async () => {
    renderModal();
    await dragBscOntoSl();
    expect(readyCount(0)).toBeTruthy();
    expect(isPicked(bscRow())).toBe(true);
    expect(isPicked(slRow())).toBe(true);
    expect(bar()).toBeTruthy();

    fireEvent.click(clRow());
    expect(readyCount(1)).toBeTruthy();
  });

  test("a drop that completes the columns makes the set at once", async () => {
    renderModal();
    fireEvent.click(clRow());
    await dragBscOntoSl();
    expect(readyCount(1)).toBeTruthy();
    expect(bar()).toBeNull();
  });

  test("with two columns the drop makes the set, as ever", async () => {
    renderModal({}, false);
    await dragBscOntoSl();
    expect(readyCount(1)).toBeTruthy();
  });
});

describe("picks: clicking off puts the picks down", () => {
  const pickTwo = () => {
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    expect(bar()).toBeTruthy();
  };
  const nothingPicked = () => {
    expect(bar()).toBeNull();
    expect(isPicked(bscRow())).toBe(false);
    expect(isPicked(slRow())).toBe(false);
  };

  test("a click on empty space (the Pending heading, the explainer) clears every pick", () => {
    renderModal();
    pickTwo();
    fireEvent.click(screen.getByRole("heading", { name: /^Pending/ }));
    nothingPicked();

    pickTwo();
    fireEvent.click(screen.getByText(/^Pick one from each column to make a set/));
    nothingPicked();
  });

  test("a click on one pick alone clears it too", () => {
    renderModal();
    fireEvent.click(bscRow());
    expect(isPicked(bscRow())).toBe(true);
    fireEvent.click(screen.getByRole("heading", { name: /^Pending/ }));
    expect(isPicked(bscRow())).toBe(false);
  });

  test("a click on a row keeps the other picks (it swaps or unpicks only its own)", () => {
    renderModal();
    pickTwo();
    fireEvent.click(bscRow(BSC_2.value));
    expect(isPicked(bscRow(BSC_2.value))).toBe(true);
    expect(isPicked(slRow())).toBe(true);
    // The row's own box, outside its handle, is a pick target as well.
    fireEvent.click(slRow().parentElement!);
    expect(isPicked(bscRow(BSC_2.value))).toBe(true);
    expect(isPicked(slRow())).toBe(true);
  });

  test("a click on the picks bar (its box, a chip) keeps the picks", () => {
    renderModal();
    pickTwo();
    fireEvent.click(bar()!);
    fireEvent.click(within(bar()!).getByText("Retro Futures"));
    expect(bar()).toBeTruthy();
    expect(isPicked(bscRow())).toBe(true);
    expect(isPicked(slRow())).toBe(true);
  });

  test("Make its own set on a row still makes it (the click-off does not swallow it)", () => {
    renderModal();
    pickTwo();
    fireEvent.click(screen.getByRole("button", { name: `Make its own set: ${BSC_2.value}` }));
    expect(readyCount(1)).toBeTruthy();
    expect(screen.queryByRole("button", { name: `BSC ${BSC_2.value}` })).toBeNull();
  });

  test("a click on a Ready set's attach button attaches the picks (it is not a click-off)", () => {
    renderModal();
    fireEvent.click(screen.getByRole("button", { name: `Make its own set: ${SL_2.value}` }));
    fireEvent.click(bscRow());
    fireEvent.click(screen.getByRole("button", { name: /^Add .* to this set, / }));
    // The attach ran with the pick: BSC left Pending for the set.
    expect(screen.queryByRole("button", { name: `BSC ${BSC.value}` })).toBeNull();
    expect(readyCount(1)).toBeTruthy();
  });

  test("a click in a filter field or its box keeps the picks", () => {
    renderModal();
    pickTwo();
    const filter = screen.getByRole("textbox", { name: "Filter BSC items" });
    fireEvent.click(filter);
    expect(bar()).toBeTruthy();
    expect(isPicked(bscRow())).toBe(true);
  });

  test("a click on a checkbox or a button elsewhere keeps the picks", () => {
    renderModal();
    pickTwo();
    for (const box of screen.queryAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Keep picks as one set" }));
    expect(readyCount(1)).toBeTruthy();
  });

  test("clearing never moves focus", () => {
    renderModal();
    pickTwo();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(screen.getByRole("heading", { name: /^Pending/ }));
    expect(focus).not.toHaveBeenCalled();
  });
});

describe("picks: nothing moves focus", () => {
  test("pick, swap, unpick, auto-make, Keep and Clear never call focus()", async () => {
    renderModal();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    fireEvent.click(bscRow());
    fireEvent.click(bscRow(BSC_2.value));
    fireEvent.click(bscRow(BSC_2.value));
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    fireEvent.click(clear());
    fireEvent.click(bscRow());
    fireEvent.click(clRow());
    fireEvent.click(keep());
    fireEvent.click(bscRow(BSC_2.value));
    fireEvent.click(slRow(SL_2.value));
    await new Promise((r) => requestAnimationFrame(() => r(null)));

    expect(readyCount(2)).toBeTruthy();
    expect(focus).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// NEO-716 audit: what a screen reader is told, and where focus goes
// ---------------------------------------------------------------------------

/** The picking flow's polite line, beside the Pending heading. */
const picksLine = () =>
  screen
    .getByRole("heading", { name: /^Pending/ })
    .parentElement!.querySelector<HTMLElement>('[role="status"]')!;
const said = () => (picksLine().textContent ?? "").trim();
const flushFrame = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });

describe("picks: a row says whether it is picked (aria-pressed)", () => {
  test("a pending row's handle is a toggle: false, true on a pick, false again", () => {
    renderModal();
    expect(bscRow().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(bscRow());
    expect(bscRow().getAttribute("aria-pressed")).toBe("true");
    expect(bscRow(BSC_2.value).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(bscRow());
    expect(bscRow().getAttribute("aria-pressed")).toBe("false");
  });

  test("the drag instructions stay on the handle beside it", () => {
    renderModal();
    expect(bscRow().getAttribute("aria-describedby")).toBeTruthy();
  });
});

describe("picks: the one live line says each pick, clear, set made and set added", () => {
  test("it is always there, empty until something is said", () => {
    renderModal();
    expect(picksLine().getAttribute("role")).toBe("status");
    expect(said()).toBe("");
  });

  test("a pick says what it picked and how many columns hold one", () => {
    renderModal();
    fireEvent.click(bscRow());
    expect(said()).toBe("Picked Retro Futures. 1 of 3 columns.");
    fireEvent.click(slRow());
    expect(said()).toBe("Picked Retro Futures Insert. 2 of 3 columns.");
    // A swap in a column says the new pick; the count is the columns held.
    fireEvent.click(slRow(SL_2.value));
    expect(said()).toBe("Picked Neon Nights Insert. 2 of 3 columns.");
  });

  test("unpicking says the pick is cleared; Clear says the picks are", () => {
    renderModal();
    fireEvent.click(bscRow());
    fireEvent.click(bscRow());
    expect(said()).toBe("Pick cleared.");
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    fireEvent.click(clear());
    expect(said()).toBe("Picks cleared.");
  });

  test("the same words twice running still change the region, so they are spoken twice", async () => {
    renderModal();
    const dragPair = async () => {
      const handle = bscRow();
      const restore = stubLayout(
        new Map([
          [handle.parentElement!, { top: 100, left: 0, width: 300, height: 36 }],
          [slRow().parentElement!, { top: 100, left: 400, width: 300, height: 36 }],
        ]),
      );
      try {
        await keyboardDrag(handle, Array(10).fill("ArrowRight"));
      } finally {
        restore();
      }
    };
    // A drag picks without a word of its own, so the two "Picks cleared." run one after the other.
    await dragPair();
    fireEvent.click(clear());
    const first = picksLine().textContent;
    await dragPair();
    fireEvent.click(clear());
    expect(said()).toBe("Picks cleared.");
    expect(picksLine().textContent).not.toBe(first);
  });

  test("a set made by the last pick, and one made by Keep, say what they joined", () => {
    renderModal();
    fireEvent.click(clRow());
    fireEvent.click(slRow());
    fireEvent.click(bscRow());
    expect(said()).toBe("Made a set from Retro Futures + Retro Futures Insert + Retro Futures CL.");

  });

  test("Keep says the set it made", () => {
    renderModal();
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    fireEvent.click(keep());
    expect(said()).toBe("Made a set from Retro Futures + Retro Futures Insert.");
  });

  test("clicking a Ready set says what was added and to which set", () => {
    renderModal();
    fireEvent.click(screen.getByRole("button", { name: `Make its own set: ${SL_2.value}` }));
    fireEvent.click(bscRow());
    fireEvent.click(clRow());
    fireEvent.click(screen.getByRole("button", { name: /^Add .* to this set, / }));
    expect(said()).toBe("Added Retro Futures + Retro Futures CL to Neon Nights Insert.");
  });

  test("clicking off says the picks are cleared, once, and says nothing when none were held", () => {
    renderModal();
    fireEvent.click(screen.getByRole("heading", { name: /^Pending/ }));
    expect(said()).toBe("");
    fireEvent.click(bscRow());
    fireEvent.click(screen.getByRole("heading", { name: /^Pending/ }));
    expect(said()).toBe("Picks cleared.");
  });
});

describe("picks: a column's search box never counts as an empty column (eligibility)", () => {
  test("a search that hides every SportLots row does not turn two picks into a set", () => {
    renderModal();
    fireEvent.change(screen.getByRole("textbox", { name: /SportLots/i }), { target: { value: "zzz" } });
    expect(screen.queryByRole("button", { name: `SL ${SL.value}` })).toBeNull();
    fireEvent.click(bscRow());
    fireEvent.click(clRow());
    // SportLots still has rows pending, only hidden: the set waits for a pick there, or Keep.
    expect(readyCount(0)).toBeTruthy();
    expect(bar()).toBeTruthy();
    expect(said()).toBe("Picked Retro Futures CL. 2 of 3 columns.");
  });

  test("a column that really has nothing pending still does not count", () => {
    renderModal({
      initialData: { autoMatched: [], unmatchedBsc: [BSC], unmatchedSl: [], slCandidates: [] },
    });
    fireEvent.click(bscRow());
    fireEvent.click(clRow());
    expect(readyCount(1)).toBeTruthy();
  });
});

describe("picks: focus that would drop to the page is held in its column", () => {
  const focused = () => document.activeElement as HTMLElement;

  test("Keep: focus was on it; the last pick's column takes it, on the row that slid into place", async () => {
    renderModal();
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    keep().focus();
    fireEvent.click(keep());
    await flushFrame();
    expect(bar()).toBeNull();
    expect(focused()).toBe(
      screen.getByRole("button", { name: `Make its own set: ${SL_2.value}` }),
    );
  });

  test("Clear: focus goes to the row last picked, which is still there", async () => {
    renderModal();
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    clear().focus();
    fireEvent.click(clear());
    await flushFrame();
    expect(bar()).toBeNull();
    expect(focused()).toBe(
      screen.getByRole("button", { name: `Make its own set: ${SL.value}` }),
    );
  });

  test("Keep or Clear pressed with focus elsewhere moves nothing", async () => {
    renderModal();
    fireEvent.click(bscRow());
    fireEvent.click(slRow());
    const filter = screen.getByRole("textbox", { name: /SportLots/i });
    filter.focus();
    const spy = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(keep());
    await flushFrame();
    expect(spy).not.toHaveBeenCalled();
    expect(focused()).toBe(filter);
  });

  test("a set the last click makes takes the focused row with it: focus stays in that column", async () => {
    renderModal();
    fireEvent.click(clRow());
    fireEvent.click(slRow());
    bscRow().focus();
    fireEvent.click(bscRow());
    await flushFrame();
    expect(readyCount(1)).toBeTruthy();
    expect(focused()).toBe(
      screen.getByRole("button", { name: `Make its own set: ${BSC_2.value}` }),
    );
  });

  test("a drop that makes the set does the same for the row that was dragged", async () => {
    renderModal();
    fireEvent.click(clRow());
    const handle = bscRow();
    handle.focus();
    const restore = stubLayout(
      new Map([
        [handle.parentElement!, { top: 100, left: 0, width: 300, height: 36 }],
        [slRow().parentElement!, { top: 100, left: 400, width: 300, height: 36 }],
      ]),
    );
    try {
      await keyboardDrag(handle, Array(10).fill("ArrowRight"));
    } finally {
      restore();
    }
    await flushFrame();
    expect(readyCount(1)).toBeTruthy();
    expect(focused()).toBe(
      screen.getByRole("button", { name: `Make its own set: ${BSC_2.value}` }),
    );
  });

  test("a drag says nothing on the picks line (the drag has its own announcements)", async () => {
    renderModal();
    const handle = bscRow();
    const restore = stubLayout(
      new Map([
        [handle.parentElement!, { top: 100, left: 0, width: 300, height: 36 }],
        [slRow().parentElement!, { top: 100, left: 400, width: 300, height: 36 }],
      ]),
    );
    try {
      await keyboardDrag(handle, Array(10).fill("ArrowRight"));
    } finally {
      restore();
    }
    expect(bar()).toBeTruthy();
    expect(said()).toBe("");
  });
});
