/**
 * NEO-681 — the Build ledger: a row's state from the queue and its parent's
 * cards, the headline, and the one action a row can carry.
 */
import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import BuildLedger, {
  CONFIRMING_ROW_BROWSER_OTHER_TEXT,
  CONFIRMING_ROW_BROWSER_TEXT,
  CONFIRMING_ROW_TEXT,
  RETRY_ALL_KEY,
  deriveBuildRows,
  reasonId,
  skipKey,
  summarizeBuild,
  type BuildLedgerRow,
  type LeafAttention,
} from "./BuildLedger";
import type { SetUpJobView } from "./setUpApi";
import { TIDY_ALL_KEY } from "./useTidyAll";

const job = (over: Omit<Partial<SetUpJobView>, "leafId"> & { name: string; leafId: string }): SetUpJobView =>
  ({
    jobId: `job-${over.leafId}` as Id<"setUpJobs">,
    level: "insert",
    kind: "checklist",
    status: "queued",
    attempts: 0,
    ...over,
    leafId: over.leafId as Id<"selectorOptions">,
  }) as SetUpJobView;

const facts = (total: number, attention = 0, blocking = false): LeafAttention => ({ total, attention, blocking });

describe("deriveBuildRows", () => {
  it("reads each queue status as its row state", () => {
    const rows = deriveBuildRows(
      [
        job({ name: "A", leafId: "a", status: "building" }),
        job({ name: "B", leafId: "b", status: "parked" }),
        job({ name: "C", leafId: "c", status: "failed", failure: "Cards were left in a half state." }),
        job({ name: "D", leafId: "d", status: "queued" }),
      ],
      new Map(),
    );
    expect(rows.map((r) => [r.state, r.text])).toEqual([
      ["building", "Building…"],
      ["matching", "Needs matching"],
      ["failed", "Didn't finish. Cards were left in a half state."],
      ["queued", "Waiting"],
    ]);
  });

  it("says a failed row didn't finish when the server gave no sentence", () => {
    const [row] = deriveBuildRows([job({ name: "A", leafId: "a", status: "failed" })], new Map());
    expect(row.text).toBe("Didn't finish");
  });

  test("a failed row names the cards it couldn't place (NEO-1107)", () => {
    const [row] = deriveBuildRows(
      [job({ name: "A", leafId: "a", status: "failed", failure: "Blocked.", check: "1 marketplace card couldn't be placed: #9 Player Z." })],
      new Map(),
    );
    expect(row).toMatchObject({
      state: "failed",
      text: "Didn't finish. Blocked. · 1 marketplace card couldn't be placed: #9 Player Z.",
    });
  });

  it("says after a built row what needs checking, and the row stays done (NEO-1107)", () => {
    const check = "1 marketplace card couldn't be placed: #12 Al Ash.";
    const rows = deriveBuildRows(
      [
        job({ name: "A", leafId: "a", status: "built", check }),
        job({ name: "B", leafId: "b", status: "built", check }),
        job({ name: "C", leafId: "c", status: "built" }),
      ],
      new Map([
        ["a", facts(100)],
        ["b", facts(10, 2)],
        ["c", facts(5)],
      ]),
    );
    expect(rows.map((r) => [r.state, r.text])).toEqual([
      ["done", `Built 100 cards · ${check}`],
      ["tidy", `Built · 2 cards left · ${check}`],
      ["done", "Built 5 cards"],
    ]);
  });

  it("counts a built row's cards, or its cards left for Tidy Up", () => {
    const rows = deriveBuildRows(
      [job({ name: "A", leafId: "a", status: "built" }), job({ name: "B", leafId: "b", status: "built" }), job({ name: "C", leafId: "c", status: "built" })],
      new Map([
        ["a", facts(24)],
        ["b", facts(30, 3)],
      ]),
    );
    expect(rows.map((r) => [r.state, r.text, r.tidyCount])).toEqual([
      ["done", "Built 24 cards", 0],
      ["tidy", "Built · 3 cards left", 3],
      ["done", "Built", 0],
    ]);
  });

  it("adds the names waiting for a lookup to a built row, and nothing at none (NEO-1147)", () => {
    const rows = deriveBuildRows(
      ["a", "b", "c", "d"].map((leafId) => job({ name: leafId, leafId, status: "built" })),
      new Map([
        ["a", { ...facts(24), namesAwaitingLookup: 37 }],
        ["b", { ...facts(30, 3), namesAwaitingLookup: 1 }],
        ["c", { ...facts(24), namesAwaitingLookup: 0 }],
        ["d", facts(24)],
      ]),
    );
    expect(rows.map((r) => [r.state, r.text])).toEqual([
      ["done", "Built 24 cards · 37 names waiting on a team lookup"],
      ["tidy", "Built · 3 cards left · 1 name waiting on a team lookup"],
      ["done", "Built 24 cards"],
      ["done", "Built 24 cards"],
    ]);
  });

  it("says both on a built row that has names waiting and something to check, the sentence last", () => {
    const check = "1 marketplace card couldn't be placed: #12 Al Ash.";
    const rows = deriveBuildRows(
      ["a", "b"].map((leafId) => job({ name: leafId, leafId, status: "built", check })),
      new Map([
        ["a", { ...facts(24), namesAwaitingLookup: 2 }],
        ["b", { ...facts(30, 3), namesAwaitingLookup: 1 }],
      ]),
    );
    expect(rows.map((r) => [r.state, r.text])).toEqual([
      ["done", `Built 24 cards · 2 names waiting on a team lookup · ${check}`],
      ["tidy", `Built · 3 cards left · 1 name waiting on a team lookup · ${check}`],
    ]);
  });

  it("reads a skipped job as a Skipped row with nothing to do", () => {
    const [row] = deriveBuildRows([job({ name: "A", leafId: "a", status: "skipped", failure: "stale" })], new Map());
    expect(row).toMatchObject({ state: "skipped", text: "Skipped", tidyCount: 0 });
  });

  it("reads a skipped insert's skipped parallels as Skipped too", () => {
    const rows = deriveBuildRows(
      [
        job({ name: "Rookies", leafId: "i", status: "skipped" }),
        job({ name: "Refractor", leafId: "p", kind: "parallel", level: "parallel", sourceLeafId: "i" as Id<"selectorOptions">, status: "skipped" }),
      ],
      new Map(),
    );
    expect(rows.map((r) => [r.state, r.text])).toEqual([
      ["skipped", "Skipped"],
      ["skipped", "Skipped"],
    ]);
  });

  it("holds a parallel until its source is built and no card on it holds the build back", () => {
    const parallel = job({ name: "Refractor", leafId: "p", kind: "parallel", level: "parallel", sourceLeafId: "i" as Id<"selectorOptions"> });
    const held = (source: Partial<SetUpJobView>, attention: Record<string, LeafAttention>) =>
      deriveBuildRows([job({ name: "Rookies", leafId: "i", ...source }), parallel], new Map(Object.entries(attention)))[1];

    expect(held({ status: "queued" }, {})).toMatchObject({ state: "held", text: "Waiting on Rookies" });
    expect(held({ status: "building" }, {})).toMatchObject({ state: "held", text: "Waiting on Rookies" });
    expect(held({ status: "built" }, { i: facts(10, 2, true) })).toMatchObject({ state: "held", text: "Waiting on Rookies" });
    // Built with cards still to tidy, but none holds the build: the runner starts it.
    expect(held({ status: "built" }, { i: facts(10, 2, false) })).toMatchObject({ state: "queued", text: "Waiting" });
    expect(held({ status: "built" }, { i: facts(10) })).toMatchObject({ state: "queued", text: "Waiting" });
  });

  it("does not hold a checklist row, nor a parallel whose source has no job", () => {
    const rows = deriveBuildRows(
      [
        job({ name: "A", leafId: "a" }),
        job({ name: "P", leafId: "p", kind: "parallel", level: "parallel", sourceLeafId: "gone" as Id<"selectorOptions"> }),
      ],
      new Map(),
    );
    expect(rows.map((r) => r.state)).toEqual(["queued", "queued"]);
  });
});

