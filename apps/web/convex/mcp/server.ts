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
 *  - A tool that failed is a result with `isError`: NeonBinder's own refusal
 *    sentence, or a fixed one. toolError.ts is the only judge of which.
 *
 * ## Reporting to Clerk
 *
 *  Authentication runs inside Clerk's `clerkInstrumentHandler` with our own
 *  verifier, and every server is passed to `clerkInstrumentServer`, so Clerk's
 *  Dashboard shows the tool calls, refusals and agents of this endpoint (the
 *  name, outcome and timing of each call, never its arguments or results).
 *  reporting.ts explains how that fits a Convex HTTP action. Clerk's own
 *  `submit_feedback` tool is registered like a read tool (`sets:read`, admins).
 *
 *  All of it is behind the `MCP_CLERK_REPORTING` environment variable: only the
 *  exact value "1" turns it on (reports to Clerk AND `submit_feedback`, which
 *  also posts to Clerk). Unset, the endpoint behaves as it did before NEO-928
 *  reported anything. Set it per deployment, like `MCP_RESOURCE_URL` (auth.ts).
 *  - The Clerk session id is returned as `Mcp-Session-Id` on the `initialize`
 *    response (the session is opened there) and on any later call that opens or
 *    reuses one, so the next call can echo it (session.ts). Every call
 *    re-checks that the echoed session is active and owned by the verified
 *    caller; a call without a usable header uses the session stored for the
 *    user (`mcpSessions.ts`, NEO-1185), and opens one only when there is none.
 *
 * ## Slowing down
 *
 *  - Every refusal for calling too often names the wait, in the same words: a
 *    429 with `Retry-After`, or a writing tool's error. A refused session logs
 *    `mcp_session_refused` with the budget that refused it.
 */

import { clerkInstrumentHandler, clerkInstrumentServer } from "@clerk/mcp-tools/fetch";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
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
  type CallerResult,
  type McpCaller,
  type McpConfig,
  type McpScope,
} from "./auth";
import { mcpGuide } from "./guide";
import {
  takeMcpCall,
  takeMcpRefusalReportWait,
  takeMcpSession,
  type SessionTake,
  type Take,
} from "./limits";
import {
  FEEDBACK_SCOPE,
  FEEDBACK_TOOL_NAME,
  beginReportFlight,
  clerkAuthInfoFor,
  clerkReportingEnabled,
  feedbackRegistration,
  rejectedCredential,
  reportingFetch,
  undecidedCredential,
  type ClerkReportBatch,
} from "./reporting";
import {
  toolByName,
  toolsForScopes,
  type McpToolRow,
  type ToolContext,
  type WriteClient,
  type WriteToolContext,
} from "./registry";
import {
  openSession,
  sessionStoreOf,
  type McpSession,
  type McpSessionFrom,
  type McpSessionStore,
} from "./session";
import {
  TOOL_FAILED_TEXT,
  toolFailure,
  type ToolFailure,
  type ToolFailureReason,
} from "./toolError";

const SERVER_INFO = { name: "neonbinder", version: "0.1.0" } as const;

/** Largest request body we read. A tool call is a few hundred bytes. */
const MAX_BODY_BYTES = 64 * 1024;

/** Longest `Mcp-Session-Id` we pass on (a Clerk session id is ~30 characters). */
const MAX_SESSION_HEADER_CHARS = 200;

/** What an over-limit call tells the model: our words and the wait, no counts, no upstream text. */
const rateLimitedText = (retryAfterSeconds: number) =>
  `NeonBinder is receiving calls too quickly from this account. Slow down: wait ${retryAfterSeconds} ${
    retryAfterSeconds === 1 ? "second" : "seconds"
  }, then carry on with fewer calls.`;

