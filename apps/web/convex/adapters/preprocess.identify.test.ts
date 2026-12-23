/**
 * NEO-939 — how the card-identification routes read a 200 whose body isn't
 * JSON. The adapter is called with a stub ctx and a stubbed `fetch`
 * (`ingestCleanse.preprocess.test.ts`: a loopback URL short-circuits OIDC).
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ActionCtx } from "../_generated/server";
import { callBorderValues, callCheckVersion, callReadCardPair } from "./preprocess";

const ctx = {
  auth: { getUserIdentity: async () => null },
  runAction: async () => null,
  runQuery: async () => null,
  scheduler: { runAfter: async () => "scheduled-id" },
} as unknown as ActionCtx;

const PAIR = { jobId: "j", userId: "u", frontIndex: 0, backIndex: 1 };
const notJson = () =>
  vi.stubGlobal("fetch", (async () => new Response("<html>oops</html>", { status: 200 })) as unknown as typeof fetch);
const unreadable = (retryable: boolean, code = "BAD_RESPONSE") => ({ ok: false, failure: { code, retryable } });

beforeEach(() => {
  process.env.NEONBINDER_PREPROCESS_URL = "http://localhost:9998";
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.NEONBINDER_PREPROCESS_URL;
});

describe("a 200 that isn't JSON", () => {
  test("on a model route is BAD_RESPONSE and is not asked again", async () => {
    notJson();
    expect(await callReadCardPair(ctx, PAIR)).toEqual(unreadable(false));
    const check = await callCheckVersion(ctx, {
      ...PAIR,
      tier: "haiku",
      versions: [
        { key: "a", label: "Base" },
        { key: "b", label: "Gold" },
      ],
    });
    expect(check).toEqual(unreadable(false));
  });

  test("on the border route, which calls no model, may still be tried again", async () => {
    notJson();
    const out = await callBorderValues(ctx, { image: new Uint8Array(3), contentType: "image/jpeg" });
    expect(out).toEqual(unreadable(true, "UNREACHABLE"));
  });
});
