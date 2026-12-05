/**
 * NEO-720 — the words on a request thread and its panels, and the small pure
 * helpers that build them. Env-free so a test reads them without rendering.
 * The engine's refusal sentences live in `lib/requests/copy.ts`; the thread
 * shows those as they come.
 */

import { RESOLUTION_WORDS } from "@/lib/requests/kinds";
import type { RequestEvent, RequestResolution, RequestSide } from "@/lib/requests/types";

/** Whose side is reading: the collector, or the crew. */
export type ThreadSide = RequestSide;

/** Who wrote a message, in the words of the side that is reading. */
export function senderWord(reader: ThreadSide, from: RequestSide): string {
  if (reader === "collector") return from === "collector" ? "You" : "Our crew";
  return from === "collector" ? "Collector" : "Crew";
}

/** The line a close or reopen leaves in the thread: "Our crew closed this · Fixed", "You reopened this". */
export function eventLine(
  reader: ThreadSide,
  message: { from: RequestSide; event: RequestEvent; resolution?: RequestResolution },
): string {
  const who = senderWord(reader, message.from);
  if (message.event === "reopened") return `${who} reopened this`;
  const closed = `${who} closed this`;
  return message.resolution ? `${closed} · ${RESOLUTION_WORDS[message.resolution]}` : closed;
}

export const THREAD_COPY = {
  /** A thread that is not there: withdrawn, or an id that was never the reader's. */
  gone: "That request isn't here anymore.",
  /** Over the thread's read window, so the oldest messages are cut. */
  truncated: "Showing the newest messages.",
  replyLabel: { collector: "Reply to our crew", crew: "Reply to the collector" },
  /** The textarea's placeholder while the request is closed. */
  closedPlaceholder: "Reply to reopen",
  /** Under Send while the request is closed. */
  reopensFor: { collector: "Sending reopens it for our crew", crew: "Sending reopens it for the collector" },
  send: "Send",
  sending: "Sending…",
  sent: "Sent.",
  sentReopened: "Sent. It's open again.",
  closeRequest: "Close request",
  closeQuestion: "Close it? You can reply anytime to reopen.",
  closeGroup: "Close this request?",
  closeIt: "Close it",
  closing: "Closing…",
  keepOpen: "Keep it open",
  closed: "Closed. Reply anytime to reopen it.",
} as const;

/**
 * NEO-381 — a photo suggestion never reopens (the engine's `staysClosed`), so
 * its thread says what a reply really does. Its collector has Withdraw (the
 * panel's) and no Close request, so there is no close question for it. Card,
 * set and sync requests keep `THREAD_COPY` as is.
 */
export const PHOTO_THREAD_COPY = {
  /** Under Send while a photo request is closed. */
  staysClosed: {
    collector: "Your reply posts, but this stays closed. To suggest again, use Suggest for the catalog on your copy.",
    crew: "Your reply posts, but this stays closed.",
  },
  /** The thread's gone line once the collector has just withdrawn their photo suggestion. */
  withdrawn: "Pulled back. Your copy keeps its photo.",
} as const;

/** A message's time in the reader's own zone: "Dec 2, 3:05 PM". */
export function messageTime(at: number): string {
  return new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The time a sync finished, "3:05 PM". */
export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** One reported card, as the sync panel lists it. */
export interface PanelCard {
  key: string;
  number?: string;
  player?: string;
  variation?: string;
  reason: string;
  state: "listed" | "held";
}

/** "Both reported cards are listed." / "1 card still held back as of your last sync." / "1 of 2 still held back as of your last sync." / the failed-run line. Null: nothing to say. */
export function syncSummary(cards: readonly PanelCard[], lastRunFailed: boolean): string | null {
  if (lastRunFailed) return "Last sync didn't finish. Try again, or reply here.";
  if (cards.length === 0) return null;
  const held = cards.filter((c) => c.state === "held").length;
  if (held > 0) {
    return cards.length === 1
      ? "1 card still held back as of your last sync."
      : `${held} of ${cards.length} still held back as of your last sync.`;
  }
  if (cards.length === 1) return "The reported card is listed.";
  if (cards.length === 2) return "Both reported cards are listed.";
  return `All ${cards.length} reported cards are listed.`;
}

/** "Last synced 3:05 PM". */
export function lastSyncedLine(at: number): string {
  return `Last synced ${clockTime(at)}`;
}

/** "#87 · Player · Variation · reason", leaving out what the card does not carry. */
export function cardRowText(card: PanelCard, reasonWords: string): string {
  return [card.number ? `#${card.number}` : undefined, card.player, card.variation, reasonWords]
    .filter((part): part is string => !!part)
    .join(" · ");
}

export const SYNC_PANEL_COPY = {
  /** Leads the panel while a Mark-fixed request waits on the collector's next sync. */
  fixedSyncToSee: "Fixed. Sync to see it land.",
  listed: "Listed",
  held: "Still held back",
  cardsLabel: "Reported cards",
  withdraw: "Withdraw report",
  withdrawQuestion: "Withdraw this report? It's gone for you and our crew, messages too.",
  withdrawGroup: "Withdraw this report?",
  withdrawIt: "Withdraw",
  withdrawing: "Withdrawing…",
  keepIt: "Keep it",
} as const;
