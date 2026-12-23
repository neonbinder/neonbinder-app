/**
 * The hand-off that carries MCP activity reports to Clerk (NEO-928): the key
 * comes from the environment, a refusal or an outage is a log line, never an
 * error, and a bad batch is dropped before it reaches the network.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const SECRET_KEY = "sk_test_deployment_secret_do_not_log";
const BATCH = JSON.stringify({ sdk: { name: "@clerk/mcp-tools" }, events: [{ type: "tool_call" }] });

type Seen = { url: string; init: RequestInit };

function stubFetch(answer: () => Response | Promise<Response>) {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init: init ?? {} });
    return answer();
  });
  return seen;
}

beforeEach(() => {
  process.env.CLERK_SECRET_KEY = SECRET_KEY;
});

afterEach(() => {
  delete process.env.CLERK_SECRET_KEY;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mcpReport.send", () => {
  test("posts the batch to Clerk's MCP events endpoint with the deployment's key", async () => {
    const seen = stubFetch(() => new Response(JSON.stringify({ accepted: 1 }), { status: 200 }));
    const t = convexTest(schema, modules);
    await t.action(internal.mcpReport.send, { batch: BATCH });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("https://api.clerk.com/v1/mcp_events");
    expect(seen[0].init.method).toBe("POST");
    expect((seen[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(JSON.parse(String(seen[0].init.body))).toEqual(JSON.parse(BATCH));
  });

  test("Clerk refusing the batch is one log line with the status, not an error", async () => {
    stubFetch(() => new Response("{}", { status: 403 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = convexTest(schema, modules);
    await expect(t.action(internal.mcpReport.send, { batch: BATCH })).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(JSON.stringify({ msg: "mcp_report_refused", status: 403 }));
  });

  test("Clerk not answering is a log line without the key", async () => {
    stubFetch(() => {
      throw new TypeError("network down");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = convexTest(schema, modules);
    await expect(t.action(internal.mcpReport.send, { batch: BATCH })).resolves.toBeNull();
    const logged = warn.mock.calls.flat().join("\n");
    expect(logged).toContain("mcp_report_failed");
    expect(logged).not.toContain(SECRET_KEY);
  });

  test("no key, an oversize batch or a batch that is not JSON never reaches the network", async () => {
    const seen = stubFetch(() => new Response("{}", { status: 200 }));
    const t = convexTest(schema, modules);
    await t.action(internal.mcpReport.send, { batch: "not json" });
    await t.action(internal.mcpReport.send, { batch: "x".repeat(131 * 1024) });
    delete process.env.CLERK_SECRET_KEY;
    await t.action(internal.mcpReport.send, { batch: BATCH });
    expect(seen).toEqual([]);
  });
});
