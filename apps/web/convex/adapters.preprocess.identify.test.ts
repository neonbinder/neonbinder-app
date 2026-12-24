/**
 * NEO-939 — the three card identification calls of the preprocess adapter, and
 * the recorded answers that stand in for them on a test deployment.
 *
 * The calls run against a stub `ActionCtx` (as in adapters.preprocess.test.ts)
 * with `fetch` stubbed; nothing reaches a service or a model. For the recorded
 * path the stub's query and storage are convex-test's, so the testing functions
 * that store and find a recording are the real ones.
 */

import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import schema from "./schema";
import {
  callBorderValues,
  callCheckVersion,
  callReadCardPair,
  PREPROCESS_IDENTIFY_TIMEOUT_MS,
} from "./adapters/preprocess";
import type { IntakeRecording } from "./lib/intakeModels";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const USER = "user_identify001";
const PAIR = { jobId: "job-1", userId: USER, frontIndex: 0, backIndex: 1 };
const BORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const VERSIONS = [
  { key: "k1", label: "Base" },
  { key: "k2", label: "Gold" },
];
const READ_WIRE = {
  card_number: "T-1",
  names: ["Test Player"],
  copyright_year: "2024",
  set_text: null,
  insert_title: null,
  serial: null,
  border: BORDER,
};
const CHECK_WIRE = { version: "k2", sure: 88, runner_up: "k1", usage: {} };

function stubCtx(overrides: Partial<Record<"runQuery" | "storage", unknown>> = {}): ActionCtx {
  return {
    auth: { getUserIdentity: async () => null },
    scheduler: { runAfter: async () => "scheduled" },
    runQuery: async () => {
      throw new Error("no query is expected");
    },
    ...overrides,
  } as unknown as ActionCtx;
}

let calls: Array<{ url: string; init: RequestInit }>;

function answer(body: unknown, status = 200) {
  vi.stubGlobal("fetch", async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  });
}

beforeEach(() => {
  calls = [];
  process.env.NEONBINDER_PREPROCESS_URL = "http://localhost:9998";
  delete process.env.NEONBINDER_PREPROCESS_FAST_URL;
  delete process.env.TESTING_RESET_SECRET;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.NEONBINDER_PREPROCESS_URL;
  delete process.env.NEONBINDER_PREPROCESS_FAST_URL;
  delete process.env.TESTING_RESET_SECRET;
});

describe("callReadCardPair", () => {
  test("posts the pair to the FAST service and narrows the answer", async () => {
    process.env.NEONBINDER_PREPROCESS_FAST_URL = "http://localhost:7777";
    answer(READ_WIRE);
    const result = await callReadCardPair(stubCtx(), PAIR);
    expect(result).toEqual({
      ok: true,
      value: { read: { cardNumber: "T-1", names: ["Test Player"], copyrightYear: "2024" }, border: BORDER },
    });
    expect(calls[0].url).toBe("http://localhost:7777/read-card-pair");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      user_id: USER,
      job_id: "job-1",
      front_index: 0,
      back_index: 1,
    });
  });

  test("sends each side's edit version, so the edit is what is read", async () => {
    answer(READ_WIRE);
    await callReadCardPair(stubCtx(), { ...PAIR, frontEditVersion: 3, backEditVersion: 1 });
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ front_edit_version: 3, back_edit_version: 1 });
  });

  test("gives a model route its own long budget", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    answer(READ_WIRE);
    await callReadCardPair(stubCtx(), PAIR);
    expect(PREPROCESS_IDENTIFY_TIMEOUT_MS).toBeGreaterThanOrEqual(180_000);
    expect(timeout).toHaveBeenCalledWith(PREPROCESS_IDENTIFY_TIMEOUT_MS);
  });

  test.each([
    [502, "MODEL_UNAVAILABLE", true],
    [503, "MODEL_NOT_CONFIGURED", true],
    [502, "MODEL_UNPARSEABLE", true],
    [400, "INVALID_IDENTIFIER", false],
    [404, "OUTPUT_NOT_FOUND", false],
    [413, "OUTPUT_TOO_MANY_PIXELS", false],
    [422, "MODEL_REJECTED", false],
  ])("HTTP %i %s is retryable: %s, and carries a code only", async (status, code, retryable) => {
    answer({ error_code: code, detail: "words from the service" }, status);
    const result = await callReadCardPair(stubCtx(), PAIR);
    expect(result).toEqual({ ok: false, failure: { code, retryable } });
  });

  test("a body with no code is named by its status", async () => {
    answer("<html>busy</html>", 429);
    expect(await callReadCardPair(stubCtx(), PAIR)).toEqual({
      ok: false,
      failure: { code: "HTTP_429", retryable: true },
    });
    answer({ detail: [] }, 422);
    expect(await callReadCardPair(stubCtx(), PAIR)).toEqual({
      ok: false,
      failure: { code: "HTTP_422", retryable: false },
    });
  });

  test("a timeout and a network failure may pass", async () => {
    vi.stubGlobal("fetch", async () => {
      throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
    });
    expect(await callReadCardPair(stubCtx(), PAIR)).toEqual({
      ok: false,
      failure: { code: "TIMEOUT", retryable: true },
    });
    vi.stubGlobal("fetch", async () => {
      throw new Error("fetch failed");
    });
    expect(await callReadCardPair(stubCtx(), PAIR)).toEqual({
      ok: false,
      failure: { code: "UNREACHABLE", retryable: true },
    });
  });

  test("an answer out of shape is never returned, and the paid call is not made again", async () => {
    answer({ ...READ_WIRE, border: BORDER.slice(1) });
    expect(await callReadCardPair(stubCtx(), PAIR)).toEqual({
      ok: false,
      failure: { code: "BAD_RESPONSE", retryable: false },
    });
  });
});

