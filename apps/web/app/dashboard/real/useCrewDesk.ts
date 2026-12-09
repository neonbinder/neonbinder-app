/**
 * NEO-720: both asks are `requests` rows (the request engine). `mine` also
 * names the requests with something to act on, open or closed: an unopened
 * crew reply ("New reply") and a Mark-fixed report waiting on a sync, with
 * the crew's words for each.
 *
 * NEO-536 — the signed-in dashboard's crew (`../screen/crew`): the reads and
 * actions behind "Report to our crew" on Sync status and the crew section
 * under it. Kept apart from the screen so the demo never loads Convex.
 *
 * Both reads are subscribed and small: `crewDesk.mine` reads the caller's
 * newest requests (at most `MAX_REQUEST_LIST`) and open reports (at most
 * `MAX_OPEN_SYNC_REPORTS`; every one is in `reportedKeys`, which says
 * "Reported" on Sync status); `crewDesk.waiting`, asked only for an admin,
 * reads at most `CREW_DESK_WAITING` + 1 requests, and scans open reports
 * lazily to `CREW_DESK_WAITING` + 1 distinct sets (bounded by
 * `CREW_DESK_REPORT_SCAN`), counting for each the others who reported it, to
 * `SYNC_REPORT_GROUP_COUNT_CAP`. Neither re-runs on the
 * dashboard's own writes, only on a request or report changing, which is
 * exactly when the screen should move ("Reported" after a send, a row gone
 * after a withdraw).
 */

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import type { Marketplace } from "../dash-labels";
import type { Crew, CrewAsk, CrewDeskData } from "../screen/crew";

export type CrewMineRaw = FunctionReturnType<typeof api.crewDesk.mine>;
export type CrewWaitingRaw = FunctionReturnType<typeof api.crewDesk.waiting>;
type Platform = CrewMineRaw["reports"][number]["platform"];

function requestAsk(r: CrewMineRaw["requests"][number] | CrewWaitingRaw["requests"][number]): CrewAsk {
  return {
    id: r._id,
    kind: r.kind,
    label: r.label,
    at: r.requestedAt,
    ...("lastMessageFrom" in r && r.lastMessageFrom !== undefined ? { lastFrom: r.lastMessageFrom } : {}),
  };
}

type Notice = CrewMineRaw["notices"][number];

/** What a request's notice adds to its row: the unread reply, the crew's words, where a fixed report waits. */
function withNotice(ask: CrewAsk, notice: Notice | undefined): CrewAsk {
  if (!notice) return ask;
  return {
    ...ask,
    unread: notice.unread,
    crewReplied: notice.crewReplied,
    ...(notice.lastMessageFrom !== undefined ? { lastFrom: notice.lastMessageFrom } : {}),
    ...(notice.resolution !== undefined ? { resolution: notice.resolution } : {}),
    ...(notice.awaiting !== undefined ? { awaiting: notice.awaiting } : {}),
    ...(notice.crewText !== undefined ? { crewText: notice.crewText } : {}),
  };
}

/** A request the collector has something to act on, as a row of its own. */
function noticeAsk(n: Notice): CrewAsk {
  return withNotice(
    {
      id: n._id,
      kind: n.kind === "sync" ? "report" : n.kind,
      label: n.label,
      ...(n.platform !== undefined ? { platform: n.platform as Marketplace } : {}),
      at: n.openedAt,
      ...(n.state === "closed" ? { closed: true } : {}),
    },
    n,
  );
}

/** A report row; an admin's (`waiting`) also says how many other collectors have it open. */
function reportAsk(r: CrewMineRaw["reports"][number] | CrewWaitingRaw["reports"][number]): CrewAsk {
  return {
    id: r._id,
    kind: "report",
    label: r.label,
    platform: r.platform as Marketplace,
    at: r.reportedAt,
    ...("alsoReportedBy" in r ? { alsoReportedBy: r.alsoReportedBy } : {}),
    ...("crewReplied" in r ? { crewReplied: r.crewReplied } : {}),
    ...("lastMessageFrom" in r && r.lastMessageFrom !== undefined ? { lastFrom: r.lastMessageFrom } : {}),
  };
}

/**
 * The crew section's lists from the two reads: the collector's asks newest
 * first (every open one the read names, and every request with something to
 * act on, closed ones included), with how many more the totals count; an
 * admin's waiting asks, unread ones first and then oldest first (null when not
 * asked). Undefined until `mine` answers.
 */
