import { query } from "./_generated/server";
import { v } from "convex/values";
import { getCurrentUserIdentity, isAdminRole, requireAdmin } from "./auth";
import { readMcpConfig } from "./mcp/auth";
import {
  SET_BUILDER_SKILL_FILES,
  SET_BUILDER_SKILL_FILE_NAMES,
} from "./mcp/setBuilderSkill.generated";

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

/**
 * The address an admin gives their AI app to add the NeonBinder connector
 * (NEO-972). Null when this deployment serves no MCP (`readMcpConfig`). Admins
 * only: the address is not published anywhere public.
 */
export const connectorAddress = query({
  args: {},
  returns: v.object({ address: v.union(v.string(), v.null()) }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    return { address: readMcpConfig()?.resourceUrl ?? null };
  },
});

const skillFile = v.union(...SET_BUILDER_SKILL_FILE_NAMES.map((name) => v.literal(name)));

/**
 * The set-builder skill as it stands in this deploy (NEO-972): SKILL.md, or the
 * one `file` asked for, with the names of every file there is. The text is the
 * repo's own `.claude/skills/neonbinder-set-builder/`, built into
 * `mcp/setBuilderSkill.generated.ts` by `npm run skill:build`.
 */
export const setBuilderSkill = query({
  args: { file: v.optional(skillFile) },
  returns: v.object({ file: skillFile, text: v.string(), files: v.array(skillFile) }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const file = args.file ?? "SKILL.md";
    return {
      file,
      text: SET_BUILDER_SKILL_FILES[file],
      files: [...SET_BUILDER_SKILL_FILE_NAMES],
    };
  },
});
