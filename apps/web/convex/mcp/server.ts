/**
 * The MCP server (NEO-928): stateless Streamable HTTP at `POST /mcp`.
 *
 * A remote MCP server any LLM client can be pointed at (Claude, ChatGPT, Gemini
 * and the next ones). It is deliberately thin: it authenticates the caller
 * (auth.ts), opens the caller's own Convex session (session.ts) and lets a tool
 * call a public Convex function as that user (registry.ts). No rule lives here.
 *
 * ## Transport
 *
 *  - POST /mcp carries one JSON-RPC message. JSON responses only, no SSE, so a
 *    request is one request and a client never holds a stream open.
 *  - GET and DELETE answer 405 to a verified caller: there is no
 *    server-initiated stream and no server-held session to end. Without a valid
 *    credential they get the same 401 challenge as POST.
 *  - A JSON array (a batch) is refused: the 2025-06-18 revision dropped batching.
 *  - Notifications and client responses are accepted with 202 and no body.
 *  - No CORS. These clients call from a server or a desktop app, never a page.
 *  - Protocol version negotiation, `instructions` on initialize, ping and the
 *    tools/list + tools/call plumbing come from the official SDK's web-standard
 *    transport, which runs in Convex's default runtime. One server and one
 *    transport are built PER REQUEST: the SDK refuses to reuse a stateless
 *    transport, and the tool list depends on who is calling.
 *
 * ## Who may see what
 *
 *  - tools/list is the registry filtered by the caller's scopes.
 *  - A tools/call for a tool the caller's scopes do not cover is refused with
 *    403 and `WWW-Authenticate: … error="insufficient_scope"`, the signal a
 *    client uses to ask the user for more. A caller with none of this server's
 *    scopes gets that on every request.
 *
 * ## Responses
 *
 *  - 401 + `WWW-Authenticate: Bearer scope="sets:read sets:build",
 *    resource_metadata="<url>"` for any bad
 *    credential (one constant answer, like /machine/token), pointing the client
 *    at the protected-resource metadata so it can start an OAuth sign-in.
 *  - 502 Clerk did not answer; 503 not configured.
 *  - The Clerk session id is returned as `Mcp-Session-Id` on the `initialize`
 *    response (the session is opened there) and on any later call that opens or
 *    reuses one, so the next call can echo it (session.ts). Every call
 *    re-checks that the echoed session is active and owned by the verified
 *    caller; a call without the header opens a fresh session.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { ConvexHttpClient } from "convex/browser";
import { api, internal } from "../_generated/api";
import { httpAction, type ActionCtx } from "../_generated/server";
import { deploymentName, shouldCaptureAdapterEvents } from "../observability";
import {
  MCP_SCOPES,
  metadataUrlFor,
  readMcpConfig,
  verifyCaller,
  type McpCaller,
  type McpConfig,
} from "./auth";
import { MCP_GUIDE } from "./guide";
import { takeMcpCall, takeMcpSession, type Take } from "./limits";
import {
  toolByName,
  toolsForScopes,
  type McpToolRow,
  type ToolContext,
} from "./registry";
import { openSession, type McpSession } from "./session";

const SERVER_INFO = { name: "neonbinder", version: "0.1.0" } as const;

/** Largest request body we read. A tool call is a few hundred bytes. */
const MAX_BODY_BYTES = 64 * 1024;

/** Longest `Mcp-Session-Id` we pass on (a Clerk session id is ~30 characters). */
const MAX_SESSION_HEADER_CHARS = 200;

/** What an over-limit call tells the model. Constant: no counts, no upstream text. */
const RATE_LIMITED_TEXT =
  "NeonBinder is receiving calls too quickly from this account. Slow down: wait about a minute, then carry on with fewer calls.";

/** What a tool failure tells the model. Constant: no upstream text leaks. */
const TOOL_FAILED_TEXT =
  "NeonBinder could not run this tool for this account. It may not be signed in as an admin, or the service may be unavailable. Try again, or ask the admin to check their access.";

/** One tool call, as the usage event sees it. Never the inputs or the answers. */
export type McpUsageEvent = {
  tool: string;
  via: McpCaller["via"];
  credentialId: string;
  ok: boolean;
  ms: number;
  dryRun: boolean;
};