/** The method names a log line may carry; a caller's own made-up one is logged as "other". */
const LOGGED_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "notifications/cancelled",
  "ping",
  "tools/list",
  "tools/call",
]);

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
  makeConvexClient: (jwt: string) => WriteClient;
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
  takeSession?: (subject: string) => Promise<SessionTake>;
  /** Where the user's session is kept between calls. Absent = nothing is reused (tests). */
  sessionStore?: McpSessionStore;
  /**
   * Takes the one global token that lets a refusal wait for its Clerk report
   * (limits.ts, S1): `true` = this refusal waits, `false` = it answers at once.
   * Never throws; an error is `false`. Absent = every refusal may wait (tests).
   */
  takeRefusalReportWait?: () => Promise<boolean>;
  /** Reports one finished call (PostHog). Never awaited for its result, never throws. Absent = none. */
  recordUsage?: (subject: string, event: McpUsageEvent) => Promise<void>;
  /**
   * Hands one batch of MCP activity reports to Clerk (reporting.ts). Absent =
   * nothing is reported to Clerk and `submit_feedback` is not offered (the
   * `MCP_CLERK_REPORTING` flag is off; tests). A failure here never reaches the caller.
   */
  reportToClerk?: (batch: ClerkReportBatch) => Promise<void>;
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
    sessionStore: sessionStoreOf(ctx),
    takeRefusalReportWait: () => takeMcpRefusalReportWait(ctx),
    recordUsage: async (subject, event) => {
      if (!process.env.POSTHOG_API_KEY || !shouldCaptureAdapterEvents()) return;
      const deployment = deploymentName();
      await ctx.scheduler.runAfter(0, internal.posthog.captureEvent, {
        distinctId: subject,
        event: "mcp_tool_call",
        properties: { ...event, ...(deployment ? { deployment } : {}) },
      });
    },
    // Off unless MCP_CLERK_REPORTING is "1": no reports and no submit_feedback.
    ...(clerkReportingEnabled()
      ? {
          reportToClerk: async (batch: ClerkReportBatch) => {
            await ctx.scheduler.runAfter(0, internal.mcpReport.send, batch);
          },
        }
      : {}),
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

/** The one 429 every MCP slow-down is: the same words and wait in the text and in `Retry-After`. */
function slowDown(retryAfterSeconds: number): Response {
  return rpcError(429, -32000, rateLimitedText(retryAfterSeconds), {
    "retry-after": String(retryAfterSeconds),
  });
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

  // Authentication runs inside Clerk's wrapper (`clerkInstrumentHandler`) so that
  // Clerk is told of every tool call and of a sample of credentialed refusals
  // (reporting.ts; our own mcp_auth_failed log line records every refusal and is
  // the audit trail). The verdict is
  // still ours: `verifyCaller` is the wrapper's `verifyToken`, and a request the
  // wrapper refuses is answered with OUR response for that verdict (below), never
  // with the wrapper's own body or challenge.
  let verdict: CallerResult | undefined;
  let reachedHandler = false;
  const flight = beginReportFlight(deps.reportToClerk);
  const authed = clerkInstrumentHandler(
    async (verified, { authInfo }) => {
      reachedHandler = true;
      if (!verdict?.ok) throw new Error("handler reached without a verified caller");
      return handleVerified(verified, verdict.caller, authInfo, config, deps);
    },
    {
      // No public methods: a request without a credential is always refused.
      discoverable: false,
      verifyToken: async () => {
        verdict = await verifyCaller(request, config);
        if (verdict.ok) return clerkAuthInfoFor(verdict.caller);
        throw verdict.reason === "unauthorized"
          ? rejectedCredential()
          : undecidedCredential(verdict.reason);
      },
      // Only this server's own tool names are ever reported, so a stranger's
      // made-up name in a tokenless tools/call never reaches Clerk.
      reporting: deps.reportToClerk
        ? { fetch: reportingFetch, tools: (name) => scopeForTool(name, true) !== undefined }
        : false,
    },
  );
  let response = await authed(request, { CLERK_SECRET_KEY: config.secretKey }, flight.ctx);
  if (!reachedHandler) {
    // The wrapper refused before asking us, on a header it did not like: our own
    // verifier decides (and logs), as it always did.
    if (verdict === undefined && request.headers.has("authorization")) {
      verdict = await verifyCaller(request, config);
    }
    response = (await refusalFor(verdict, request, config)) ?? response;
  }
  // No Authorization header at all (an OAuth client's first discovery request),
  // or a refusal made before any call to Clerk (a non-Bearer scheme, a token over
  // the length cap): answered at once, never waiting for a report, never asking
  // the limiter, since nothing worth waiting for was gathered.
  const noCredential =
    !reachedHandler &&
    (verdict === undefined || (!verdict.ok && verdict.noClerkCall === true));

  // Read the answer through (a Convex HTTP action must not stream past its own
  // return), so Clerk's reports, which are sent once the response is over, can
  // finish; then hand them off. Neither can change the response. A refusal
  // waits for its report only once per REFUSAL_WAIT_INTERVAL_MS, decided by the
  // rate limiter (limits.ts): Convex keeps no module state between requests.
  const bytes = await response.arrayBuffer();
  if (!noCredential) {
    await flight.settle(
      !reachedHandler && !(await mayWaitForReport(deps)) ? 0 : undefined,
    );
  }
  return new Response(bytes.byteLength > 0 ? bytes : null, {
    status: response.status,
    headers: response.headers,
  });
}

