/**
 * NEO-536 — the signed-in dashboard's crew from its reads: the collector's
 * open asks newest first, an admin's oldest first, which sets read
 * "Reported", the sentence a refused call shows, and which held-back sets
 * get a Report button (and what their lead says).
 */

import { ConvexError } from "convex/values";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MARKETPLACES } from "../dash-labels";
import { crewDeskOf, crewErrorMessage, reportedKeysOf, reportKey, useRealCrew, type CrewMineRaw, type CrewWaitingRaw } from "./useCrewDesk";
import type { SyncAlertsRaw } from "./useDashboardServer";
import { crewFixOf, reportableOf, syncStatusOf } from "./useRealDashboard";

const crewMocks = vi.hoisted(() => ({
  sendReport: vi.fn(),
  mine: undefined as unknown,
  isAdmin: false,
  /** The args each `useQuery` was called with, in call order: `mine`, then `waiting`. */
  queryArgs: [] as unknown[],
}));
vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    crewMocks.queryArgs.push(args);
    return crewMocks.mine;
  },
  useMutation: () => crewMocks.sendReport,
}));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: crewMocks.isAdmin }) }));

type Raw = Record<string, unknown>;
const mineOf = (raw: Raw): CrewMineRaw =>
  ({ requests: [], requestsTotal: 0, reports: [], reportsTotal: 0, reportedKeys: [], requestKeys: [], notices: [], noticesMore: 0, ...raw }) as unknown as CrewMineRaw;
const waitingOf = (raw: Raw): CrewWaitingRaw =>
  ({ requests: [], requestsMore: false, reports: [], reportsMore: false, ...raw }) as unknown as CrewWaitingRaw;

const request = (id: string, at: number, kind: "card" | "set" = "card") => ({ _id: id, kind, label: `Request ${id}`, requestedAt: at });
const report = (id: string, at: number, variantId = `v-${id}`, platform: "bsc" | "ebay" = "ebay") => ({
  _id: id,
  label: `Report ${id}`,
  platform,
  variantId,
  heldBack: 2,
  reportedAt: at,
  crewReplied: false,
});
const notice = (id: string, over: Raw = {}) => ({
  _id: id,
  kind: "sync",
  state: "open",
  label: `Report ${id}`,
  platform: "ebay",
  openedAt: 5,
  unread: false,
  crewReplied: false,
  ...over,
});

describe("crewDeskOf", () => {
  it("waits for the collector's read", () => {
    expect(crewDeskOf(undefined, undefined)).toBeUndefined();
  });

  it("the collector's asks, requests and reports together, newest first, the rest counted from the totals", () => {
    const desk = crewDeskOf(
      mineOf({ requests: [request("a", 30), request("b", 10, "set")], requestsTotal: 5, reports: [report("r", 20)], reportsTotal: 2 }),
      undefined,
    )!;
    expect(desk.mine.map((a) => [a.id, a.kind])).toEqual([
      ["a", "card"],
      ["r", "report"],
      ["b", "set"],
    ]);
    expect(desk.mine[1].platform).toBe("ebay");
    expect(desk.mineOpen).toBe(7);
    expect(desk.mineMore).toBe(3 + 1);
    expect(desk.waiting).toBeNull();
    expect(desk.waitingMore).toBe(false);
  });

  it("an unread open ask carries its notice's words; one past the few named still shows, and the more count follows", () => {
    const desk = crewDeskOf(
      mineOf({
        reports: [report("r", 20)],
        reportsTotal: 3,
        notices: [
          notice("r", { unread: true, crewReplied: true, crewText: "On it." }),
          notice("late", { unread: true, openedAt: 1 }),
        ],
      }),
      undefined,
    )!;
    expect(desk.mine.map((a) => a.id)).toEqual(["r", "late"]);
    expect(desk.mine[0]).toMatchObject({ unread: true, crewReplied: true, crewText: "On it." });
    expect(desk.mineOpen).toBe(3);
    expect(desk.mineMore).toBe(1);
  });

  it("a closed request with news is a row of its own, closed, with where a fixed report waits; closed ones past the few count as more", () => {
    const desk = crewDeskOf(
      mineOf({
        notices: [notice("fixed", { state: "closed", awaiting: "syncToSee", crewText: "Fixed it.", crewReplied: true })],
        noticesMore: 2,
      }),
      undefined,
    )!;
    expect(desk.mine).toHaveLength(1);
    expect(desk.mine[0]).toMatchObject({ id: "fixed", kind: "report", platform: "ebay", closed: true, awaiting: "syncToSee", crewText: "Fixed it." });
    expect(desk.mineOpen).toBe(0);
    expect(desk.mineMore).toBe(2);
  });

  it("an admin's waiting asks: a collector's unopened message first, then oldest first, with whether more wait", () => {
    const desk = crewDeskOf(
      mineOf({}),
      waitingOf({
        requests: [{ ...request("a", 30), crewUnread: false }],
        reports: [{ ...report("r", 10), alsoReportedBy: 4, crewUnread: false }, { ...report("u", 50), alsoReportedBy: 0, crewUnread: true }],
        reportsMore: true,
      }),
    )!;
    expect(desk.waiting!.map((a) => a.id)).toEqual(["u", "r", "a"]);
    expect(desk.waiting![0].unread).toBe(true);
    expect(desk.waiting![1].alsoReportedBy).toBe(4);
    expect(desk.waiting![2].alsoReportedBy).toBeUndefined();
    // The collector's own report rows carry no count.
    expect(crewDeskOf(mineOf({ reports: [report("m", 1)] }), undefined)!.mine[0]).not.toHaveProperty("alsoReportedBy");
    expect(desk.waitingMore).toBe(true);
  });
});