/** Injected by tests; production uses the loopback client on this deployment. */
export type McpDeps = {
  makeConvexClient: (jwt: string) => Pick<ConvexHttpClient, "query" | "action">;
  /**
   * Takes one token of a budget for this caller (`calls`: every request;
   * `writes`: a tool call that writes, on top of its `calls` token); `ok:
   * false` = over the limit. Absent = unlimited (tests).
   */
  takeCall?: (
    who: { subject: string; credentialId: string },
    budget: "calls" | "writes",
  ) => Promise<Take>;
  /**
   * Takes one token of the per-user budget for opening a NEW Clerk session
   * (never taken on reuse). Absent = unlimited (tests).
   */
  takeSession?: (subject: string) => Promise<Take>;
  /** Reports one finished call (PostHog). Never awaited for its result, never throws. Absent = none. */
  recordUsage?: (subject: string, event: McpUsageEvent) => Promise<void>;
};

const loopbackClient = (jwt: string) => {
  const url = process.env.CONVEX_CLOUD_URL;
  if (!url) throw new Error("CONVEX_CLOUD_URL is not set");
  const client = new ConvexHttpClient(url);
  client.setAuth(jwt);
  return client;
};

/** Production wiring for one request: loopback client, the rate limiter, PostHog. */
export function productionDeps(ctx: ActionCtx): McpDeps {
  return {
    makeConvexClient: loopbackClient,
    takeCall: (who, budget) => takeMcpCall(ctx, who, budget),
    takeSession: (subject) => takeMcpSession(ctx, subject),
    recordUsage: async (subject, event) => {
      if (!process.env.POSTHOG_API_KEY || !shouldCaptureAdapterEvents()) return;
      const deployment = deploymentName();
      await ctx.scheduler.runAfter(0, internal.posthog.captureEvent, {
        distinctId: subject,
        event: "mcp_tool_call",
        properties: { ...event, ...(deployment ? { deployment } : {}) },
      });
    },
  };
}

