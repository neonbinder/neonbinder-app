import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { clerkFetch } from "./lib/clerkMachine";
import { errorForLog } from "./lib/marketplaceFetchFailure";

/** The one Clerk Backend API path this action posts to. */
const MCP_EVENTS_PATH = "/mcp_events";

/** Larger than any batch `@clerk/mcp-tools` builds (its own cap is 120 KB). */
const MAX_BATCH_CHARS = 130 * 1024;

/**
 * Hands one batch of MCP activity reports to Clerk (NEO-928).
 *
 * The MCP server (mcp/server.ts) schedules this with the batch Clerk's reporter
 * built: tool names, outcomes, timings and ids, never a tool's arguments or
 * results. The secret key is read here from the environment and never travels
 * through the scheduler. Best-effort: Clerk saying no (an instance without MCP
 * analytics answers 403/404) or not answering is one log line with the status,
 * never a retry and never an error, because nobody is waiting for the answer.
 */
export const send = internalAction({
  args: { batch: v.string() },
  returns: v.null(),
  handler: async (_ctx, { batch }) => {
    const secretKey = process.env.CLERK_SECRET_KEY;
    if (!secretKey || batch.length > MAX_BATCH_CHARS) return null;
    let body: unknown;
    try {
      body = JSON.parse(batch);
    } catch {
      return null;
    }
    try {
      const response = await clerkFetch(secretKey, MCP_EVENTS_PATH, {
        method: "POST",
        body,
      });
      if (!response.ok) {
        console.warn(JSON.stringify({ msg: "mcp_report_refused", status: response.status }));
      }
      await response.body?.cancel().catch(() => undefined);
    } catch (err) {
      console.warn(
        JSON.stringify({
          msg: "mcp_report_failed",
          error: err instanceof Error ? errorForLog(err) : "unknown",
        }),
      );
    }
    return null;
  },
});
