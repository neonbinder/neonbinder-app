import { createContext, useContext } from "react";
import type { RequestResolution } from "@/lib/requests/types";
import type { Marketplace } from "../dash-labels";

/**
 * NEO-536 — what is open between a collector and the crew (NB's admin team),
 * as the dashboard draws it: the collector's own open asks ("With our crew")
 * and, for an admin, every collector's ("From collectors"), plus the two
 * actions on a held-back set (report it, withdraw a report).
 *
 * NEO-720: every ask is a request with a thread. A row opens its thread
 * (`askThreadHref`); a request with an unopened crew reply (open or closed)
 * is tagged "New reply" and says what the crew wrote; a report waiting on a
 * sync says so.
 *
 * Only the signed-in page supplies it (`../real/useCrewDesk`, through
 * `CrewProvider`). The logged-out demo has no crew: with none, Sync status
 * draws no Report button and the crew section draws nothing, so the demo
 * screen is exactly what it was. Pure of Convex: ids are strings here, and a
 * failed call comes back as the sentence to show.
 */

/** NEO-381 — `photo`: a collector's stock photo suggestion, reviewed on Collector Requests like a card request. */
export type CrewAskKind = "card" | "set" | "photo" | "report";

/** One open ask on one line. */
export interface CrewAsk {
  id: string;
  kind: CrewAskKind;
  /** NB's own name for what was asked about: the card, the set, or the held-back set. */
  label: string;
  /** For a sync report: the marketplace its set is held back from. */
  platform?: Marketplace;
  /** When it was asked, for the order (ms). */
  at: number;
  /** For a sync report the admin sees: other collectors with the same set open, to `SYNC_REPORT_GROUP_COUNT_CAP`. */
  alsoReportedBy?: number;
  /** Closed asks only show while they have something to act on (a "New reply", a sync to wait for). */
  closed?: boolean;
  /** The collector's side has a crew message not opened yet ("New reply"); for an admin's row, a collector message the crew has not opened ("New message"). */
  unread?: boolean;
  /** How a closed ask was settled, for the status pill a closed row wears. */
  resolution?: RequestResolution;
  /** Who wrote last (none: no message yet), for "Waiting on our crew". */
  lastFrom?: "collector" | "crew";
  /** The crew's last words, cut short, on a row that shows them. */
  crewText?: string;
  /** A Mark-fixed report: waiting on a sync, or still held back after one. */
  awaiting?: AskAwaiting;
  /** The crew has posted on it: a report's Withdraw is gone. */
  crewReplied?: boolean;
}

/** Where a Mark-fixed report waits, as `requests.mine` says it. */
export type AskAwaiting = "syncToSee" | "stillHeld";

export interface CrewDeskData {
  /** The collector's open asks, newest first. */
  mine: CrewAsk[];
  /** How many of the collector's asks are open (the rows may add closed ones with news). */
  mineOpen: number;
  /** Asks past `mine`, open or with news (the totals say how many). */
  mineMore: number;
  /** For an admin: every collector's open asks, oldest first; null for anyone else (or while it loads). */
  waiting: CrewAsk[] | null;
  /** More are waiting than `waiting` names. */
  waitingMore: boolean;
}

/** What a report came back with: its request (a re-report names the same one), or the sentence saying why not. */
export type ReportResult =
  | {
      requestId: string;
      noteAdded: boolean;
      /** Why the note was left out: the thread is full (the default), or too many messages this hour. */
      noteRefused?: "full" | "slowDown";
    }
  | { error: string };

export interface Crew {
  /** Undefined while the reads settle. */
  desk: CrewDeskData | undefined;
  /** The collector's open request on this set and marketplace (its id), or null when there is none. */
  openReportOf(variantId: string, platform: Marketplace): string | null;
  /**
   * The collector's Mark-fixed report on this set and marketplace that waits on a sync (its id and
   * where it stands), or null when none does. Read from the server's own awaiting state.
   */
  awaitingOf(variantId: string, platform: Marketplace): { requestId: string; awaiting: AskAwaiting } | null;
  /** Report a held-back or failed set. */
  report(input: { variantId: string; platform: Marketplace; note: string }): Promise<ReportResult>;
  /** Withdraw one of the collector's open reports. Null when done, or why not. */
  withdraw(reportId: string): Promise<string | null>;
}

const CrewContext = createContext<Crew | null>(null);

export const CrewProvider = CrewContext.Provider;

/** The crew, or null on a page that has none (the demo). */
export function useCrew(): Crew | null {
  return useContext(CrewContext);
}

/** Where the collector's whole list of requests lives. */
export const MY_REQUESTS_HREF = "/requests";

/** The status chips of Requests, by the `?show=` value each reads. */
export type AskShow = "newReply" | "open" | "closed";

/**
 * One request's thread on the Requests page. `show` lights the chip whose
 * list holds it, so the thread opens beside its own row: without one the
 * page picks New reply or Open by itself.
 */
export function askThreadHref(id: string, show?: AskShow): string {
  return `${MY_REQUESTS_HREF}?${new URLSearchParams({ request: id, ...(show ? { show } : {}) })}`;
}

/** The chip that holds a row of the crew desk: New reply when it is unread, else Closed or Open by its state. */
export function askShow(ask: Pick<CrewAsk, "closed" | "unread">): AskShow {
  return ask.unread ? "newReply" : ask.closed ? "closed" : "open";
}

/** Where an admin reviews the asks. */
export const ADMIN_REQUESTS_HREF = "/admin/card-requests";

/** The admin review of one ask: a card or set request or a photo suggestion by its id, a sync report on the sync list. */
export function adminAskHref(ask: Pick<CrewAsk, "id" | "kind">): string {
  const query = new URLSearchParams(ask.kind === "report" ? { kind: "sync", open: ask.id } : { open: ask.id });
  return `${ADMIN_REQUESTS_HREF}?${query}`;
}

/** What each kind of ask reads as on its line. */
export const ASK_KIND_LABEL: Record<CrewAskKind, string> = {
  card: "Card request",
  set: "Set request",
  photo: "Photo suggestion",
  report: "Sync report",
};

/** Asks from collectors the admin list draws (oldest first); the rest are counted. */
export const WAITING_SHOWN = 8;
