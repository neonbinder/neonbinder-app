import { describe, expect, test } from "vitest";
import { problemSentence } from "../../app/collection/final/inventory/listing/copy";
import { listingProblemReasonValidator } from "../../convex/schema";
import {
  INFORMATIONAL_SYNC_REASONS,
  MAX_SYNC_REPORT_CARDS,
  MAX_SYNC_REPORT_DETAIL,
  REPORTABLE_SYNC_REASONS,
  hasCrewFixCard,
  hasReportableCard,
  heldBackOf,
  isNbDecisionSyncReason,
  isTabHeldSyncReason,
  tabHeldBackOf,
  heldBackSentence,
  isCrewFixSyncReason,
  isInformationalSyncReason,
  isReportableSyncReason,
  isRetiredHold,
  liveHoldsOf,
  oncePerCard,
  QUEUE_SET_LINE_FROM,
  reportableProblems,
  storedProblems,
  syncReportDetail,
} from "./sync-report";

const ALL_REASONS = listingProblemReasonValidator.members.map((m) => m.value);

describe("isReportableSyncReason", () => {
  test("exactly the reasons only the admin team can fix", () => {
    expect(ALL_REASONS.filter(isReportableSyncReason).sort()).toEqual(
      ["missingAspect", "noAutographType", "noLeague", "noLink", "notOnSheet", "numberMismatch", "rejected", "sharedLink", "titleTooLong"].sort(),
    );
  });

  test("every reportable reason is one the schema knows", () => {
    for (const r of REPORTABLE_SYNC_REASONS) expect(ALL_REASONS).toContain(r);
  });

  test("hasReportableCard: any one card is enough", () => {
    expect(hasReportableCard([{ reason: "noPrice" }, { reason: "noPhoto" }])).toBe(false);
    expect(hasReportableCard([{ reason: "noPrice" }, { reason: "notOnSheet" }])).toBe(true);
    expect(hasReportableCard([])).toBe(false);
    // NEO-535: only the crew can shorten a title in the set builder.
    expect(hasReportableCard([{ reason: "noPrice" }, { reason: "titleTooLong" }])).toBe(true);
  });

  test("NEO-569: a card with no league is the crew's, not the collector's", () => {
    expect(isReportableSyncReason("noLeague")).toBe(true);
    expect(hasReportableCard([{ reason: "noPhoto" }, { reason: "noLeague" }])).toBe(true);
  });
});

describe("a refused card is reportable but not a crew fix (NEO-762)", () => {
  test("every reportable reason but `rejected` is a crew fix", () => {
    expect(isReportableSyncReason("rejected")).toBe(true);
    expect(isCrewFixSyncReason("rejected")).toBe(false);
    expect(ALL_REASONS.filter(isCrewFixSyncReason).sort()).toEqual(
      REPORTABLE_SYNC_REASONS.filter((r) => r !== "rejected").sort(),
    );
    for (const r of ALL_REASONS.filter((r) => !isReportableSyncReason(r))) expect(isCrewFixSyncReason(r)).toBe(false);
  });

  test("hasCrewFixCard: a refused card alone is not one, and hasReportableCard still is", () => {
    expect(hasCrewFixCard([{ reason: "rejected" }])).toBe(false);
    expect(hasReportableCard([{ reason: "rejected" }])).toBe(true);
    expect(hasCrewFixCard([{ reason: "rejected" }, { reason: "noLink" }])).toBe(true);
    expect(hasCrewFixCard([])).toBe(false);
  });
});

describe("heldBackSentence: a refusal's detail follows \"Reason:\" (NEO-762)", () => {
  test("with a detail, and without", () => {
    expect(heldBackSentence({ reason: "rejected", detail: "It didn't go live" }, "ebay")).toBe(
      "eBay turned this one down. Reason: It didn't go live.",
    );
    expect(heldBackSentence({ reason: "rejected" }, "ebay")).toBe("eBay turned this one down.");
  });
});

