/**
 * NEO-749 — waiting for a MySlabs drain run to stand down. Shared by
 * Disconnect (`myslabsConnect.disconnect`) and a connect
 * (`credentials.connectMyslabs`): both stop listing first, so a run in flight
 * ends at its next write, and neither touches the account's key or the link
 * rows until it has.
 */
import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";

/** How long a caller waits for a running drain to stand down; past it, it refuses and changes nothing. */
export const DRAIN_STAND_DOWN_WAIT_MS = 60_000;
export const DRAIN_STAND_DOWN_POLL_MS = 2_000;

/** True once no drain holds the owner's MySlabs lease; false when one still does after the wait. */
export async function waitForMyslabsDrainToStandDown(
  ctx: Pick<ActionCtx, "runQuery">,
  ownerId: string,
): Promise<boolean> {
  for (const waitStarted = Date.now(); await ctx.runQuery(internal.myslabsConnect.myslabsDrainRunning, { ownerId }); ) {
    if (Date.now() - waitStarted >= DRAIN_STAND_DOWN_WAIT_MS) return false;
    await new Promise((resolve) => setTimeout(resolve, DRAIN_STAND_DOWN_POLL_MS));
  }
  return true;
}
