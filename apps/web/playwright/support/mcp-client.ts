/**
 * NEO-928, NEO-940: a minimal client for NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`),
 * driven with Node's `fetch` and an admin's API key as the Bearer (made on Profile -> API Keys by
 * `support/api-keys.ts`).
 *
 * SECRET (GUIDE hard rule 7): every call carries the key. A spec using this sets
 * `test.use({ screenshot: "off", trace: "off" })` (a local trace records request headers), keeps the
 * key in memory only, and revokes it in the body or its `finally`. Never send the key through
 * Playwright's request API: a call that times out or drops prints every request header into the list,
 * JSON, JUnit and blob reports, which CI publishes, and catching the error does not keep it out of the
 * blob (NEO-972). `post` uses `fetch` and throws an error of its own that names no header.
 *
 * Each call is a 7 s step (R5). `call` fails on a tool error with the tool's own text; `toolError`
 * is its mirror, for a call that must be refused; `callText` is for a tool that answers in text only.
 *
 * The session id is kept as private as the key (NEO-1185): compare two with `===` and assert the
 * boolean, so a red never prints one (`toBe(id)` would put both in the report).
 */
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { convexUrlOf } from "./scanner-app";

/** The revision this client speaks; the server's SDK supports it, so it is the one agreed. */
export const MCP_PROTOCOL = "2025-06-18";
/** R5: every MCP call is a 7 s step like any other write of ours. */
export const MCP_BUDGET = 7_000;

export type Json = Record<string, unknown>;

/** The `initialize` params this client sends. */
export const MCP_INIT_PARAMS = {
  protocolVersion: MCP_PROTOCOL,
  capabilities: {},
  clientInfo: { name: "neonbinder-e2e", version: "1.0.0" },
} as const;

/** The endpoint's host: the deployment's site host, beside the cloud host the page names. */
export async function mcpSiteUrl(page: Page): Promise<string> {
  return (await convexUrlOf(page)).replace(/\.convex\.cloud$/, ".convex.site");
}

type ToolResult = { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: Json };

/** One answer, its body already read. */
export interface McpResponse {
  status(): number;
  headers(): Record<string, string>;
  json(): unknown;
}

export interface McpClient {
  /** One raw POST; `anonymous` leaves the key off (the 401 check). */
  post(body: Json, opts?: { anonymous?: boolean }): Promise<McpResponse>;
  /**
   * `initialize` (the revision agreed, the server named, the guide on it, a session opened) and
   * `notifications/initialized`; returns the guide the server sent as its instructions.
   */
  initialize(): Promise<string>;
  /** One JSON-RPC request with the key; returns its `result`, failing on any error. */
  rpc(method: string, params: Json): Promise<Json>;
  /** A tool call's structured result; a tool error fails here with the tool's own text. */
  call(name: string, args: Json): Promise<Json>;
  /** A text-only tool's text (NEO-972): not a tool error, and no structured copy of it beside. */
  callText(name: string, args: Json): Promise<string>;
  /** A tool call that must be a tool error (`isError: true`, no structured result); returns its text. */
  toolError(name: string, args: Json): Promise<string>;
  /** The names `tools/list` offers this key. */
  toolNames(): Promise<string[]>;
  /** A fresh JSON-RPC id, for a raw `post`. */
  nextId(): number;
  /**
   * The `Mcp-Session-Id` the server handed this client, which its later calls echo; undefined before
   * the first answer that carries one. Never print it: compare with `===` and assert the boolean.
   */
  sessionId(): string | undefined;
}