/**
 * Whether this refusal may wait for Clerk's report gather. With reporting off
 * there is nothing to wait for and the limiter is not touched. A limiter that
 * throws means no (the answer never depends on it).
 */
async function mayWaitForReport(deps: McpDeps): Promise<boolean> {
  if (!deps.reportToClerk || !deps.takeRefusalReportWait) return true;
  try {
    return await deps.takeRefusalReportWait();
  } catch {
    return false;
  }
}

/**
 * The response for a request Clerk's wrapper refused: the same ones this
 * endpoint always gave, whatever the wrapper's own body and challenge say.
 * `undefined` when there is nothing of ours to say (the wrapper's answer stands).
 */
async function refusalFor(
  verdict: CallerResult | undefined,
  request: Request,
  config: McpConfig,
): Promise<Response | undefined> {
  if (verdict === undefined) {
    // The wrapper refused before asking us, and there is no Authorization header:
    // nothing to check.
    console.warn(JSON.stringify({ msg: "mcp_auth_failed", stage: "missing_token" }));
    return unauthorized(config);
  }
  if (verdict.ok) return undefined;
  if (verdict.reason === "upstream") return json(502, { error: "auth upstream unavailable" });
  if (verdict.reason === "unconfigured") {
    // e.g. an OAuth JWT with no CLERK_JWT_KEY: fails closed, never verified remotely.
    return json(503, { error: "mcp is not configured" });
  }
  return unauthorized(config);
}

/** The scope a named tool needs, or undefined for a name this server does not know. */
function scopeForTool(name: string, feedbackOffered: boolean): McpScope | undefined {
  return (
    toolByName(name)?.scope ??
    (feedbackOffered && name === FEEDBACK_TOOL_NAME ? FEEDBACK_SCOPE : undefined)
  );
}