describe("reportedKeysOf", () => {
  it("names each open report's set on its marketplace, with its request, from every open report, not only the rows shown", () => {
    const keys = reportedKeysOf(
      mineOf({
        reports: [report("r", 1, "v1", "ebay")],
        reportedKeys: [
          { variantId: "v1", platform: "ebay", requestId: "req-1", state: "open" },
          { variantId: "v-old", platform: "bsc", requestId: "req-2", state: "open" },
        ],
      }),
    );
    expect(keys.get(reportKey("v1", "ebay"))).toBe("req-1");
    // An older report past the shown rows still reads Reported.
    expect(keys.get(reportKey("v-old", "bsc"))).toBe("req-2");
    expect(keys.has(reportKey("v1", "bsc"))).toBe(false);
    expect(reportedKeysOf(undefined).size).toBe(0);
  });
});

describe("crewErrorMessage", () => {
  it("shows the backend's own sentence, from a code-and-message error or a plain string", () => {
    expect(crewErrorMessage(new ConvexError({ code: "SYNC_REPORT_LIMIT", message: "Withdraw one." }), "fallback")).toBe("Withdraw one.");
    expect(crewErrorMessage(new ConvexError("Plain words."), "fallback")).toBe("Plain words.");
  });

  it("never a plain Error's text", () => {
    expect(crewErrorMessage(new Error("[CONVEX M(syncReports:report)] Server Error"), "fallback")).toBe("fallback");
  });
});