describe("syncReportDetail", () => {
  test("kept only for rejected and missingAspect, trimmed and cut", () => {
    expect(syncReportDetail("rejected", "  said no  ")).toBe("said no");
    expect(syncReportDetail("missingAspect", "Year Manufactured")).toBe("Year Manufactured");
    expect(syncReportDetail("noLink", "anything")).toBeUndefined();
    expect(syncReportDetail("noLeague", "anything")).toBeUndefined();
    expect(syncReportDetail("titleTooLong", "anything")).toBeUndefined();
    expect(syncReportDetail("rejected", "   ")).toBeUndefined();
    expect(syncReportDetail("rejected", undefined)).toBeUndefined();
    expect(syncReportDetail("rejected", "a".repeat(MAX_SYNC_REPORT_DETAIL + 1))).toHaveLength(MAX_SYNC_REPORT_DETAIL);
  });
});

describe("reportableProblems", () => {
  test("keeps reportable problems naming a card, capped, counting them all", () => {
    const problems = [
      { cardId: "a", reason: "noPrice" },
      { reason: "noLink" },
      { cardId: "b", reason: "sharedLink", detail: "dropped" },
      ...Array.from({ length: MAX_SYNC_REPORT_CARDS + 1 }, (_, i) => ({ cardId: `c${i}`, reason: "notOnSheet" })),
    ];
    const out = reportableProblems(problems);
    expect(out.heldBack).toBe(MAX_SYNC_REPORT_CARDS + 2);
    expect(out.cards).toHaveLength(MAX_SYNC_REPORT_CARDS);
    expect(out.cards[0]).toEqual({ cardId: "b", reason: "sharedLink" });
  });

  test("NEO-973: a card held twice for one reason in the same words is one held-back card", () => {
    const out = reportableProblems([
      { cardId: "a", reason: "noLink" },
      { cardId: "a", reason: "noLink" },
      { cardId: "a", reason: "rejected", detail: "Too blurry" },
      { cardId: "a", reason: "rejected", detail: "Too small" },
    ]);
    expect(out).toEqual({
      cards: [
        { cardId: "a", reason: "noLink" },
        { cardId: "a", reason: "rejected", detail: "Too blurry" },
        { cardId: "a", reason: "rejected", detail: "Too small" },
      ],
      heldBack: 3,
    });
  });

  test("NEO-569: a noLeague card is copied, with no detail", () => {
    const out = reportableProblems([{ cardId: "a", reason: "noLeague", detail: "ignored" }, { cardId: "b", reason: "noPhoto" }]);
    expect(out).toEqual({ cards: [{ cardId: "a", reason: "noLeague" }], heldBack: 1 });
  });
});

describe("heldBackSentence (NEO-720)", () => {
  // The Sync status in a request thread says each reason the way the dashboard's Sync status does.
  test.each(["bsc", "ebay", "myslabs"] as const)("is the dashboard's sentence for every reason on %s", (platform) => {
    for (const reason of ALL_REASONS) {
      for (const detail of [undefined, "Year Manufactured", "It was blurry"]) {
        expect(heldBackSentence({ reason, ...(detail !== undefined ? { detail } : {}) }, platform)).toBe(
          problemSentence({ reason, ...(detail !== undefined ? { detail } : {}) }, false, platform, "dashboard"),
        );
      }
    }
  });

  // The thread's report is already sent, so no reason there tells the collector to report it.
  test.each(["bsc", "ebay", "myslabs"] as const)("the thread's words are the dashboard's, minus the Report prompt, on %s", (platform) => {
    for (const reason of ALL_REASONS) {
      const dashboard = heldBackSentence({ reason }, platform);
      const thread = heldBackSentence({ reason }, platform, "thread");
      expect(thread).not.toMatch(/report/i);
      if (reason === "noLeague") {
        expect(dashboard).toMatch(/Report it and our crew sets it\./);
        expect(thread).toBe(dashboard.replace(" Report it and our crew sets it.", ""));
      } else {
        expect(thread).toBe(dashboard);
      }
    }
  });
});