describe("callCheckVersion", () => {
  const image = new Uint8Array([1, 2, 3]);

  test("sends the request as JSON beside the references, in key order", async () => {
    answer(CHECK_WIRE);
    const result = await callCheckVersion(stubCtx(), {
      ...PAIR,
      frontEditVersion: 2,
      tier: "sonnet",
      versions: VERSIONS,
      references: [{ key: "k2", image, contentType: "image/webp" }],
    });
    expect(result).toEqual({ ok: true, value: { versionKey: "k2", sure: 88, runnerUpKey: "k1" } });
    expect(calls[0].url).toBe("http://localhost:9998/check-version");
    const form = calls[0].init.body as FormData;
    expect(JSON.parse(String(form.get("request")))).toEqual({
      user_id: USER,
      job_id: "job-1",
      front_index: 0,
      back_index: 1,
      front_edit_version: 2,
      tier: "sonnet",
      versions: VERSIONS,
      reference_keys: ["k2"],
    });
    const files = form.getAll("references") as Blob[];
    expect(files).toHaveLength(1);
    expect(files[0].type).toBe("image/webp");
    expect(new Uint8Array(await files[0].arrayBuffer())).toEqual(image);
    // fetch writes a multipart body's own Content-Type.
    expect(calls[0].init.headers).not.toHaveProperty("Content-Type");
  });

  test.each([
    ["one version", { versions: VERSIONS.slice(0, 1) }, "VERSION_COUNT"],
    [
      "151 versions",
      { versions: Array.from({ length: 151 }, (_, i) => ({ key: `k${i}`, label: "v" })) },
      "VERSION_COUNT",
    ],
    ["an over-long label", { versions: [VERSIONS[0], { key: "k2", label: "a".repeat(301) }] }, "VERSION_LABEL"],
    [
      "nine references",
      { references: Array.from({ length: 9 }, () => ({ key: "k1", image, contentType: "image/jpeg" as const })) },
      "REFERENCE_COUNT",
    ],
  ])("refuses %s without calling", async (_label, change, code) => {
    answer(CHECK_WIRE);
    const result = await callCheckVersion(stubCtx(), { ...PAIR, tier: "haiku", versions: VERSIONS, ...change });
    expect(result).toEqual({ ok: false, failure: { code, retryable: false } });
    expect(calls).toHaveLength(0);
  });

  test("a key nobody sent is not an answer, and the paid call is not made again", async () => {
    answer({ ...CHECK_WIRE, version: "k9" });
    expect(await callCheckVersion(stubCtx(), { ...PAIR, tier: "haiku", versions: VERSIONS })).toEqual({
      ok: false,
      failure: { code: "BAD_RESPONSE", retryable: false },
    });
  });
});

describe("callBorderValues", () => {
  test("sends the front as bytes and returns the 12 numbers", async () => {
    answer({ border: BORDER });
    const result = await callBorderValues(stubCtx(), { image: new Uint8Array([9]), contentType: "image/jpeg" });
    expect(result).toEqual({ ok: true, value: BORDER });
    expect(calls[0].url).toBe("http://localhost:9998/border-values");
    expect(((calls[0].init.body as FormData).get("image") as Blob).type).toBe("image/jpeg");
  });

  test("refuses anything but 12 finite numbers", async () => {
    answer({ border: [...BORDER.slice(1), null] });
    expect(await callBorderValues(stubCtx(), { image: new Uint8Array([9]), contentType: "image/jpeg" })).toEqual({
      ok: false,
      failure: { code: "BAD_RESPONSE", retryable: true },
    });
  });
});