describe("which held-back sets the crew fixes", () => {
  const card = (reason: string) => ({ cardId: `c-${reason}`, reason }) as SyncAlertsRaw["sets"][number]["cards"][number];

  it("all, some or none of the named cards", () => {
    expect(crewFixOf({ failed: false, cards: [card("noLink"), card("notOnSheet")] })).toEqual({ crewFix: "all" });
    expect(crewFixOf({ failed: false, cards: [card("noLink"), card("noPrice")] })).toEqual({ crewFix: "some" });
    expect(crewFixOf({ failed: false, cards: [card("noPrice")] })).toEqual({});
  });

  it("a refused card is reportable but not a crew fix (NEO-762): never all or some, still a Report", () => {
    expect(crewFixOf({ failed: false, cards: [card("rejected")] })).toEqual({});
    expect(crewFixOf({ failed: false, cards: [card("rejected"), card("noPrice")] })).toEqual({});
    // Beside a card the crew does fix, the refused one is not one of "the crew's".
    expect(crewFixOf({ failed: false, cards: [card("noLink"), card("rejected")] })).toEqual({ crewFix: "some" });
    expect(reportableOf({ failed: false, cards: [card("rejected")] })).toEqual({ reportable: true });
    expect(reportableOf({ failed: false, cards: [card("noPrice"), card("rejected")] })).toEqual({ reportable: true });
    expect(reportableOf({ failed: false, cards: [card("noLink")] })).toEqual({ reportable: true });
    expect(reportableOf({ failed: false, cards: [card("noPrice")] })).toEqual({});
    expect(reportableOf({ failed: true, cards: [card("rejected")] })).toEqual({});
  });

  it("a title too long to list is the crew's to fix: alone it is all, beside a collector fix it is some", () => {
    expect(crewFixOf({ failed: false, cards: [card("titleTooLong")] })).toEqual({ crewFix: "all" });
    expect(crewFixOf({ failed: false, cards: [card("titleTooLong"), card("noPrice")] })).toEqual({ crewFix: "some" });
  });

  it("a set whose last sync failed gets no crewFix (the Report is offered on it by its failure sentence)", () => {
    expect(crewFixOf({ failed: true, cards: [card("noLink")] })).toEqual({});
    expect(crewFixOf({ failed: false, cards: [card("noLink")] })).toEqual({ crewFix: "all" });
    expect(crewFixOf({ failed: true, cards: [] })).toEqual({});
  });

  it("the sync status carries the set's id and who fixes it", () => {
    const raw = {
      pending: [],
      sets: [{ platform: "ebay", variantId: "variant-9", setLabel: "2024 Topps Base", failed: false, heldBack: 1, cards: [card("noLink")] }],
      more: false,
    } as unknown as SyncAlertsRaw;
    const status = syncStatusOf(raw, undefined)!;
    expect(status.problems[0].variantId).toBe("variant-9");
    expect(status.problems[0].crewFix).toBe("all");
  });
});

describe("a report on a MySlabs held-back card", () => {
  afterEach(() => {
    crewMocks.sendReport.mockReset();
    crewMocks.mine = undefined;
  });

  it("goes to the crew naming MySlabs, as a listing platform a report can name", async () => {
    crewMocks.mine = mineOf({});
    crewMocks.sendReport.mockResolvedValue({ id: "req-1" });
    const { result } = renderHook(() => useRealCrew());
    const sent = await result.current.report({ variantId: "v1", platform: "myslabs", note: " held back " });
    expect(crewMocks.sendReport).toHaveBeenCalledWith({ variantId: "v1", platform: "myslabs", note: "held back" });
    expect(sent).toMatchObject({ requestId: "req-1" });
  });

  it("reads the crew desk's waiting list for an admin, and skips it when the caller asks for no desk", () => {
    crewMocks.mine = mineOf({});
    crewMocks.isAdmin = true;
    crewMocks.queryArgs = [];
    renderHook(() => useRealCrew());
    expect(crewMocks.queryArgs[1]).toEqual({});
    crewMocks.queryArgs = [];
    renderHook(() => useRealCrew({ desk: false }));
    expect(crewMocks.queryArgs[1]).toBe("skip");
    crewMocks.isAdmin = false;
  });

  it("still refuses a report on a marketplace that does not list, without calling the backend", async () => {
    crewMocks.mine = mineOf({});
    const { result } = renderHook(() => useRealCrew());
    const sent = await result.current.report({ variantId: "v1", platform: "sportlots", note: "" });
    expect(sent).toEqual({ error: "That marketplace can't take a report." });
    expect(crewMocks.sendReport).not.toHaveBeenCalled();
  });

  it("an open MySlabs report reads as a report row that names MySlabs", () => {
    const desk = crewDeskOf(mineOf({ reports: [{ ...report("m", 5), platform: "myslabs" }] }), undefined)!;
    expect(desk.mine[0].platform).toBe("myslabs");
    expect(MARKETPLACES[desk.mine[0].platform!].name).toBe("MySlabs");
  });
});