describe("NEO-979: a copy held for a shared title", () => {
  test.each(["ebay", "myslabs"] as const)("says what to do to the copy, the same on the dashboard and in a thread (%s)", (platform) => {
    const said = "Another copy of this card already lists under this title. Add a few words to this copy and it goes up.";
    expect(heldBackSentence({ reason: "sharedTitle" }, platform)).toBe(said);
    expect(heldBackSentence({ reason: "sharedTitle" }, platform, "thread")).toBe(said);
  });

  test.each([
    ["stackedOneOfOne", "a 1/1"],
    ["stackedNumbered", "a numbered card"],
  ])("a line holding two copies says to split it, the same on the dashboard, a thread and the tab (%s)", (detail, what) => {
    const said = `This line holds more than one copy of ${what}. Set it to 1 and add the other as its own copy.`;
    for (const platform of ["ebay", "myslabs"] as const) {
      expect(heldBackSentence({ reason: "sharedTitle", detail }, platform)).toBe(said);
      expect(heldBackSentence({ reason: "sharedTitle", detail }, platform, "thread")).toBe(said);
      expect(problemSentence({ reason: "sharedTitle", detail }, false, platform, "dashboard")).toBe(said);
    }
  });

  test("is the collector's own fix: never reportable to the crew", () => {
    expect(isReportableSyncReason("sharedTitle")).toBe(false);
    expect(isInformationalSyncReason("sharedTitle")).toBe(false);
  });
});

describe("a card MySlabs may already have (NEO-774)", () => {
  test("is the collector's to settle: not reportable, not informational, said in the dashboard's words", () => {
    expect(isReportableSyncReason("mayBeListed")).toBe(false);
    expect(isInformationalSyncReason("mayBeListed")).toBe(false);
    expect(heldBackSentence({ reason: "mayBeListed" }, "myslabs")).toBe(
      "We may have already listed this card on MySlabs, but never heard back. Check your MySlabs listings before you list it again.",
    );
  });
});

describe("storedProblems (NEO-759)", () => {
  const p = (reason: string, n: number) => ({ reason, n });

  test("a list that fits is kept as it is, in its own order", () => {
    const list = [p("noPrice", 1), p("noLink", 2), p("noPhoto", 3)];
    expect(storedProblems(list, 3)).toEqual(list);
    expect(storedProblems(list, 3)).not.toBe(list);
  });

  test("a list over the cut keeps the reportable reasons first, each group in its own order", () => {
    const list = [p("noPrice", 1), p("noLink", 2), p("noPhoto", 3), p("rejected", 4), p("noCondition", 5), p("titleTooLong", 6)];
    expect(storedProblems(list, 4).map((x) => x.n)).toEqual([2, 4, 6, 1]);
  });

  test("an error past the cut still survives it", () => {
    const list = [...Array.from({ length: 200 }, (_, i) => p("noPrice", i)), p("rejected", 999)];
    const kept = storedProblems(list, 200);
    expect(kept).toHaveLength(200);
    expect(kept[0]).toEqual(p("rejected", 999));
  });
});

describe("storedProblems keeps tab-held holds ahead of NB decisions (NEO-774)", () => {
  const p = (reason: string, n: number) => ({ reason, n });

  test("a mayBeListed arriving after more than 200 NB-decision holds is kept, after the reportable ones", () => {
    const list = [
      ...Array.from({ length: 250 }, (_, i) => p("noPrice", i)),
      p("rejected", 900),
      p("mayBeListed", 901),
    ];
    const kept = storedProblems(list, 200);
    expect(kept).toHaveLength(200);
    expect(kept.slice(0, 2).map((x) => x.n)).toEqual([900, 901]);
    expect(kept.slice(2).every((x) => x.reason === "noPrice")).toBe(true);
    expect(kept.slice(2).map((x) => x.n)).toEqual(Array.from({ length: 198 }, (_, i) => i));
  });

  test("each bucket keeps its own arrival order", () => {
    const list = [p("noPrice", 1), p("mayBeListed", 2), p("rejected", 3), p("noPhoto", 4), p("mayBeListed", 5), p("noLink", 6)];
    expect(storedProblems(list, 5).map((x) => x.n)).toEqual([3, 6, 2, 5, 1]);
  });
});

