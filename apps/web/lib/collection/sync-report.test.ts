import { describe, expect, test } from "vitest";
import { problemSentence } from "../../app/collection/final/inventory/listing/copy";
import { listingProblemReasonValidator } from "../../convex/schema";
import {
  MAX_SYNC_REPORT_CARDS,
  MAX_SYNC_REPORT_DETAIL,
  REPORTABLE_SYNC_REASONS,
  hasReportableCard,
  heldBackSentence,
  isReportableSyncReason,
  reportableProblems,
  syncReportDetail,
} from "./sync-report";

const ALL_REASONS = listingProblemReasonValidator.members.map((m) => m.value);

describe("isReportableSyncReason", () => {
  test("exactly the reasons only the admin team can fix", () => {
    expect(ALL_REASONS.filter(isReportableSyncReason).sort()).toEqual(
      ["missingAspect", "noLeague", "noLink", "notOnSheet", "numberMismatch", "rejected", "sharedLink", "titleTooLong"].sort(),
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
      ...Array.from({ length: MAX_SYNC_REPORT_CARDS + 1 }, () => ({ cardId: "c", reason: "notOnSheet" })),
    ];
    const out = reportableProblems(problems);
    expect(out.heldBack).toBe(MAX_SYNC_REPORT_CARDS + 2);
    expect(out.cards).toHaveLength(MAX_SYNC_REPORT_CARDS);
    expect(out.cards[0]).toEqual({ cardId: "b", reason: "sharedLink" });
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