describe("summarizeBuild", () => {
  const rows = (...states: BuildLedgerRow["state"][]) => states.map((state) => ({ state }));

  it("counts built rows and the ones that need you", () => {
    expect(summarizeBuild(rows("done", "done", "matching", "tidy", "failed", "queued", "held"))).toMatchObject({
      total: 7,
      done: 2,
      needYou: 3,
      finished: false,
      heading: "Building 2 of 7 · 3 need you",
    });
  });

  it("leaves the tail off when nobody is needed", () => {
    expect(summarizeBuild(rows("done", "building")).heading).toBe("Building 1 of 2");
  });

  it("is finished only when every row is built with nothing left to tidy", () => {
    expect(summarizeBuild(rows("done", "done"))).toMatchObject({ finished: true, heading: "Built 2 of 2" });
    expect(summarizeBuild(rows("done", "tidy")).finished).toBe(false);
    expect(summarizeBuild([]).finished).toBe(false);
  });

  it("counts a skipped row as finished, never as needing you, and names it after the count", () => {
    expect(summarizeBuild(rows("done", "skipped", "skipped"))).toMatchObject({
      total: 3,
      done: 1,
      skipped: 2,
      needYou: 0,
      finished: true,
      heading: "Built 1 of 3 · 2 skipped",
    });
    expect(summarizeBuild(rows("done", "skipped", "failed", "building"))).toMatchObject({
      needYou: 1,
      finished: false,
      heading: "Building 1 of 4 · 1 need you · 1 skipped",
    });
    expect(summarizeBuild(rows("done", "skipped", "tidy")).finished).toBe(false);
  });
});

