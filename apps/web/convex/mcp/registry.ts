/**
 * The MCP tool registry (NEO-928). One row per tool; the server (server.ts) reads
 * nothing else to decide what exists, who may see it, and how a client should
 * treat it.
 *
 * A row says:
 *   - `name` / `title` / `description` — what the agent sees.
 *   - `role`   — who may run it. Informational only: the role is NEVER trusted to
 *     this layer. A tool runs a PUBLIC Convex function under the caller's own
 *     session JWT, so `requireAdmin` (or whatever that function checks) decides.
 *   - `scope`  — the OAuth/key scope a credential needs for the tool to be listed
 *     and callable (`sets:read`, `sets:build`). tools/list is filtered by it.
 *   - `writes` — whether the tool changes data. A read gets `readOnlyHint`, which
 *     is what lets ChatGPT run it without asking for confirmation.
 *   - `annotations`, `inputSchema`, `outputSchema` — sent to the client.
 *   - `run`    — calls Convex through `ctx.convex()`. It holds no business rule:
 *     rules live in `convex/` behind the public function it calls.
 *
 * The spike carries two read tools. Adding a tool is one row here.
 */

import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ConvexHttpClient } from "convex/browser";
import { z } from "zod";
import { api } from "../_generated/api";
import type { McpScope } from "./auth";
import { MCP_GUIDE } from "./guide";

/** What a tool may reach: the loopback client for the caller's own session. */
export type ToolContext = {
  /** A Convex client already authenticated as the caller. Throws if no session. */
  convex: () => Promise<Pick<ConvexHttpClient, "query">>;
};

export type ToolOutput = {
  /** Shown to the model as the call's text content. */
  text: string;
  /** Machine-readable result, validated against `outputSchema` when present. */
  structured?: Record<string, unknown>;
};

export type McpToolRow = {
  name: string;
  title: string;
  description: string;
  role: "admin";
  scope: McpScope;
  writes: boolean;
  annotations: ToolAnnotations;
  inputSchema: z.ZodRawShape;
  outputSchema?: z.ZodRawShape;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutput>;
};

/** Keeps `run`'s `args` typed from the row's own `inputSchema`. */
function defineTool<I extends z.ZodRawShape>(
  row: Omit<McpToolRow, "inputSchema" | "run"> & {
    inputSchema: I;
    run: (
      args: z.infer<z.ZodObject<I>>,
      ctx: ToolContext,
    ) => Promise<ToolOutput>;
  },
): McpToolRow {
  return row as unknown as McpToolRow;
}

const READ_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const guide = defineTool({
  name: "guide",
  title: "Set-building guide",
  description:
    "How to judge answers when building sets: read this before answering anything.",
  role: "admin",
  scope: "sets:read",
  writes: false,
  annotations: READ_ANNOTATIONS,
  inputSchema: {},
  run: async () => ({ text: MCP_GUIDE }),
});

const setsToBuild = defineTool({
  name: "sets_to_build",
  title: "Sets to build",
  description:
    "List this year's sets that still need building (a BSC-linked set whose Base has no BSC-linked card). Optionally narrow to one sport.",
  role: "admin",
  scope: "sets:read",
  writes: false,
  annotations: READ_ANNOTATIONS,
  inputSchema: {
    sportId: z
      .string()
      .max(64)
      .optional()
      .describe("A sport id from this tool's own `sports` list; omit for every sport."),
  },
  outputSchema: {
    sets: z.array(
      z.object({ setId: z.string(), label: z.string(), sportLabel: z.string() }),
    ),
    total: z.number(),
    capped: z.boolean(),
    truncated: z.boolean(),
    sports: z.array(z.object({ sportId: z.string(), label: z.string() })),
  },
  run: async (args, ctx) => {
    const convex = await ctx.convex();
    const result = await convex.query(
      api.setsToBuild.setsToBuild,
      args.sportId ? { sportId: args.sportId } : {},
    );
    return {
      text: JSON.stringify(result),
      structured: result as unknown as Record<string, unknown>,
    };
  },
});

export const MCP_TOOLS: readonly McpToolRow[] = [guide, setsToBuild];

export function toolByName(name: string): McpToolRow | undefined {
  return MCP_TOOLS.find((tool) => tool.name === name);
}

/** The tools a credential holding `scopes` may list and call. */
export function toolsForScopes(scopes: readonly string[]): McpToolRow[] {
  return MCP_TOOLS.filter((tool) => scopes.includes(tool.scope));
}
