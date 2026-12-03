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
