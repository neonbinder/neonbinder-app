/**
 * NEO-773 — "Update Cards": the pure run steps and words, and the control's
 * button → confirm → ledger flow against a hand-built client
 * (`cardFeaturesResolve.updateCardsPlan` / `updateCardsPage`). The server's rules
 * (what a card becomes) are `convex/cardFeaturesResolve`'s own tests; these are
 * about what the operator is shown and what is called.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    cardFeaturesResolve: {
      updateCardsPlan: "cardFeaturesResolve.updateCardsPlan",
      updateCardsPage: "cardFeaturesResolve.updateCardsPage",
    },
  },
}));

const mockQuery = vi.fn();
const mockMutation = vi.fn();
// One client for the whole test, as `useConvex()` is in the app.
const client = { query: mockQuery, mutation: mockMutation };
vi.mock("convex/react", () => ({
  useConvex: () => client,
}));

// NEO-992: the run's retry sizes come from the module `updateCards` shares, so a test can change them.
const retrySizes = vi.hoisted(() => [10, 1]);
vi.mock("../../convex/lib/updateCardsRetry", () => ({ UPDATE_CARDS_RETRY_PAGE_SIZES: retrySizes }));

import UpdateCardsControl, {
  UPDATE_CARDS_ALL_MATCHED_TEXT,
  UPDATE_CARDS_COUNTING_TEXT,
  UPDATE_CARDS_DISMISS_LABEL,
  UPDATE_CARDS_NO_CARDS_TEXT,
  UPDATE_CARDS_SIDEWAYS_TEXT,
  UPDATE_CARDS_STOPPING_LABEL,
  UPDATE_CARDS_STOP_LABEL,
  UPDATE_CARDS_WALK_TRUNCATED_TEXT,
  applyUpdatePage,
  drawnUpdateLines,
  updateConfirmCopy,
  updateHeading,
  updateLineText,
  updateNothingToDoText,
  failUpdateRun,
  startUpdateRun,
  stopUpdateRun,
  type UpdateCardsPageView,
  type UpdateCardsPlanView,
} from "./UpdateCardsControl";
import type { Id } from "../../convex/_generated/dataModel";

const ROW = "row-1" as unknown as Id<"selectorOptions">;
const sid = (s: string) => s as unknown as Id<"selectorOptions">;

function plan(overrides: Partial<UpdateCardsPlanView> = {}): UpdateCardsPlanView {
  return {
    targets: [
      { _id: sid("t-base"), name: "Base", level: "variantType", cardCount: 3, toChange: 3 },
      { _id: sid("t-gold"), name: "Gold", level: "parallel", cardCount: 2, toChange: 2 },
    ],
    cardsToChange: 5,
    cardsMatching: 0,
    walkTruncated: false,
    countTruncated: false,
    ...overrides,
  };
}

function page(overrides: Partial<UpdateCardsPageView>): UpdateCardsPageView {
  return {
    targetId: sid("t-base"),
    targetIndex: 0,
    targetCount: 2,
    scanned: 0,
    updated: 0,
    alreadyMatched: 0,
    cursor: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Words and pure steps
// ---------------------------------------------------------------------------

describe("Update Cards — words", () => {
  it("the confirm names the row, says what is replaced and what is not, and pluralises", () => {
    expect(updateConfirmCopy(plan(), "Topps Chrome")).toEqual({
      title: "Update 5 cards?",
      description:
        "Every card under Topps Chrome is re-checked against its set, insert and parallel, and takes what they say in place of its own. Anything none of them set stays as it is.",
    });
    expect(updateConfirmCopy(plan({ cardsToChange: 1 }), "Gold").title).toBe("Update 1 card?");
  });

  it("a count that hit its cap says 'at least'", () => {
    expect(updateConfirmCopy(plan({ cardsToChange: 2000, countTruncated: true }), "X").title).toBe(
      `Update at least ${(2000).toLocaleString()} cards?`,
    );
  });

  it("a walk that hit its cap says the run covers only the first 500 checklists", () => {
    const copy = updateConfirmCopy(plan({ walkTruncated: true }), "X");
    expect(copy.title).toBe("Update 5 cards?");
    expect(copy.description).toContain(UPDATE_CARDS_WALK_TRUNCATED_TEXT);
  });

  it("nothing to change: no cards, or every card already has what its rows say; never 'Update 0 cards?'", () => {
    expect(updateNothingToDoText(plan({ cardsToChange: 0, cardsMatching: 0 }))).toBe(
      "No cards here yet. New cards get these anyway.",
    );
    expect(updateNothingToDoText(plan({ cardsToChange: 0, cardsMatching: 4 }))).toBe(
      "Every card already has these. Nothing to update.",
    );
    expect(updateNothingToDoText(plan())).toBeNull();
  });
});

describe("Update Cards — pure steps", () => {
  it("starts on the first checklist, the rest waiting", () => {
    const run = startUpdateRun(plan());
    expect(run.lines.map((l) => l.kind)).toEqual(["building", "waiting"]);
    expect(updateHeading(run)).toBe("Updating cards: checklist 1 of 2");
    expect(run.announcement).toBe("Updating cards.");
  });

  it("folds pages per checklist and finishes on the null cursor", () => {
    let run = startUpdateRun(plan());
    run = applyUpdatePage(run, page({ scanned: 3, updated: 3, cursor: "c1" }));
    expect(run.lines[0].kind).toBe("building");
    expect(updateLineText(run.lines[0])).toBe("Base — working, 3 cards checked");
    run = applyUpdatePage(run, page({ targetId: sid("t-gold"), targetIndex: 1, scanned: 2, updated: 1, cursor: null }));
    expect(run.phase).toBe("done");
    expect(run.lines.map((l) => l.kind)).toEqual(["built", "built"]);
    expect(updateLineText(run.lines[0])).toBe("Base — updated 3 cards");
    expect(updateLineText(run.lines[1])).toBe("Gold — updated 1 card");
    expect(updateHeading(run)).toBe("Updated 4 cards");
    expect(run.announcement).toBe("Updated 4 cards");
  });

  it("a checklist whose cards already match says so; one with no cards is not drawn", () => {
    let run = startUpdateRun(plan());
    run = applyUpdatePage(run, page({ scanned: 3, alreadyMatched: 3, cursor: "c1" }));
    run = applyUpdatePage(run, page({ targetId: sid("t-gold"), targetIndex: 1, scanned: 0, cursor: null }));
    expect(updateLineText(run.lines[0])).toBe("Base — already set");
    expect(run.lines[1].kind).toBe("skipped");
    expect(drawnUpdateLines(run).map((l) => l.name)).toEqual(["Base"]);
    expect(updateHeading(run)).toBe("Every card already has these. Nothing to update.");
  });

  it("a run that finds no card anywhere ends on the no-cards line", () => {
    let run = startUpdateRun(plan({ targets: [{ _id: sid("t-base"), name: "Base", toChange: 0 }] }));
    run = applyUpdatePage(run, page({ targetCount: 1, scanned: 0, cursor: null }));
    expect(updateHeading(run)).toBe("No cards here yet. New cards get these anyway.");
  });

  it("stop and fail say how far it got and that a rerun finishes", () => {
    let run = startUpdateRun(plan());
    run = applyUpdatePage(run, page({ scanned: 2, updated: 2, cursor: "c1" }));
    const stopped = stopUpdateRun(run);
    expect(stopped.lines.map((l) => l.kind)).toEqual(["unfinished", "stopped"]);
    expect(updateHeading(stopped)).toBe(
      "Stopped, like you asked. So far: updated 2 cards. Run it again to finish; cards already done are skipped.",
    );
    const failed = failUpdateRun(run, "This checklist changed mid-way. Give it another go.");
    expect(failed.lines.map((l) => l.kind)).toEqual(["failed", "stopped"]);
    expect(updateLineText(failed.lines[0])).toBe("Base — This checklist changed mid-way. Give it another go.");
    expect(updateHeading(failed)).toBe("Stopped at Base. So far: updated 2 cards. Run it again to finish.");
  });
});

// ---------------------------------------------------------------------------
// The control
// ---------------------------------------------------------------------------

function renderControl(props: Partial<Parameters<typeof UpdateCardsControl>[0]> = {}) {
  const onDismissedCollapsed = vi.fn();
  const utils = render(
    <UpdateCardsControl
      selectorOptionId={ROW}
      level="insert"
      rowName="Gold Foil"
      expanded
      rowLastUpdated={1}
      onDismissedCollapsed={onDismissedCollapsed}
      {...props}
    />,
  );
  return { ...utils, onDismissedCollapsed };
}

const updateButton = () => screen.findByRole("button", { name: "Update Cards" });
// The always-mounted status span: aria-live, never role="status".
const statusSpan = () => document.querySelector<HTMLElement>('span[aria-live="polite"][aria-atomic="true"]');
const status = () => statusSpan() as HTMLElement;
const live = () => screen.getAllByRole("status").find((n) => n.tagName === "P") as HTMLElement;

describe("UpdateCardsControl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQuery.mockResolvedValue(plan());
  });

  it("is a button at a set and each part of one, and reads nothing until pressed", async () => {
    for (const level of ["setName", "variantType", "insert", "parallel"]) {
      const { unmount } = renderControl({ level });
      expect(await updateButton()).toBeTruthy();
      unmount();
    }
    expect(mockQuery).not.toHaveBeenCalled();
    // The status span is mounted and empty while idle, and is not a `status` landmark.
    renderControl();
    expect(statusSpan()?.textContent).toBe("");
    expect(statusSpan()?.getAttribute("role")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is absent at a sport, year or manufacturer, and with the panel shut", () => {
    for (const level of ["sport", "year", "manufacturer"]) {
      const { container, unmount } = renderControl({ level });
      expect(container.textContent).toBe("");
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
      expect(statusSpan()).toBeNull();
      unmount();
    }
    renderControl({ expanded: false });
    expect(screen.queryByRole("button", { name: "Update Cards" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(statusSpan()).toBeNull();
  });

  it("has no hint beside it: the button stands on its own", async () => {
    renderControl();
    const button = await updateButton();
    expect(button.getAttribute("aria-describedby")).toBeNull();
    expect(button.parentElement?.textContent).toBe("Update Cards");
  });

  it("pressing reads the plan once, saying Counting cards… until it lands", async () => {
    let answer: (v: UpdateCardsPlanView) => void = () => {};
    mockQuery.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderControl();
    fireEvent.click(await updateButton());
    await waitFor(() => expect(status().textContent).toBe(UPDATE_CARDS_COUNTING_TEXT));
    // A second press while counting does not ask again.
    fireEvent.click(screen.getByRole("button", { name: "Update Cards" }));
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledWith("cardFeaturesResolve.updateCardsPlan", { selectorOptionId: ROW });
    await act(async () => answer(plan()));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    // The line is emptied once the dialog has the answer.
    expect(status().textContent).toBe("");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("no cards at all: the line, no dialog", async () => {
    mockQuery.mockResolvedValue(plan({ targets: [], cardsToChange: 0, cardsMatching: 0 }));
    renderControl();
    fireEvent.click(await updateButton());
    await waitFor(() => expect(status().textContent).toBe(UPDATE_CARDS_NO_CARDS_TEXT));
    expect(status().textContent).toBe("No cards here yet. New cards get these anyway.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockMutation).not.toHaveBeenCalled();
  });

  it("every card already has these: that line, no dialog", async () => {
    mockQuery.mockResolvedValue(plan({ cardsToChange: 0, cardsMatching: 7 }));
    renderControl();
    fireEvent.click(await updateButton());
    await waitFor(() => expect(status().textContent).toBe(UPDATE_CARDS_ALL_MATCHED_TEXT));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("confirms with the count and the row's name; the yes is green 'Yes, update', beside Cancel", async () => {
    renderControl();
    fireEvent.click(await updateButton());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Update 5 cards?")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Every card under Gold Foil is re-checked against its set, insert and parallel, and takes what they say in place of its own. Anything none of them set stays as it is.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Yes, update" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("a capped count says 'at least' in the title", async () => {
    mockQuery.mockResolvedValue(plan({ cardsToChange: 2000, countTruncated: true }));
    renderControl();
    fireEvent.click(await updateButton());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(`Update at least ${(2000).toLocaleString()} cards?`)).toBeTruthy();
  });

  it("one card: the title is singular", async () => {
    mockQuery.mockResolvedValue(
      plan({ targets: [{ _id: sid("t-base"), name: "Base", toChange: 1 }], cardsToChange: 1 }),
    );
    renderControl();
    fireEvent.click(await updateButton());
    expect(within(await screen.findByRole("dialog")).getByText("Update 1 card?")).toBeTruthy();
  });

  it("Cancel walks nothing and returns focus to the button", async () => {
    renderControl();
    fireEvent.click(await updateButton());
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockMutation).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Update Cards" })),
    );
  });

  it("Yes runs the pages until the cursor is null, parks focus on the ledger and shows each line", async () => {
    mockMutation
      .mockResolvedValueOnce(page({ scanned: 3, updated: 3, cursor: "c1" }))
      .mockResolvedValueOnce(page({ targetId: sid("t-gold"), targetIndex: 1, scanned: 2, updated: 2, cursor: null }));
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));

    const ledger = await screen.findByRole("region", { name: "Updated 5 cards" });
    expect(mockMutation).toHaveBeenNthCalledWith(1, "cardFeaturesResolve.updateCardsPage", {
      selectorOptionId: ROW,
      cursor: null,
    });
    expect(mockMutation).toHaveBeenNthCalledWith(2, "cardFeaturesResolve.updateCardsPage", {
      selectorOptionId: ROW,
      cursor: "c1",
    });
    expect(within(ledger).getByText("Base — updated 3 cards")).toBeTruthy();
    expect(within(ledger).getByText("Gold — updated 2 cards")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(ledger));
    expect(live().textContent).toBe("Updated 5 cards");
    // The button is back above the finished ledger: run it again to finish.
    expect(screen.getByRole("button", { name: "Update Cards" })).toBeTruthy();
  });

  it("a checklist with no cards is not drawn, in the list or the sleeve strip", async () => {
    mockQuery.mockResolvedValue(
      plan({
        targets: [
          { _id: sid("t-base"), name: "Base", cardCount: 3, toChange: 3 },
          { _id: sid("t-gold"), name: "Gold", cardCount: 0, toChange: 0 },
        ],
        cardsToChange: 3,
      }),
    );
    mockMutation
      .mockResolvedValueOnce(page({ scanned: 3, updated: 3, cursor: "c1" }))
      .mockResolvedValueOnce(page({ targetId: sid("t-gold"), targetIndex: 1, scanned: 0, cursor: null }));
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));
    const ledger = await screen.findByRole("region", { name: "Updated 3 cards" });
    expect(within(ledger).getByText("Base — updated 3 cards")).toBeTruthy();
    expect(within(ledger).queryByText(/Gold/)).toBeNull();
    expect(within(ledger).getAllByRole("listitem")).toHaveLength(1);
    // The sleeve strip draws one sleeve for the one drawn line.
    expect(ledger.querySelectorAll('[aria-hidden="true"] > span[title]')).toHaveLength(1);
  });

  it("Stop finishes the page in flight and stops; the ledger says how far it got", async () => {
    let release: (p: UpdateCardsPageView) => void = () => {};
    mockMutation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));

    fireEvent.click(await screen.findByRole("button", { name: UPDATE_CARDS_STOP_LABEL }));
    expect(UPDATE_CARDS_STOP_LABEL).toBe("Stop updating");
    // "Stopping…" is spoken through the ledger's live line, not left to the
    // button's relabel (which a screen reader does not announce).
    await waitFor(() => expect(live().textContent).toBe(UPDATE_CARDS_STOPPING_LABEL));
    await act(async () => release(page({ scanned: 2, updated: 2, cursor: "c1" })));
    await waitFor(() => expect(live().textContent).toMatch(/^Stopped, like you asked/));

    expect(
      await screen.findByRole("region", { name: /^Stopped, like you asked\. So far: updated 2 cards\./ }),
    ).toBeTruthy();
    expect(mockMutation).toHaveBeenCalledTimes(1);
  });

  it("a refused page fails its line with the server's sentence, as the heading and the line", async () => {
    mockMutation.mockRejectedValueOnce(new ConvexError("This checklist changed mid-way. Give it another go."));
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));

    expect(await screen.findByText("Base — This checklist changed mid-way. Give it another go.")).toBeTruthy();
    expect(
      screen.getByRole("region", {
        name: "Stopped at Base. So far: updated 0 cards. Run it again to finish.",
      }),
    ).toBeTruthy();
    // Our own refusal is an answer, not a page that was too big: never retried.
    expect(mockMutation).toHaveBeenCalledTimes(1);
  });

  it("a failure the server did not word reads as the fallback, never raw text", async () => {
    const serverError = new Error("[CONVEX M(cardFeaturesResolve:updateCardsPage)] Server Error");
    mockMutation
      .mockRejectedValueOnce(serverError)
      .mockRejectedValueOnce(serverError)
      .mockRejectedValueOnce(serverError);
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));
    expect(await screen.findByText(`Base — ${UPDATE_CARDS_SIDEWAYS_TEXT}`)).toBeTruthy();
    // NEO-992 — the full page, then 10, then 1, all at the same cursor.
    expect(mockMutation.mock.calls.map(([, args]) => args)).toEqual([
      { selectorOptionId: ROW, cursor: null },
      { selectorOptionId: ROW, cursor: null, pageSize: 10 },
      { selectorOptionId: ROW, cursor: null, pageSize: 1 },
    ]);
  });

  it("NEO-992: a page that fails is asked for again smaller, and the run carries on at full size", async () => {
    mockMutation
      .mockResolvedValueOnce(page({ scanned: 3, updated: 3, cursor: "c1" }))
      .mockRejectedValueOnce(new Error("Server Error"))
      .mockResolvedValueOnce(page({ targetId: sid("t-gold"), targetIndex: 1, scanned: 1, updated: 1, cursor: "c2" }))
      .mockResolvedValueOnce(page({ targetId: sid("t-gold"), targetIndex: 1, scanned: 1, updated: 1, cursor: null }));
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));

    expect(await screen.findByRole("region", { name: "Updated 5 cards" })).toBeTruthy();
    expect(mockMutation.mock.calls.map(([, args]) => args)).toEqual([
      { selectorOptionId: ROW, cursor: null },
      { selectorOptionId: ROW, cursor: "c1" },
      { selectorOptionId: ROW, cursor: "c1", pageSize: 10 },
      { selectorOptionId: ROW, cursor: "c2" },
    ]);
  });

  it("asks again at the sizes `updateCards` uses, from the one shared list", async () => {
    retrySizes.splice(0, retrySizes.length, 3);
    try {
      mockMutation
        .mockRejectedValueOnce(new Error("Server Error"))
        .mockResolvedValueOnce(page({ scanned: 3, updated: 3, cursor: null }));
      renderControl();
      fireEvent.click(await updateButton());
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));
      expect(await screen.findByRole("region", { name: "Updated 3 cards" })).toBeTruthy();
      expect(mockMutation.mock.calls.map(([, args]) => args)).toEqual([
        { selectorOptionId: ROW, cursor: null },
        { selectorOptionId: ROW, cursor: null, pageSize: 3 },
      ]);
    } finally {
      retrySizes.splice(0, retrySizes.length, 10, 1);
    }
  });

  it("a refused plan shows the server's sentence as an alert and opens no dialog; pressing again asks again", async () => {
    mockQuery.mockRejectedValueOnce(new ConvexError("Update Cards works on a set or a part of one."));
    renderControl();
    fireEvent.click(await updateButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Update Cards works on a set or a part of one.");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Update Cards" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the finished ledger stays with the panel shut; Dismiss there hands focus to the panel", async () => {
    mockMutation.mockResolvedValueOnce(page({ targetCount: 2, scanned: 5, updated: 5, cursor: null }));
    const { rerender, onDismissedCollapsed } = renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));
    await screen.findByRole("region", { name: "Updated 5 cards" });

    rerender(
      <UpdateCardsControl
        selectorOptionId={ROW}
        level="insert"
        rowName="Gold Foil"
        expanded={false}
        rowLastUpdated={1}
        onDismissedCollapsed={onDismissedCollapsed}
      />,
    );
    expect(screen.getByRole("region", { name: "Updated 5 cards" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Update Cards" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: UPDATE_CARDS_DISMISS_LABEL }));
    expect(screen.queryByRole("region")).toBeNull();
    expect(onDismissedCollapsed).toHaveBeenCalledTimes(1);
  });

  it("Dismiss with the panel open lands focus back on the button", async () => {
    mockMutation.mockResolvedValueOnce(page({ targetCount: 2, scanned: 5, updated: 5, cursor: null }));
    const { onDismissedCollapsed } = renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));
    await screen.findByRole("region", { name: "Updated 5 cards" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss the update run" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Update Cards" })),
    );
    expect(onDismissedCollapsed).not.toHaveBeenCalled();
  });

  it("a run past the walk cap says, under the ledger, that it covers only the first 500 checklists", async () => {
    mockQuery.mockResolvedValue(plan({ walkTruncated: true }));
    mockMutation.mockResolvedValueOnce(page({ targetCount: 2, scanned: 5, updated: 5, cursor: null }));
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));
    const ledger = await screen.findByRole("region", { name: "Updated 5 cards" });
    expect(within(ledger).getByText(UPDATE_CARDS_WALK_TRUNCATED_TEXT)).toBeTruthy();
  });

  it("pressing the button again clears a finished run's ledger", async () => {
    mockMutation.mockResolvedValueOnce(page({ targetCount: 2, scanned: 5, updated: 5, cursor: null }));
    renderControl();
    fireEvent.click(await updateButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Yes, update" }));
    await screen.findByRole("region", { name: "Updated 5 cards" });

    mockQuery.mockResolvedValueOnce(plan({ cardsToChange: 0, cardsMatching: 5 }));
    fireEvent.click(screen.getByRole("button", { name: "Update Cards" }));
    expect(screen.queryByRole("region")).toBeNull();
    await waitFor(() => expect(status().textContent).toBe(UPDATE_CARDS_ALL_MATCHED_TEXT));
  });

  it("an edit to the row (rowLastUpdated changes) clears a stale note and a refusal, not on mount", async () => {
    mockQuery.mockResolvedValueOnce(plan({ cardsToChange: 0, cardsMatching: 4 }));
    const { rerender, onDismissedCollapsed } = renderControl({ rowLastUpdated: 10 });
    expect(status().textContent).toBe("");
    fireEvent.click(await updateButton());
    await waitFor(() => expect(status().textContent).toBe(UPDATE_CARDS_ALL_MATCHED_TEXT));

    const again = (stamp: number) =>
      rerender(
        <UpdateCardsControl
          selectorOptionId={ROW}
          level="insert"
          rowName="Gold Foil"
          expanded
          rowLastUpdated={stamp}
          onDismissedCollapsed={onDismissedCollapsed}
        />,
      );
    // The same stamp keeps the note.
    again(10);
    expect(status().textContent).toBe(UPDATE_CARDS_ALL_MATCHED_TEXT);
    again(11);
    expect(status().textContent).toBe("");

    mockQuery.mockRejectedValueOnce(new ConvexError("Update Cards works on a set or a part of one."));
    fireEvent.click(screen.getByRole("button", { name: "Update Cards" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    again(12);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("its Stop and Dismiss are named apart from the other runs' ledgers, which can share the screen", () => {
    for (const [mine, theirs] of [
      [UPDATE_CARDS_STOP_LABEL, "Stop marking cards"],
      [UPDATE_CARDS_STOP_LABEL, "Stop after these cards"],
      [UPDATE_CARDS_DISMISS_LABEL, "Dismiss the No Team run"],
      [UPDATE_CARDS_DISMISS_LABEL, "Dismiss this run"],
    ]) {
      expect(mine.toLowerCase().includes(theirs.toLowerCase())).toBe(false);
      expect(theirs.toLowerCase().includes(mine.toLowerCase())).toBe(false);
    }
  });
});