describe("BuildLedger", () => {
  const press = vi.fn();
  const rows: BuildLedgerRow[] = [
    { key: "1", name: "Base", indented: false, state: "done", text: "Built 200 cards" },
    { key: "2", name: "Rookies", indented: false, state: "matching", text: "Needs matching", action: { label: "Match Cards", ariaLabel: "Match Cards for Rookies", onPress: press } },
    { key: "3", name: "Refractor", indented: true, state: "held", text: "Waiting on Rookies" },
    { key: "4", name: "Stars", indented: false, state: "failed", text: "Didn't finish", action: { label: "Try again", ariaLabel: "Try again for Stars", onPress: press } },
  ];

  it("holds an action that carries a reason (aria-disabled, focusable, described by it) and says the reason under its row", () => {
    const held: BuildLedgerRow[] = [
      {
        key: "2",
        name: "Rookies",
        indented: false,
        state: "matching",
        text: "Needs matching",
        action: { label: "Match Cards", ariaLabel: "Match Cards for Rookies", onPress: press, disabledReason: CONFIRMING_ROW_TEXT },
      },
    ];
    press.mockClear();
    render(<BuildLedger rows={held} />);
    const button = screen.getByRole("button", { name: "Match Cards for Rookies" }) as HTMLButtonElement;
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.disabled).toBe(false);
    // Reachable: it takes focus, and the reason is what describes it.
    button.focus();
    expect(document.activeElement).toBe(button);
    const reason = screen.getByText("An agent is confirming this row.");
    expect(reason.id).toBe(reasonId("2"));
    expect(button.getAttribute("aria-describedby")).toBe(reason.id);
    // Pressing it (click, or Enter and Space, which click) does nothing.
    fireEvent.click(button);
    expect(press).not.toHaveBeenCalled();
    expect(CONFIRMING_ROW_TEXT).toBe("An agent is confirming this row.");
    expect(CONFIRMING_ROW_BROWSER_TEXT).toBe("Match Cards is saving this row in another tab.");
    expect(CONFIRMING_ROW_BROWSER_OTHER_TEXT).toBe("Match Cards is saving this row.");
  });

  it("an action with no reason is a plain button: no aria-disabled, no description, and it presses", () => {
    press.mockClear();
    render(<BuildLedger rows={rows} />);
    const button = screen.getByRole("button", { name: "Match Cards for Rookies" });
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    fireEvent.click(button);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it("draws one line per row with its text, and an action only where the row has one", () => {
    render(<BuildLedger rows={rows} />);
    const list = screen.getByRole("list", { name: "Build results" });
    expect(list.querySelectorAll("li")).toHaveLength(4);
    expect(screen.getByText("Waiting on Rookies", { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Match Cards for Rookies" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again for Stars" }));
    expect(press).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole("button", { name: /Match Cards|Try again|Tidy Up/ })).toHaveLength(2);
  });

  it("draws Skip beside Try again on a failed row only, pink, and keeps it in actionRefs under its own key", () => {
    const skip = vi.fn();
    const actionRefs = { current: new Map<string, HTMLButtonElement | null>() };
    const withSkip: BuildLedgerRow[] = rows.map((row) =>
      row.state === "failed" ? { ...row, secondaryAction: { label: "Skip", ariaLabel: "Skip Stars", onPress: skip } } : row,
    );
    render(<BuildLedger rows={withSkip} actionRefs={actionRefs} />);
    expect(screen.getAllByRole("button", { name: /^Skip / })).toHaveLength(1);
    const item = screen.getByRole("button", { name: "Skip Stars" }).closest("li")!;
    const buttons = [...item.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
    expect(buttons).toEqual(["Try again for Stars", "Skip Stars"]);
    expect(screen.getByRole("button", { name: "Skip Stars" }).textContent).toBe("Skip");
    expect(screen.getByRole("button", { name: "Skip Stars" }).getAttribute("style")).not.toBe(
      screen.getByRole("button", { name: "Try again for Stars" }).getAttribute("style"),
    );
    expect(actionRefs.current.get(skipKey("4"))).toBe(screen.getByRole("button", { name: "Skip Stars" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip Stars" }));
    expect(skip).toHaveBeenCalledTimes(1);
    // A row that carries no secondary action draws none.
    expect(screen.queryByRole("button", { name: "Skip Rookies" })).toBeNull();
  });

  it("reads a skipped row as Skipped with no button, and lets the admin finish", () => {
    const skipped: BuildLedgerRow[] = [
      { key: "1", name: "Base", indented: false, state: "done", text: "Built 200 cards" },
      { key: "2", name: "Stars", indented: false, state: "skipped", text: "Skipped" },
      { key: "3", name: "Refractor", indented: true, state: "skipped", text: "Skipped" },
    ];
    render(<BuildLedger rows={skipped} />);
    expect(screen.getByRole("region").textContent).toContain("Built 1 of 3 · 2 skipped");
    expect(screen.queryByRole("button", { name: /need you/ })).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByText("Skipped", { selector: "li:nth-child(2) span", exact: false })).toBeTruthy();
  });

  it("heads the ledger with the count and a way to the first row that needs you", () => {
    const actionRefs = { current: new Map<string, HTMLButtonElement | null>() };
    render(<BuildLedger rows={rows} actionRefs={actionRefs} />);
    expect(screen.getByRole("region").textContent).toContain("Building 1 of 4 · 2 need you");
    fireEvent.click(screen.getByRole("button", { name: "2 need you" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Match Cards for Rookies" }));
  });

  it("the need-you link prefers the first row whose action is not held, and falls back to the first held one", () => {
    const heldRookies: BuildLedgerRow = {
      key: "2",
      name: "Rookies",
      indented: false,
      state: "matching",
      text: "Needs matching",
      action: { label: "Match Cards", ariaLabel: "Match Cards for Rookies", onPress: press, disabledReason: CONFIRMING_ROW_TEXT },
    };
    const actionRefs = { current: new Map<string, HTMLButtonElement | null>() };
    // The first row that needs you is held; the second can be acted on: the link goes to the second.
    const { unmount } = render(<BuildLedger rows={[rows[0], heldRookies, rows[2], rows[3]]} actionRefs={actionRefs} />);
    fireEvent.click(screen.getByRole("button", { name: "2 need you" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again for Stars" }));
    unmount();
    // Every row that needs you is held: it still lands on the first of them.
    const heldStars: BuildLedgerRow = {
      ...rows[3],
      action: { label: "Try again", ariaLabel: "Try again for Stars", onPress: press, disabledReason: CONFIRMING_ROW_TEXT },
    };
    render(<BuildLedger rows={[rows[0], heldRookies, rows[2], heldStars]} actionRefs={actionRefs} />);
    fireEvent.click(screen.getByRole("button", { name: "2 need you" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Match Cards for Rookies" }));
  });

  it("never asks the admin to keep the tab open: the server builds with the tab closed (NEO-940)", () => {
    render(<BuildLedger rows={rows} />);
    expect(screen.queryByText(/keep this tab open/i)).toBeNull();
  });

  it("names itself 'Built N of N' with no need-you link once finished", () => {
    render(<BuildLedger rows={[{ key: "1", name: "Base", indented: false, state: "done", text: "Built 5 cards" }]} headingRef={createRef()} />);
    expect(screen.getByRole("region").textContent).toContain("Built 1 of 1");
    expect(screen.queryByRole("button", { name: /need you/ })).toBeNull();
  });

  describe("Tidy Up pink and Tidy Up All (NEO-681, Jason 2026-11-28)", () => {
    const tidyRows: BuildLedgerRow[] = [
      ...rows,
      { key: "5", name: "Gold", indented: false, state: "tidy", text: "Built · 2 cards left", action: { label: "Tidy Up", ariaLabel: "Tidy Up for Gold", onPress: press } },
    ];
    const tidyAll = { label: "Tidy Up All", ariaLabel: "Tidy Up All", onPress: vi.fn() };
    // The button's paint (NeonButton) is the one place a colour is decided: compare against it.
    const paint = (name: string) => screen.getByRole("button", { name }).getAttribute("style");

    it("paints only the Tidy Up button pink; Match Cards and Try again stay blue", () => {
      render(<BuildLedger rows={tidyRows} />);
      const pink = paint("Tidy Up for Gold");
      expect(paint("Match Cards for Rookies")).not.toBe(pink);
      expect(paint("Try again for Stars")).toBe(paint("Match Cards for Rookies"));
    });

    it("offers Tidy Up All, pink like Tidy Up, only while a row is waiting on Tidy Up", () => {
      const { rerender } = render(<BuildLedger rows={rows} tidyAll={tidyAll} />);
      expect(screen.queryByRole("button", { name: "Tidy Up All" })).toBeNull();
      rerender(<BuildLedger rows={tidyRows} tidyAll={tidyAll} />);
      expect(paint("Tidy Up All")).toBe(paint("Tidy Up for Gold"));
      expect(screen.getByRole("button", { name: "Tidy Up All" }).textContent).toBe("Tidy Up All");
      fireEvent.click(screen.getByRole("button", { name: "Tidy Up All" }));
      expect(tidyAll.onPress).toHaveBeenCalledTimes(1);
    });

    it("draws no Tidy Up All unless the host hands one", () => {
      render(<BuildLedger rows={tidyRows} />);
      expect(screen.queryByRole("button", { name: "Tidy Up All" })).toBeNull();
    });

    it("keeps Tidy Up All in actionRefs under its own key, and drops it when the last tidy row goes", () => {
      const actionRefs = { current: new Map<string, HTMLButtonElement | null>() };
      const { rerender } = render(<BuildLedger rows={tidyRows} tidyAll={tidyAll} actionRefs={actionRefs} />);
      expect(actionRefs.current.get(TIDY_ALL_KEY)).toBe(screen.getByRole("button", { name: "Tidy Up All" }));
      rerender(<BuildLedger rows={rows} tidyAll={tidyAll} actionRefs={actionRefs} />);
      expect(actionRefs.current.get(TIDY_ALL_KEY) ?? null).toBeNull();
    });
  });
});

describe("Retry all (NEO-1115)", () => {
  const press = vi.fn();
  const retryAll = { label: "Retry all", ariaLabel: "Retry all", onPress: press };
  const line = (key: string, name: string, state: BuildLedgerRow["state"]): BuildLedgerRow => ({
    key,
    name,
    indented: false,
    state,
    text: "Didn't finish",
  });
  const oneFailed = [line("1", "Gold", "failed"), line("2", "Red", "queued")];
  const twoFailed = [line("1", "Gold", "failed"), line("2", "Red", "failed")];

  it("is drawn only once two rows have failed, and presses", () => {
    press.mockClear();
    const view = render(<BuildLedger rows={oneFailed} retryAll={retryAll} />);
    expect(screen.queryByRole("button", { name: "Retry all" })).toBeNull();
    view.rerender(<BuildLedger rows={twoFailed} retryAll={retryAll} />);
    const button = screen.getByRole("button", { name: "Retry all" });
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("aria-busy")).toBe(false);
    fireEvent.click(button);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it("sits in the headline beside Tidy Up All, and in actionRefs under its own key", () => {
    const actionRefs = { current: new Map<string, HTMLButtonElement | null>() };
    const rows = [...twoFailed, line("3", "Blue", "tidy")];
    const tidyAll = { label: "Tidy Up All", ariaLabel: "Tidy Up All", onPress: vi.fn() };
    render(<BuildLedger rows={rows} retryAll={retryAll} tidyAll={tidyAll} actionRefs={actionRefs} />);
    const button = screen.getByRole("button", { name: "Retry all" });
    expect(button.parentElement).toBe(screen.getByRole("button", { name: "Tidy Up All" }).parentElement);
    expect(actionRefs.current.get(RETRY_ALL_KEY)).toBe(button);
  });

  it("held, it stays focusable, says why, and presses nothing", () => {
    press.mockClear();
    render(<BuildLedger rows={twoFailed} retryAll={{ ...retryAll, disabledReason: "Pick a parallel to copy from first." }} />);
    const button = screen.getByRole("button", { name: "Retry all" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Pick a parallel to copy from first.",
    );
    fireEvent.click(button);
    expect(press).not.toHaveBeenCalled();
  });

  it("busy, it says so and presses nothing", () => {
    press.mockClear();
    render(<BuildLedger rows={twoFailed} retryAll={{ ...retryAll, busy: true }} />);
    const button = screen.getByRole("button", { name: "Retry all" });
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(press).not.toHaveBeenCalled();
  });
});
