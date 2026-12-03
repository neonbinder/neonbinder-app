/**
 * NEO-720 — the seam NEO-721 (email) plugs into. `requests.postMessage` calls
 * `afterMessage` once for every message that carries a body, after the message
 * and the unread flag are written, and never from anywhere else. It is empty
 * on purpose: NEO-721 fills it in (who to tell, whether they asked for email).
 *
 * Contract for the implementer: it runs inside the posting mutation, so it
 * must be cheap and must not throw (a throw would refuse the reply). Schedule
 * the work (`ctx.scheduler.runAfter`) rather than doing it here. `to` is the
 * side that now has something unread: "collector" (the request's owner) or
 * "crew" (every admin; the crew side is shared).
 *
 * RATE LIMIT CONTRACT: the owner's hourly cap
 * (`MAX_COLLECTOR_MESSAGES_PER_HOUR`) bounds only the messages that are
 * KEPT. It does not bound `afterMessage` calls: a collector can create and
 * withdraw requests in a loop (each opening note calls this hook, then the
 * withdraw deletes the message the cap would have counted). So any sender
 * built here (NEO-721's email) must rate-limit per owner itself and never
 * assume the thread's cap protects the recipient.
 */

import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

export interface AfterMessage {
  requestId: Id<"requests">;
  messageId: Id<"requestMessages">;
  /** The side that now has an unread message. */
  to: "collector" | "crew";
}

export async function afterMessage(_ctx: MutationCtx, _args: AfterMessage): Promise<void> {
  // NEO-721.
}