export function crewDeskOf(mine: CrewMineRaw | undefined, waiting: CrewWaitingRaw | undefined): CrewDeskData | undefined {
  if (!mine) return undefined;
  const notices = new Map(mine.notices.map((n) => [n._id as string, n]));
  const named = [...mine.requests.map(requestAsk), ...mine.reports.map(reportAsk)].map((ask) =>
    withNotice(ask, notices.get(ask.id)),
  );
  const have = new Set(named.map((a) => a.id));
  // An unread open request past the few named still shows; so does every closed one with news.
  const asks = [...named, ...mine.notices.filter((n) => !have.has(n._id)).map(noticeAsk)].sort((a, b) => b.at - a.at);
  const openTotal = mine.requestsTotal + mine.reportsTotal;
  const openShown = asks.filter((a) => !a.closed).length;
  return {
    mine: asks,
    mineOpen: openTotal,
    mineMore: Math.max(0, openTotal - openShown) + mine.noticesMore,
    waiting: waiting
      ? [
          ...waiting.requests.map((r) => ({ ...requestAsk(r), unread: r.crewUnread })),
          ...waiting.reports.map((r) => ({ ...reportAsk(r), unread: r.crewUnread })),
        ].sort((a, b) => Number(b.unread) - Number(a.unread) || a.at - b.at)
      : null,
    waitingMore: waiting ? waiting.requestsMore || waiting.reportsMore : false,
  };
}

/** The sets whose Mark-fixed report waits on a sync, by `reportKey`, with the request and where it stands. */
export function awaitingKeysOf(
  mine: CrewMineRaw | undefined,
): ReadonlyMap<string, { requestId: string; awaiting: "syncToSee" | "stillHeld" }> {
  return new Map(
    (mine?.awaitingKeys ?? []).map((k) => [
      reportKey(k.variantId, k.platform),
      { requestId: k.requestId as string, awaiting: k.awaiting },
    ]),
  );
}

/** One key per set and marketplace. */
export function reportKey(variantId: string, platform: string): string {
  return `${platform}|${variantId}`;
}

/**
 * The sets the collector has an open report on, by `reportKey`, each with its
 * request's id: every open report (`reportedKeys`), not only the few the
 * section names.
 */
export function reportedKeysOf(mine: CrewMineRaw | undefined): ReadonlyMap<string, string> {
  return new Map((mine?.reportedKeys ?? []).map((r) => [reportKey(r.variantId, r.platform), r.requestId as string]));
}

/** The sentence a failed call shows: the backend's own (a ConvexError's `message`), else the fallback. */
export function crewErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ConvexError) {
    const data: unknown = error.data;
    if (typeof data === "string") return data;
    if (data && typeof data === "object" && "message" in data && typeof data.message === "string") return data.message;
  }
  return fallback;
}

/** Only the listing platforms (BuySportsCards, eBay, MySlabs) are ones a report can name. */
function listingPlatform(platform: Marketplace): Platform | null {
  switch (platform) {
    case "bsc":
    case "ebay":
    case "myslabs":
      return platform;
    case "sportlots":
      return null;
  }
}

/**
 * `desk: false` (the Sync status tab, which only reports and never shows the
 * desk) skips the admin's `crewDesk.waiting` read; `mine` and the actions stay.
 */
export function useRealCrew({ desk = true }: { desk?: boolean } = {}): Crew {
  const { isAdmin } = useIsAdmin();
  const mine = useQuery(api.crewDesk.mine, {});
  const waiting = useQuery(api.crewDesk.waiting, isAdmin && desk ? {} : "skip");
  const sendReport = useMutation(api.syncReports.report);
  const sendWithdraw = useMutation(api.syncReports.withdraw);

  return useMemo<Crew>(() => {
    const reported = reportedKeysOf(mine);
    const awaiting = awaitingKeysOf(mine);
    return {
      desk: crewDeskOf(mine, isAdmin && desk ? waiting : undefined),
      openReportOf: (variantId, platform) => reported.get(reportKey(variantId, platform)) ?? null,
      awaitingOf: (variantId, platform) => awaiting.get(reportKey(variantId, platform)) ?? null,
      report: async ({ variantId, platform, note }) => {
        const to = listingPlatform(platform);
        if (!to) return { error: "That marketplace can't take a report." };
        try {
          const trimmed = note.trim();
          const sent = await sendReport({
            variantId: variantId as Id<"selectorOptions">,
            platform: to,
            ...(trimmed ? { note: trimmed } : {}),
          });
          return {
            requestId: sent.id,
            noteAdded: sent.noteAdded !== false,
            ...(sent.noteRefused !== undefined ? { noteRefused: sent.noteRefused } : {}),
          };
        } catch (error) {
          return { error: crewErrorMessage(error, "That report didn't send. Give it another shot.") };
        }
      },
      withdraw: async (reportId) => {
        try {
          await sendWithdraw({ id: reportId as Id<"requests"> });
          return null;
        } catch (error) {
          return crewErrorMessage(error, "That report didn't withdraw. Give it another shot.");
        }
      },
    };
  }, [mine, waiting, isAdmin, desk, sendReport, sendWithdraw]);
}