describe("informational reasons and the queue line (NEO-759)", () => {
  test("exactly graded and graderNotTaken are informational; no reportable reason is", () => {
    expect(ALL_REASONS.filter(isInformationalSyncReason).sort()).toEqual(["graded", "graderNotTaken"]);
    for (const r of INFORMATIONAL_SYNC_REASONS) expect(isReportableSyncReason(r)).toBe(false);
    for (const r of ["noPrice", "noCondition", "noPhoto", "priceTooHigh", "setupIncomplete"]) {
      expect(isInformationalSyncReason(r)).toBe(false);
    }
  });

  test("a set's queued cards are listed under 5", () => {
    expect(QUEUE_SET_LINE_FROM).toBe(5);
  });
});

describe("heldBackOf: the one held-back count (the dashboard's Sync status and the Sync status tab)", () => {
  test("is the record's total less the informational holds among its problems", () => {
    expect(heldBackOf(4, [{ reason: "graded" }, { reason: "noPrice" }, { reason: "graderNotTaken" }, { reason: "rejected" }])).toBe(2);
  });

  test("counts a cut list by its total, and never goes below nothing", () => {
    expect(heldBackOf(300, [{ reason: "noPrice" }])).toBe(300);
    expect(heldBackOf(1, [{ reason: "graded" }, { reason: "graded" }])).toBe(0);
    expect(heldBackOf(0, [])).toBe(0);
  });
});

describe("NB decisions never show on the Sync status tab (NEO-774)", () => {
  const nbDecisions = [
    "noPrice",
    "priceTooHigh",
    "noCondition",
    "noPhoto",
    "setupIncomplete",
    "sharedTitle",
    "graded",
    "graderNotTaken",
  ];

  test("an NB decision is not shown as held back, and neither is a reportable error", () => {
    for (const reason of nbDecisions) {
      expect(isNbDecisionSyncReason(reason)).toBe(true);
      expect(isTabHeldSyncReason(reason)).toBe(false);
    }
    for (const reason of REPORTABLE_SYNC_REASONS) {
      expect(isNbDecisionSyncReason(reason)).toBe(false);
      expect(isTabHeldSyncReason(reason)).toBe(false);
    }
  });

  test("a may-be-listed hold is an error that shows as held back", () => {
    expect(isNbDecisionSyncReason("mayBeListed")).toBe(false);
    expect(isTabHeldSyncReason("mayBeListed")).toBe(true);
  });

  test("every reason a sync can hold a card for is exactly one of: NB decision, reportable, shown as held back", () => {
    const all = [...nbDecisions, ...REPORTABLE_SYNC_REASONS, "mayBeListed"];
    const shown = all.filter(isTabHeldSyncReason);
    expect(shown).toEqual(["mayBeListed"]);
  });

  test("tabHeldBackOf counts only the cards that show, where heldBackOf (the dashboard's) counts the NB decisions too", () => {
    const problems = [...nbDecisions.map((reason) => ({ reason })), { reason: "rejected" }, { reason: "mayBeListed" }];
    expect(tabHeldBackOf(problems)).toBe(1);
    expect(tabHeldBackOf([{ reason: "noPrice" }, { reason: "graded" }])).toBe(0);
    expect(heldBackOf(problems.length, problems)).toBe(problems.length - 2);
  });
});