const defaultDeps: McpDeps = { makeConvexClient: loopbackClient };

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function rpcError(status: number, code: number, message: string, headers = {}) {
  return json(status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

/** The one 429 every MCP slow-down is: constant text, the limiter's own wait. */
function slowDown(retryAfterSeconds: number): Response {
  return rpcError(429, -32000, RATE_LIMITED_TEXT, { "retry-after": String(retryAfterSeconds) });
}

function challenge(metadataUrl: string, extra = ""): string {
  return `Bearer ${extra}resource_metadata="${metadataUrl}"`;
}

function unauthorized(config: McpConfig): Response {
  return json(
    401,
    { error: "invalid credentials" },
    {
      "www-authenticate": challenge(config.metadataUrl, `scope="${MCP_SCOPES.join(" ")}", `),
    },
  );
}

function insufficientScope(config: McpConfig, scope: string): Response {
  return json(
    403,
    { error: "insufficient scope" },
    {
      "www-authenticate": challenge(
        config.metadataUrl,
        `error="insufficient_scope", scope="${scope}", `,
      ),
    },
  );
}

// ---------------------------------------------------------------------------
// POST /mcp
// ---------------------------------------------------------------------------

export async function handleMcpPost(
  request: Request,
  deps: McpDeps = defaultDeps,
): Promise<Response> {
  const config = readMcpConfig();
  if (!config) {
    console.warn(JSON.stringify({ msg: "mcp_auth_failed", stage: "unconfigured" }));
    return json(503, { error: "mcp is not configured" });
  }
  const result = await verifyCaller(request, config);
  if (!result.ok) {
    if (result.reason === "upstream") {
      return json(502, { error: "auth upstream unavailable" });
    }
    if (result.reason === "unconfigured") {
      // e.g. an OAuth JWT with no CLERK_JWT_KEY: fails closed, never verified remotely.
      return json(503, { error: "mcp is not configured" });
    }
    return unauthorized(config);
  }
  const { caller } = result;

  // A credential that carries none of this server's scopes can do nothing here.
  if (!caller.scopes.some((s) => (MCP_SCOPES as readonly string[]).includes(s))) {
    return insufficientScope(config, MCP_SCOPES[0]);
  }

  // ---- meter every verified request ---------------------------------------
  // Before the body, before any Clerk call (openSession, whoami): initialize,
  // tools/list and tools/call all cost this caller one `mcpCalls` token, so a
  // flood of cheap calls cannot spend Clerk's rate limit. The extra `mcpWrites`
  // token for a writing tool is taken in the tool handler.
  try {
    const within = await deps.takeCall?.(caller, "calls");
    if (within && !within.ok) {
      console.warn(
        JSON.stringify({
          msg: "mcp_rate_limited",
          via: caller.via,
          subject: caller.subject,
          credentialId: caller.credentialId,
        }),
      );
      return slowDown(within.retryAfterSeconds);
    }
  } catch {
    // The limiter is the guard: if it cannot answer, the request does not run.
    return rpcError(503, -32603, TOOL_FAILED_TEXT);
  }

  // ---- the body -----------------------------------------------------------
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    return rpcError(413, -32600, "Request too large");
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    return rpcError(413, -32600, "Request too large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return rpcError(400, -32700, "Parse error");
  }
  if (Array.isArray(parsed)) {
    return rpcError(400, -32600, "Batch requests are not supported");
  }

  // ---- scope check for a named tool ---------------------------------------
  const body = parsed as { method?: unknown; params?: { name?: unknown } };
  if (body && body.method === "tools/call" && typeof body.params?.name === "string") {
    const tool = toolByName(body.params.name);
    if (tool && !caller.scopes.includes(tool.scope)) {
      return insufficientScope(config, tool.scope);
    }
  }

  // ---- build this caller's server, answer, discard it ---------------------
  const echoed = request.headers.get("mcp-session-id") ?? undefined;
  const validEchoed =
    echoed && echoed.length <= MAX_SESSION_HEADER_CHARS ? echoed : undefined;
  let session: McpSession | undefined;
  let client: Pick<ConvexHttpClient, "query" | "action"> | undefined;
  const open = () =>
    openSession(
      config,
      caller.subject,
      validEchoed,
      deps.takeSession ? () => deps.takeSession!(caller.subject) : undefined,
    );
  // Set when the per-user new-session budget refused this request: it is
  // answered as the same 429 slow-down, whatever a tool made of the failure.
  const sessionRefused = () =>
    session && !session.ok && session.retryAfterSeconds !== undefined
      ? session.retryAfterSeconds
      : undefined;
  const ctx: ToolContext = {
    convex: async () => {
      if (!client) {
        session ??= await open();
        if (!session.ok) throw new Error("no session");
        client = deps.makeConvexClient(session.jwt);
      }
      return client;
    },
  };

  // `initialize` opens the caller's Clerk session so the InitializeResult can
  // hand the client its `Mcp-Session-Id`; later calls echo it and skip the
  // three-call create. A Clerk failure here does not fail initialize: the
  // client just gets no header and the first tool call opens one.
  if (body && body.method === "initialize") {
    session = await open();
    const wait = sessionRefused();
    if (wait !== undefined) return slowDown(wait);
  }

  const reusedSession = () =>
    session?.ok === true && validEchoed !== undefined && session.sessionId === validEchoed;
  let tools = toolsForScopes(caller.scopes);
  if (body && body.method === "tools/list") {
    tools = await onlyForAdmins(tools, ctx);
    const wait = sessionRefused();
    if (wait !== undefined) return slowDown(wait);
  }
  const server = buildServer(tools, ctx, caller, reusedSession, deps);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);

  // The SDK hands every handler `extra.requestInfo.headers`. The caller's
  // bearer credential is already verified and must not reach a handler.
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.delete("authorization");
  forwardedHeaders.delete("cookie");
  const forwarded = new Request(request.url, {
    method: "POST",
    headers: forwardedHeaders,
    body: text,
  });
  const response = await transport.handleRequest(forwarded, { parsedBody: parsed });
  const wait = sessionRefused();
  if (wait !== undefined) return slowDown(wait);

  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (session?.ok) headers.set("mcp-session-id", session.sessionId);
  return new Response(response.body, { status: response.status, headers });
}

/**
 * One audit line per tool call: who (the Clerk user and the PUBLIC credential
 * id), which tool, how it ended. Never the inputs, the key, a token or the JWT.
 */
function toolCallLine(
  tool: string,
  caller: McpCaller,
  ok: boolean,
  reusedSession: boolean,
  reason?: "rate_limited",
): string {
  return JSON.stringify({
    msg: "mcp_tool_call",
    tool,
    via: caller.via,
    subject: caller.subject,
    credentialId: caller.credentialId,
    reusedSession,
    ok,
    ...(reason ? { reason } : {}),
  });
}

/**
 * `tools/list` for a signed-in non-admin is empty: every tool would only refuse
 * them. Cosmetic, never a gate (each tool's own Convex function still calls
 * `requireAdmin`), so anything that goes wrong lists the tools as before.
 */
async function onlyForAdmins(
  tools: McpToolRow[],
  ctx: ToolContext,
): Promise<McpToolRow[]> {
  try {
    const convex = await ctx.convex();
    const { isAdmin } = await convex.query(api.mcpAccess.whoami, {});
    return isAdmin ? tools : [];
  } catch {
    return tools;
  }
}

function buildServer(
  tools: readonly McpToolRow[],
  ctx: ToolContext,
  caller: McpCaller,
  reusedSession: () => boolean,
  deps: McpDeps,
): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: MCP_GUIDE });
  if (tools.length === 0) {
    // The SDK wires tools/list only once a tool is registered. A credential
    // whose scopes cover no tool still gets an honest empty list, not
    // "method not found".
    server.server.registerCapabilities({ tools: {} });
    server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
  }
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        annotations: tool.annotations,
      },
      async (args: Record<string, unknown>) => {
        const started = Date.now();
        // Fire and forget: usage never delays or fails the call it describes.
        const report = (ok: boolean) => {
          try {
            void deps
              .recordUsage?.(caller.subject, {
                tool: tool.name,
                via: caller.via,
                credentialId: caller.credentialId,
                ok,
                ms: Date.now() - started,
                dryRun: tool.dryRun === true,
              })
              ?.catch(() => {});
          } catch {
            // telemetry never fails a call
          }
        };
        try {
          // The request's `calls` token was taken in handleMcpPost; a writing
          // tool takes the `writes` one as well.
          const within = tool.writes ? await deps.takeCall?.(caller, "writes") : undefined;
          if (within && !within.ok) {
            // Logged, but no usage event: a refused call never ran.
            console.warn(toolCallLine(tool.name, caller, false, reusedSession(), "rate_limited"));
            return {
              isError: true,
              content: [{ type: "text" as const, text: RATE_LIMITED_TEXT }],
            };
          }
          const out = await tool.run(args, ctx);
          // Which tool and how it ended. Never the inputs, never a token.
          console.log(toolCallLine(tool.name, caller, true, reusedSession()));
          report(true);
          return {
            content: [{ type: "text" as const, text: out.text }],
            ...(out.structured ? { structuredContent: out.structured } : {}),
          };
        } catch {
          console.warn(toolCallLine(tool.name, caller, false, reusedSession()));
          report(false);
          return {
            isError: true,
            content: [{ type: "text" as const, text: TOOL_FAILED_TEXT }],
          };
        }
      },
    );
  }
  return server;
}