async function handleVerified(
  request: Request,
  caller: McpCaller,
  authInfo: AuthInfo | undefined,
  config: McpConfig,
  deps: McpDeps,
): Promise<Response> {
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
    const scope = scopeForTool(body.params.name, deps.reportToClerk !== undefined);
    if (scope && !caller.scopes.includes(scope)) {
      return insufficientScope(config, scope);
    }
  }

  // ---- build this caller's server, answer, discard it ---------------------
  const echoed = request.headers.get("mcp-session-id") ?? undefined;
  const validEchoed =
    echoed && echoed.length <= MAX_SESSION_HEADER_CHARS ? echoed : undefined;
  let session: McpSession | undefined;
  let client: WriteClient | undefined;
  const open = () =>
    openSession(config, caller.subject, validEchoed, {
      store: deps.sessionStore,
      takeSession: deps.takeSession ? () => deps.takeSession!(caller.subject) : undefined,
    });
  const method =
    typeof body?.method === "string" && LOGGED_METHODS.has(body.method) ? body.method : "other";
  // Set when this request was told to wait for its session (a budget, Clerk, or
  // another request still creating it): it is answered as the same 429
  // slow-down, whatever a tool made of the failure.
  const sessionRefused = () => (session && !session.ok ? session.refused : undefined);
  const refuseSession = (refused: NonNullable<ReturnType<typeof sessionRefused>>): Response => {
    console.warn(
      JSON.stringify({
        msg: "mcp_session_refused",
        budget: refused.budget,
        retryAfterSeconds: refused.retryAfterSeconds,
        method,
        via: caller.via,
        subject: caller.subject,
        credentialId: caller.credentialId,
      }),
    );
    return slowDown(refused.retryAfterSeconds);
  };
  // `submit_feedback` is on this caller's tools/list when this is true and the
  // caller is an admin (a signed-in non-admin's tools/list is empty), so a
  // non-admin may read the line in the instructions while the tool is not listed
  // for them. Accepted: the guide text is public. The guide names the tool only
  // when it is offered at all.
  const feedbackOffered =
    deps.reportToClerk !== undefined &&
    caller.scopes.includes(FEEDBACK_SCOPE) &&
    toolsForScopes(caller.scopes).length > 0;
  const ctx: WriteToolContext = {
    feedbackOffered,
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
  // hand the client its `Mcp-Session-Id`; later calls echo it. A client that
  // reconnects instead gets the session stored for the user. A Clerk failure
  // here does not fail initialize: the client just gets no header and the first
  // tool call opens one.
  if (body && body.method === "initialize") {
    session = await open();
    console.log(
      JSON.stringify({
        msg: "mcp_initialize",
        ...(session.ok ? { from: session.from } : {}),
        via: caller.via,
        subject: caller.subject,
        credentialId: caller.credentialId,
      }),
    );
    const refused = sessionRefused();
    if (refused) return refuseSession(refused);
  }

  const sessionFrom = () => (session?.ok ? session.from : undefined);
  let tools = toolsForScopes(caller.scopes);
  if (body && body.method === "tools/list") {
    tools = await onlyForAdmins(tools, ctx);
    const refused = sessionRefused();
    if (refused) return refuseSession(refused);
  }
  // What a failed call needs to know of the session, without opening one.
  const explain = (error: unknown) => {
    const opened = client;
    return toolFailure(error, {
      missing: session?.ok === false,
      ...(opened
        ? { isAdmin: async () => (await opened.query(api.mcpAccess.whoami, {})).isAdmin }
        : {}),
    });
  };
  const server = buildServer(tools, ctx, caller, sessionFrom, deps, config, explain);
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
  const response = await transport.handleRequest(forwarded, { parsedBody: parsed, authInfo });
  const refused = sessionRefused();
  if (refused) return refuseSession(refused);

  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (session?.ok) headers.set("mcp-session-id", session.sessionId);
  return new Response(response.body, { status: response.status, headers });
}

/**
 * One audit line per tool call: who (the Clerk user and the PUBLIC credential
 * id), which tool, how it ended and, when it failed, a reason CODE. Never the
 * inputs, an error's words, the key, a token or the JWT.
 */