/** `siteUrl` is `mcpSiteUrl(page)`. */
export function mcpClient(siteUrl: string, key: string): McpClient {
  let sessionId: string | undefined;
  let id = 1;
  const nextId = () => id++;
  const post = async (body: Json, opts: { anonymous?: boolean } = {}): Promise<McpResponse> => {
    try {
      const res = await fetch(`${siteUrl}/mcp`, {
        method: "POST",
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(MCP_BUDGET),
        redirect: "error",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...(body.method === "initialize" ? {} : { "mcp-protocol-version": MCP_PROTOCOL }),
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
          ...(opts.anonymous ? {} : { authorization: `Bearer ${key}` }),
        },
      });
      const text = await res.text();
      return {
        status: () => res.status,
        headers: () => Object.fromEntries(res.headers),
        json: () => JSON.parse(text) as unknown,
      };
    } catch (error) {
      // Only the error's name: its message or cause may quote what was sent.
      const why = error instanceof Error ? error.name : "unknown error";
      throw new Error(`POST /mcp (${String(body.method)}) got no answer within ${MCP_BUDGET} ms: ${why}`);
    }
  };
  /**
   * `refusable`: a call the server may refuse before it needs the caller's Convex session (an input
   * the tool's schema rejects): the session is opened lazily, so such an answer may carry no
   * `Mcp-Session-Id`; one it does carry is still ours.
   */
  const rpc = async (method: string, params: Json, refusable = false): Promise<Json> => {
    const rid = nextId();
    const res = await post({ jsonrpc: "2.0", id: rid, method, params });
    expect(res.status(), `${method} answers 200`).toBe(200);
    const echoed = res.headers()["mcp-session-id"];
    if (sessionId && !(refusable && echoed === undefined)) {
      expect(echoed === sessionId, `${method} reuses the session`).toBe(true);
    }
    // A client that never initialized sends no session header; it keeps the id its first answer names.
    sessionId ??= echoed;
    const body = res.json() as { id?: number; result?: Json; error?: unknown };
    expect(body.error, `${method} is not an error`).toBeUndefined();
    expect(body.id).toBe(rid);
    return body.result!;
  };
  const callTool = async (name: string, args: Json, refusable = false): Promise<ToolResult> =>
    (await rpc("tools/call", { name, arguments: args }, refusable)) as ToolResult;
  return {
    post,
    rpc,
    nextId,
    sessionId: () => sessionId,
    async initialize() {
      const init = await post({ jsonrpc: "2.0", id: nextId(), method: "initialize", params: MCP_INIT_PARAMS });
      expect(init.status()).toBe(200);
      const body = init.json() as {
        result?: { protocolVersion?: string; serverInfo?: { name?: string }; instructions?: string };
      };
      expect(body.result?.protocolVersion, "the server agrees to the client's revision").toBe(MCP_PROTOCOL);
      expect(body.result?.serverInfo?.name).toBe("neonbinder");
      expect(body.result?.instructions, "the guide rides on initialize").toBeTruthy();
      sessionId = init.headers()["mcp-session-id"];
      expect(sessionId, "initialize opens the caller's session and hands back its id").toBeTruthy();
      const initialized = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
      expect(initialized.status(), "a notification is accepted with no body").toBe(202);
      return body.result!.instructions!;
    },
    async call(name, args) {
      const result = await callTool(name, args);
      expect(result.isError, `${name}: ${result.content?.[0]?.text ?? ""}`).toBeFalsy();
      expect(result.structuredContent, `${name} returns a structured result`).toBeDefined();
      return result.structuredContent!;
    },
    async callText(name, args) {
      const result = await callTool(name, args);
      const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
      expect(result.isError, `${name}: ${text.slice(0, 300)}`).toBeFalsy();
      expect(result.structuredContent, `${name} answers in text only`).toBeUndefined();
      expect(text, `${name} returns its text`).not.toBe("");
      return text;
    },
    async toolError(name, args) {
      const result = await callTool(name, args, true);
      expect(result.isError, `${name} is refused as a tool error`).toBe(true);
      expect(result.structuredContent, `a refused ${name} returns no result`).toBeUndefined();
      const text = result.content?.[0]?.text ?? "";
      expect(text, `a refused ${name} says why`).not.toBe("");
      return text;
    },
    async toolNames() {
      const listed = (await rpc("tools/list", {})) as { tools?: Array<{ name: string }> };
      return (listed.tools ?? []).map((t) => t.name);
    },
  };
}