// ---------------------------------------------------------------------------
// GET / DELETE /mcp and the resource metadata
// ---------------------------------------------------------------------------

/**
 * GET and DELETE: a client that probes with either before it holds a token gets
 * the same challenge POST gives, so discovery can start from any method. A
 * verified caller gets the 405.
 */
export async function handleMcpMethodNotAllowed(request: Request): Promise<Response> {
  const config = readMcpConfig();
  if (!config) {
    console.warn(JSON.stringify({ msg: "mcp_auth_failed", stage: "unconfigured" }));
    return json(503, { error: "mcp is not configured" });
  }
  const result = await verifyCaller(request, config);
  if (!result.ok) {
    if (result.reason === "upstream") return json(502, { error: "auth upstream unavailable" });
    if (result.reason === "unconfigured") return json(503, { error: "mcp is not configured" });
    return unauthorized(config);
  }
  return rpcError(405, -32000, "Method not allowed", { allow: "POST" });
}

/**
 * RFC 9728 protected-resource metadata: which resource this is and which
 * authorization server issues tokens for it (Clerk). Public by design.
 */
export function handleResourceMetadata(): Response {
  const config = readMcpConfig();
  if (!config || metadataUrlFor(config.resourceUrl) === null) {
    return json(503, { error: "mcp is not configured" });
  }
  return json(200, {
    resource: config.resourceUrl,
    authorization_servers: [config.fapiOrigin],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "NeonBinder",
  });
}

export const mcpPost = httpAction(async (ctx, request) =>
  handleMcpPost(request, productionDeps(ctx)),
);
export const mcpMethodNotAllowed = httpAction(async (_ctx, request) =>
  handleMcpMethodNotAllowed(request),
);
export const mcpResourceMetadata = httpAction(async () => handleResourceMetadata());