describe("liveHoldsOf (NEO-803)", () => {
  const noPrice = (n: number) => Array.from({ length: n }, () => ({ reason: "noPrice" }));

  test("an old MySlabs record cut short counts only what it kept, less the retired holds", () => {
    const stored = [...noPrice(199), { reason: "noCondition" }];
    expect(liveHoldsOf("myslabs", stored, 305)).toEqual({ problems: [{ reason: "noCondition" }], total: 1 });
    expect(liveHoldsOf("myslabs", noPrice(200), 305)).toEqual({ problems: [], total: 0 });
  });

  test("an old MySlabs record that was not cut short loses exactly its retired holds", () => {
    const stored = [...noPrice(2), { reason: "noCondition" }];
    expect(liveHoldsOf("myslabs", stored, 3)).toEqual({ problems: [{ reason: "noCondition" }], total: 1 });
  });

  test("a new MySlabs record, cut short, is left as it is", () => {
    const stored = [{ reason: "noCondition" }, { reason: "sharedLink" }];
    expect(liveHoldsOf("myslabs", stored, 305)).toEqual({ problems: stored, total: 305 });
  });

  test("a BSC record cut short with noPrice is left as it is", () => {
    expect(liveHoldsOf("bsc", noPrice(200), 305)).toEqual({ problems: noPrice(200), total: 305 });
  });
});

describe("priceTooHigh is retired on every platform (NEO-809)", () => {
  test("isRetiredHold is true for priceTooHigh on bsc, ebay and myslabs, and for no other reason there", () => {
    for (const platform of ["bsc", "ebay", "myslabs"]) {
      expect(isRetiredHold(platform, "priceTooHigh")).toBe(true);
      expect(isRetiredHold(platform, "noCondition")).toBe(false);
    }
    expect(isRetiredHold("bsc", "noPrice")).toBe(false);
    expect(isRetiredHold("ebay", "noPrice")).toBe(false);
  });

  test("liveHoldsOf drops an old priceTooHigh on bsc and ebay, and keeps the rest", () => {
    for (const platform of ["bsc", "ebay"]) {
      expect(liveHoldsOf(platform, [{ reason: "priceTooHigh" }, { reason: "noPrice" }], 2)).toEqual({
        problems: [{ reason: "noPrice" }],
        total: 1,
      });
    }
  });

  test("an old record cut short that kept only priceTooHigh counts nothing, never the unseen rest", () => {
    const stored = Array.from({ length: 200 }, () => ({ reason: "priceTooHigh" }));
    expect(liveHoldsOf("bsc", stored, 305)).toEqual({ problems: [], total: 0 });
  });

  test("the BSC sentence for it no longer names a dollar cap", () => {
    expect(heldBackSentence({ reason: "priceTooHigh" }, "bsc")).toBe("Priced over the most BuySportsCards takes.");
  });
});

describe("oncePerCard (NEO-973)", () => {
  const held = (cardId: string | undefined, reason: string, detail?: string) => ({
    ...(cardId === undefined ? {} : { cardId }),
    reason,
    ...(detail === undefined ? {} : { detail }),
  });

  it("keeps one hold per card, reason and words, and takes the repeats off the total", () => {
    const stored = [held("a", "noPhoto"), held("a", "noPhoto"), held("a", "noPrice"), held("b", "noPhoto"), held("a", "noPhoto")];
    expect(oncePerCard(stored, 5)).toEqual({
      problems: [held("a", "noPhoto"), held("a", "noPrice"), held("b", "noPhoto")],
      total: 3,
    });
    // A list cut at the store cap keeps the rest of its total.
    expect(oncePerCard(stored, 305).total).toBe(303);
  });

  it("keeps holds that say different things, and every hold that names no card", () => {
    const stored = [held("a", "rejected", "Too blurry"), held("a", "rejected", "Too small"), held(undefined, "noLink"), held(undefined, "noLink")];
    expect(oncePerCard(stored, 4)).toEqual({ problems: stored, total: 4 });
  });
});