function toolCallLine(
  tool: string,
  caller: McpCaller,
  ok: boolean,
  from: McpSessionFrom | undefined,
  reason?: "rate_limited" | ToolFailureReason,
): string {
  return JSON.stringify({
    msg: "mcp_tool_call",
    tool,
    via: caller.via,
    subject: caller.subject,
    credentialId: caller.credentialId,
    reusedSession: from !== undefined && from !== "created",
    ...(from ? { from } : {}),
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

/**
 * One finished call as the usage event sees it. Fire and forget: usage never
 * delays or fails the call it describes.
 */
function reportUsage(
  deps: McpDeps,
  caller: McpCaller,
  tool: { name: string; dryRun?: true },
  started: number,
  ok: boolean,
): void {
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
}

function buildServer(
  tools: readonly McpToolRow[],
  ctx: WriteToolContext,
  caller: McpCaller,
  sessionFrom: () => McpSessionFrom | undefined,
  deps: McpDeps,
  config: McpConfig,
  explain: (error: unknown) => Promise<ToolFailure>,
): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: mcpGuide(ctx.feedbackOffered) });
  // Before any tool is registered, so every tool call, initialize and list
  // request is reported to Clerk (reporting.ts) and each tool's own time is
  // measured. Clerk's own `submit_feedback` is registered by us below, so it
  // goes through the same scope, session and usage rules as every other tool.
  if (deps.reportToClerk) clerkInstrumentServer(server, { tools: false });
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
        const report = (ok: boolean) => reportUsage(deps, caller, tool, started, ok);
        try {
          // The request's `calls` token was taken in handleMcpPost; a writing
          // tool takes the `writes` one as well.
          const within = tool.writes ? await deps.takeCall?.(caller, "writes") : undefined;
          if (within && !within.ok) {
            // Logged, but no usage event: a refused call never ran.
            console.warn(toolCallLine(tool.name, caller, false, sessionFrom(), "rate_limited"));
            return {
              isError: true,
              content: [{ type: "text" as const, text: rateLimitedText(within.retryAfterSeconds) }],
            };
          }
          const out = await tool.run(args, ctx);
          // Which tool and how it ended. Never the inputs, never a token.
          console.log(toolCallLine(tool.name, caller, true, sessionFrom()));
          report(true);
          return {
            content: [{ type: "text" as const, text: out.text }],
            ...(out.structured ? { structuredContent: out.structured } : {}),
          };
        } catch (error) {
          const failure = await explain(error);
          console.warn(
            toolCallLine(tool.name, caller, false, sessionFrom(), failure.reason),
          );
          report(false);
          return {
            isError: true,
            content: [{ type: "text" as const, text: failure.text }],
          };
        }
      },
    );
  }
  // `submit_feedback` is a read tool: listed where the other tools are (so never
  // for a signed-in non-admin's tools/list), needing `sets:read`, taking only the
  // request's own `calls` token, and counted in usage like the rest. Only an
  // admin may use it, decided the way every tool's is: through the caller's own
  // session, by the public Convex function the web app uses.
  if (ctx.feedbackOffered && tools.length > 0) {
    const feedback = feedbackRegistration(config.secretKey, SERVER_INFO);
    server.registerTool(
      feedback.name,
      feedback.config as never,
      (async (input: unknown, extra: unknown) => {
        const started = Date.now();
        const usage = { name: feedback.name };
        try {
          const convex = await ctx.convex();
          const { isAdmin } = await convex.query(api.mcpAccess.whoami, {});
          if (!isAdmin) throw new Error("not an admin");
          const result = await feedback.callback(input, extra);
          const ok = result.isError !== true;
          const line = toolCallLine(
            feedback.name,
            caller,
            ok,
            sessionFrom(),
            ok ? undefined : "failed",
          );
          if (ok) console.log(line);
          else console.warn(line);
          reportUsage(deps, caller, usage, started, ok);
          return result;
        } catch (error) {
          const failure = await explain(error);
          console.warn(
            toolCallLine(feedback.name, caller, false, sessionFrom(), failure.reason),
          );
          reportUsage(deps, caller, usage, started, false);
          return {
            isError: true,
            content: [{ type: "text" as const, text: failure.text }],
          };
        }
      }) as never,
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
