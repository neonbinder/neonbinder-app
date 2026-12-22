/**
 * What the MCP tells Clerk about itself (NEO-928).
 *
 * Clerk's Dashboard lists MCP servers, connected agents and token mints on its
 * own. Tool-call analytics, auth-failure counts and the MCP audit log appear
 * only when the server reports them, which `@clerk/mcp-tools` does:
 *
 *   - `clerkInstrumentHandler` wraps the request. It reports every refusal
 *     (a 401 challenge) and gives each verified request an `authInfo` that
 *     carries the report context.
 *   - `clerkInstrumentServer` (server.ts, `buildServer`) reports each
 *     `initialize`, list request and tool call: the tool's NAME, whether it
 *     succeeded, an error code and the time it took. Clerk is never sent a
 *     tool's arguments or its result.
 *
 * ## Why the pieces are shaped the way they are
 *
 *  - Our own `verifyCaller` stays the only judge of a credential: it is handed
 *    to Clerk's wrapper as `verifyToken`, so an API key, an opaque OAuth token
 *    and a JWT are all checked by the same code with the same rules as before.
 *    Clerk's wrapper builds its own 401 body and challenge; `server.ts` replaces
 *    them with ours, so every response stays what it was.
 *  - The auth info we hand Clerk never holds the bearer credential. Its token
 *    field is the credential's PUBLIC id (`ak_…` or the OAuth token's id).
 *  - A Convex HTTP action has no `ctx.waitUntil`. The wrapper is given a
 *    `waitUntil` that collects its promises; `settle()` awaits them (for at most
 *    REPORT_WAIT_CAP_MS, swallowing every error) just before the response goes
 *    out.
 *  - Clerk gathers a burst of refusals for one second before it reports them, so
 *    a refusal that waited for its report would be an answer a stranger can
 *    stretch by a second per request. A request with no credential at all never
 *    waits, and of the other refusals only one in REFUSAL_WAIT_INTERVAL_MS does
 *    (`claimRefusalWait`); the rest hand off only what is already recorded, and
 *    their own events leave with the next waited drain or the next verified
 *    request's flush (the recording is module-level, shared by the isolate).
 *  - The whole reporting path is behind `MCP_CLERK_REPORTING` (see
 *    `clerkReportingEnabled`).
 *  - The reports leave through `reportingFetch`, a stable module-level `fetch`
 *    that records the request instead of sending it. `settle()` then hands each
 *    recorded batch to `deps.reportToClerk`, which in production schedules an
 *    internal action (`mcpReport.send`). The secret key therefore never sits in
 *    scheduler args (the action adds it from its own env), and Clerk being slow
 *    or down never delays the MCP's answer. One shared fetch function means
 *    one reporter per isolate; a per-request closure would leak one per call.
 */

import {
  McpAuthError,
  McpTokenVerificationError,
  toClerkAuthInfo,
  type ClerkAuthInfo,
} from "@clerk/mcp-tools/fetch";
import { SUBMIT_FEEDBACK_TOOL_NAME, submitFeedbackTool } from "@clerk/mcp-tools/tools";
import type { McpCaller, McpScope } from "./auth";

/** The longest a response waits for its reports to be handed off. */
export const REPORT_WAIT_CAP_MS = 1500;

/** The shortest gap between two refusals that wait for their reports. */
export const REFUSAL_WAIT_INTERVAL_MS = 10_000;

/**
 * Whether this deployment reports to Clerk (and offers `submit_feedback`, which
 * also posts to Clerk): `MCP_CLERK_REPORTING` is exactly "1". Off when unset.
 */
export function clerkReportingEnabled(): boolean {
  return process.env.MCP_CLERK_REPORTING === "1";
}

let lastRefusalWaitAt = Number.NEGATIVE_INFINITY;

/**
 * True when a refusal may wait for its report: the last refusal that did wait
 * was at least REFUSAL_WAIT_INTERVAL_MS ago. Claiming records now.
 */
export function claimRefusalWait(now: number = Date.now()): boolean {
  if (now - lastRefusalWaitAt < REFUSAL_WAIT_INTERVAL_MS) return false;
  lastRefusalWaitAt = now;
  return true;
}

/** Test hook: the next refusal waits again. */
export function resetRefusalWaitGate(): void {
  lastRefusalWaitAt = Number.NEGATIVE_INFINITY;
}

/** The Clerk events batch the stable fetch recorded: a JSON string, never a credential. */
export type ClerkReportBatch = { batch: string };

// ---------------------------------------------------------------------------
// The recording fetch
// ---------------------------------------------------------------------------

const outbox: ClerkReportBatch[] = [];

/**
 * Passed to Clerk's reporter as `reporting.fetch`. It records the batch (the
 * `authorization` header, which holds our secret key, is never kept) and answers
 * as Clerk's ingest would, so the reporter's bookkeeping stays quiet.
 */