describe("recorded answers", () => {
  const RECORDING: IntakeRecording = {
    read: { card_number: "T-1", names: ["Test Player"], border: BORDER },
    haiku: { version: "Gold", sure: 92 },
  };

  /** A front photo named with `prefix`, and a ctx that reads this backend. */
  async function setUp(prefix: (t: ReturnType<typeof convexTest>) => Promise<string>) {
    process.env.TESTING_RESET_SECRET = "test-secret";
    const t = convexTest(schema, modules);
    const filePrefix = await prefix(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("placeholderImages", {
        jobId: "job-1",
        userId: USER,
        entryIndex: 0,
        originalName: `${filePrefix}front.jpg`,
        status: "done",
      });
    });
    const ctx = stubCtx({
      runQuery: (ref: typeof internal.testing.intakeRecordingIdFor, args: never) => {
        expect(getFunctionName(ref)).toBe("testing:intakeRecordingIdFor");
        return t.query(ref, args);
      },
      storage: {
        get: async (id: never) => {
          const text = await t.run(async (c) => (await c.storage.get(id))?.text() ?? null);
          return text === null ? null : new Blob([text]);
        },
      },
    });
    return { t, ctx };
  }

  const stored = async (t: ReturnType<typeof convexTest>) =>
    (await t.withIdentity({ subject: USER }).action(api.testing.storeMyTestIntakeRecording, { recording: RECORDING }))
      .filePrefix;

  test("the pair that asks for one is answered from it, with no call", async () => {
    const { ctx } = await setUp(stored);
    answer(READ_WIRE);
    expect(await callReadCardPair(ctx, PAIR)).toEqual({
      ok: true,
      value: { read: { cardNumber: "T-1", names: ["Test Player"] }, border: BORDER },
    });
    expect(await callCheckVersion(ctx, { ...PAIR, tier: "haiku", versions: VERSIONS })).toEqual({
      ok: true,
      value: { versionKey: "k2", sure: 92, runnerUpKey: null },
    });
    expect(await callCheckVersion(ctx, { ...PAIR, tier: "sonnet", versions: VERSIONS })).toEqual({
      ok: false,
      failure: { code: "RECORDING_MISSING", retryable: false },
    });
    expect(
      await callCheckVersion(ctx, {
        ...PAIR,
        tier: "haiku",
        versions: [VERSIONS[0], { key: "k2", label: "Red" }],
      }),
    ).toEqual({ ok: false, failure: { code: "RECORDING_MISMATCH", retryable: false } });
    expect(calls).toHaveLength(0);
  });

  test("another pair of the same run is asked of the service", async () => {
    const { ctx } = await setUp(stored);
    answer(READ_WIRE);
    await callReadCardPair(ctx, { ...PAIR, frontIndex: 2, backIndex: 3 });
    expect(calls).toHaveLength(1);
  });

  test("a recording that cannot be read fails, and is never paid for instead", async () => {
    const { ctx } = await setUp(async (t) => {
      const id = await t.run((c) => c.storage.store(new Blob(["not a recording"])));
      return `nb-recording~${id}~`;
    });
    answer(READ_WIRE);
    expect(await callReadCardPair(ctx, PAIR)).toEqual({
      ok: false,
      failure: { code: "RECORDING_UNREADABLE", retryable: false },
    });
    expect(calls).toHaveLength(0);
  });

  test("without the testing secret the file name means nothing", async () => {
    await setUp(stored);
    delete process.env.TESTING_RESET_SECRET;
    answer(READ_WIRE);
    // The stub would throw on any query.
    expect((await callReadCardPair(stubCtx(), PAIR)).ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("neither testing function works without the secret", async () => {
    const { t } = await setUp(stored);
    delete process.env.TESTING_RESET_SECRET;
    await expect(
      t.withIdentity({ subject: USER }).action(api.testing.storeMyTestIntakeRecording, { recording: RECORDING }),
    ).rejects.toThrow("not enabled");
    expect(await t.query(internal.testing.intakeRecordingIdFor, { userId: USER, jobId: "job-1", entryIndex: 0 })).toBe(
      null,
    );
  });

  test("storing needs a signed-in caller and a read the service could give", async () => {
    const { t } = await setUp(stored);
    await expect(t.action(api.testing.storeMyTestIntakeRecording, { recording: RECORDING })).rejects.toThrow(
      "Not authenticated",
    );
    await expect(
      t
        .withIdentity({ subject: USER })
        .action(api.testing.storeMyTestIntakeRecording, { recording: { read: { names: [], border: [1] } } }),
    ).rejects.toThrow("recorded read");
  });

  test("another user's photo asks for nothing", async () => {
    const { t } = await setUp(stored);
    expect(
      await t.query(internal.testing.intakeRecordingIdFor, { userId: "user_other", jobId: "job-1", entryIndex: 0 }),
    ).toBe(null);
  });
});
