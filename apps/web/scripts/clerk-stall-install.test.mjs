// NEO-584: the Clerk stall wait is only worth anything where it is installed. These
// run fixtures.ts's own two installers (the test's context, the failure reset's own
// context) on fakes, so dropping either call goes red. A file of its own: it replaces
// @playwright/test, so `test.extend` hands back the fixtures it was given.
// The test sits here, where vitest collects .mjs (vitest.include.mjs).
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PW_FAILURE_RESET = "1"; // read when fixtures.ts loads
});
vi.mock("@playwright/test", () => ({
  test: { extend: (fixtures) => ({ fixtures }), info: () => null },
  expect: () => {
    throw new Error("the reset's chain stops here");
  },
}));
vi.mock("../playwright/support/clerk-stall.ts", async (original) => ({
  ...(await original()),
  recoverFromClerkStalls: vi.fn(),
}));

const { test: suite } = await import("../playwright/support/fixtures.ts");
const { CLERK_CAP_MS, recoverFromClerkStalls } = await import("../playwright/support/clerk-stall.ts");
const { WORKER_RESET_CAP_MS, WORKER_RESET_LAUNCH_MS } = await import("../playwright/support/worker-reset.ts");

const testInfo = () => ({
  annotations: [],
  attach: async () => {},
  project: { name: "e2e" },
  titlePath: ["f", "t"],
  file: "/r/playwright/tests/a.spec.ts",
  retry: 0,
  status: "failed",
  expectedStatus: "passed",
});

describe("fixtures.ts installs the Clerk stall wait", () => {
  it("on the test's own context, before the test gets it", async () => {
    vi.mocked(recoverFromClerkStalls).mockClear();
    const context = { addInitScript: async () => {} };
    const info = testInfo();
    const use = vi.fn(async () => expect(recoverFromClerkStalls).toHaveBeenCalledWith(context, info));
    await suite.fixtures.context({ context, env: { WORKER_INDEX: "8" } }, use, info);
    expect(use).toHaveBeenCalledWith(context);
  });

  it("on the failure reset's own context, before its page opens", async () => {
    vi.mocked(recoverFromClerkStalls).mockClear();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const goto = vi.fn(async () => {});
    const context = {
      pages: () => [],
      close: async () => {},
      newPage: vi.fn(async () => {
        expect(recoverFromClerkStalls).toHaveBeenCalledTimes(1);
        return { goto, getByRole: () => ({ or: () => ({}) }), getByText: () => ({}) };
      }),
    };
    const info = testInfo();
    const [reset] = suite.fixtures.resetAfterFailure;
    await reset({ browser: { newContext: async () => context }, baseURL: "http://x", env: { WORKER_INDEX: "8" } }, async () => {}, info);
    expect(goto).toHaveBeenCalledTimes(1);
    expect(recoverFromClerkStalls).toHaveBeenCalledWith(context, info);
    warn.mockRestore();
  });

  it("and the reset's cap, and the fixture's timeout over it, count that wait in", () => {
    const [, { timeout }] = suite.fixtures.resetAfterFailure;
    // The launch, the longest stall, 90 s for the chain with SportLots live, three 7 s checks.
    expect(WORKER_RESET_CAP_MS).toBe(WORKER_RESET_LAUNCH_MS + CLERK_CAP_MS + 90_000 + 21_000);
    expect(timeout).toBeGreaterThanOrEqual(WORKER_RESET_CAP_MS + 14_000);
  });
});