export const reportingFetch: typeof fetch = async (_url, init) => {
  const body = typeof init?.body === "string" ? init.body : "";
  let accepted = 0;
  try {
    const events = (JSON.parse(body) as { events?: unknown }).events;
    if (Array.isArray(events)) accepted = events.length;
  } catch {
    // not ours to judge: an unreadable body is recorded as is, and dropped later
  }
  outbox.push({ batch: body });
  return new Response(JSON.stringify({ accepted }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

/** Everything recorded so far, removed. */
export function takeOutbox(): ClerkReportBatch[] {
  return outbox.splice(0, outbox.length);
}

// ---------------------------------------------------------------------------
// One request's reporting flight
// ---------------------------------------------------------------------------

/** The slice of a Worker `ExecutionContext` Clerk's wrapper calls. */
export type ReportContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
};

export type ReportFlight = {
  ctx: ReportContext;
  /**
   * Awaits Clerk's pending reports and hands them off, for at most `capMs`
   * (default REPORT_WAIT_CAP_MS). With `capMs` 0 nothing is awaited but the
   * hand-off of what is already recorded. Never throws.
   */
  settle(capMs?: number): Promise<void>;
};

/**
 * `ship` absent: nothing is handed off (reporting is off, as in unit tests that
 * do not look at it); the flight still collects and awaits the wrapper's work.
 */
export function beginReportFlight(
  ship: ((batch: ClerkReportBatch) => Promise<void>) | undefined,
): ReportFlight {
  const pending: Promise<unknown>[] = [];
  const ctx: ReportContext = {
    waitUntil: (promise) => {
      pending.push(Promise.resolve(promise).catch(() => undefined));
    },
    passThroughOnException: () => {},
  };
  const settle = async (capMs: number = REPORT_WAIT_CAP_MS) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, capMs);
    });
    try {
      await Promise.race([
        (async () => {
          if (capMs > 0) await Promise.all(pending);
          const batches = takeOutbox();
          if (ship) await Promise.all(batches.map((b) => ship(b).catch(() => undefined)));
        })(),
        cap,
      ]);
    } catch {
      // reporting never fails a response
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  return { ctx, settle };
}

// ---------------------------------------------------------------------------
// Auth info for Clerk
// ---------------------------------------------------------------------------

/**
 * The caller as Clerk's reporter reads it: user id, OAuth client id, token id.
 * An API key reports its own public id for the last two (it has no OAuth
 * client); an OAuth token reports its client and its token id. `token` is the
 * public credential id, never the bearer secret.
 */
export function clerkAuthInfoFor(caller: McpCaller): ClerkAuthInfo {
  const info = toClerkAuthInfo(
    {
      isAuthenticated: true,
      tokenType: "oauth_token",
      id: caller.credentialId,
      subject: caller.subject,
      userId: caller.subject,
      clientId: caller.clientId ?? caller.credentialId,
      scopes: caller.scopes,
      getToken: async () => caller.credentialId,
    } as Parameters<typeof toClerkAuthInfo>[0],
    caller.credentialId,
  );
  if (!info) throw new McpAuthError(new Error("caller could not be described to Clerk"));
  return info;
}

/** A credential our verifier refused: Clerk's wrapper answers 401 and reports it. */
export function rejectedCredential(): McpTokenVerificationError {
  return new McpTokenVerificationError("token-invalid", "credential refused");
}

/** Our verifier could not decide (Clerk unreachable, not configured): no verdict on the token. */
export function undecidedCredential(reason: string): McpAuthError {
  return new McpAuthError(new McpTokenVerificationError(reason, "credential not checked"));
}

// ---------------------------------------------------------------------------
// submit_feedback
// ---------------------------------------------------------------------------

export const FEEDBACK_TOOL_NAME: string = SUBMIT_FEEDBACK_TOOL_NAME;

/** The scope a credential needs to see and call `submit_feedback`: it is a read tool. */
export const FEEDBACK_SCOPE: McpScope = "sets:read";

/** The result of a feedback call, as Clerk's tool returns it. */
export type FeedbackResult = { isError?: boolean } & Record<string, unknown>;

export type FeedbackRegistration = {
  name: string;
  config: Record<string, unknown>;
  callback: (input: unknown, extra: unknown) => Promise<FeedbackResult>;
};

/**
 * Clerk's `submit_feedback` tool, for agents to report a gap in these tools to
 * the NeonBinder developers (it lands in the Clerk Dashboard). The feedback
 * goes to Clerk with a plain `fetch`: unlike the activity reports it is a
 * call the agent is waiting on, and its answer says whether it was stored.
 */
export function feedbackRegistration(
  secretKey: string,
  serverInfo: { name: string; version: string },
): FeedbackRegistration {
  const [name, config, callback] = submitFeedbackTool({ secretKey, server: serverInfo });
  return {
    name,
    config: config as unknown as Record<string, unknown>,
    callback: callback as unknown as FeedbackRegistration["callback"],
  };
}
