import { query } from "./_generated/server";
import { v } from "convex/values";
import { getCurrentUserIdentity, isAdminRole } from "./auth";

/**
 * Whether the caller is an admin (NEO-928). The MCP server calls it once on
 * `tools/list` under the caller's own session, so a signed-in non-admin sees an
 * empty tool list instead of tools that would only refuse.
 *
 * Cosmetic by design: it decides nothing. Every tool still runs a public
 * function that calls `requireAdmin` itself. Open to any caller (signed-out and
 * non-admin read `false`) because the answer is the caller's own role, which
 * their own session already carries, and it reads no data.
 */
export const whoami = query({
  args: {},
  returns: v.object({ isAdmin: v.boolean() }),
  handler: async (ctx) => {
    const identity = await getCurrentUserIdentity(ctx);
    return { isAdmin: identity !== null && isAdminRole(identity.role) };
  },
});
