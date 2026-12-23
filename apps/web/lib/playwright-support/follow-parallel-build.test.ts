/**
 * NEO-933 — `playwright/support/set-builder.ts` `cardsSoFarAbove` and
 * `followParallelBuild`: only a RISE in "60 cards so far" buys a parallel build
 * another 7 s. The specs that follow a real build never see a stuck one, so if the
 * helper began to accept no progress they would all stay green; these go red.
 *
 * Driven on a fake clock against a stand-in panel (a heading, a region named by it and
 * the count inside, each a function of time), so minutes of building cost milliseconds.
 * No browser: `expect` is the one Playwright call the helper makes that needs a real
 * page, and it is replaced by the same 7 s wait on the stand-in. Lives under lib/
 * (collected as a node test): playwright/ is excluded from the unit run.
 */
import { errors } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type StandIn = { waitFor(o: { state: string; timeout: number }): Promise<void> };

vi.mock("@playwright/test", async (original) => ({
  ...(await original<typeof import("@playwright/test")>()),
  expect: (target: StandIn) => ({ toBeVisible: () => target.waitFor({ state: "visible", timeout: 7_000 }) }),
}));
vi.mock("../../playwright/support/fixtures", () => ({
  test: { info: () => ({ annotations: [] }) },
  expectAccessible: async () => undefined,
}));

import { cardsSoFarAbove, followParallelBuild } from "../../playwright/support/set-builder";

const START = 1_800_000_000_000;
/** One read of the page. It moves the clock, so a helper that never stops reading meets GIVE_UP. */
const READ_MS = 10;
const GIVE_UP_MS = 120_000;

const elapsed = () => Date.now() - START;
function pass(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
  if (elapsed() > GIVE_UP_MS) throw new Error("stand-in: the build was still being followed after 120 s");
}

interface Shown {
  heading: string;
  count: string | null;
}

/** The panel as `followParallelBuild` reads it, showing whatever `at` says for the time. */
function panelPage(at: (ms: number) => Shown) {
  const named = (name: string | RegExp, text: string) => (typeof name === "string" ? name === text : name.test(text));
  const locator = (texts: () => string[]) => ({
    texts,
    or: (other: { texts: () => string[] }) => locator(() => [...texts(), ...other.texts()]),
    textContent: async () => {
      pass(READ_MS);
      return texts()[0] ?? null;
    },
    allTextContents: async () => {
      pass(READ_MS);
      return texts();
    },
    waitFor: async ({ timeout }: { timeout: number }) => {
      const until = Date.now() + timeout;
      for (;;) {
        pass(READ_MS);
        const found = texts();
        if (found.length > 1) throw new Error(`strict mode violation: ${JSON.stringify(found)}`);
        if (found.length === 1) return;
        if (Date.now() >= until) throw new errors.TimeoutError("waiting");
      }
    },
  });
  const heading = () => at(elapsed()).heading;
  return {
    getByRole: (role: string, { name }: { name?: string | RegExp } = {}) => {
      // "Waiting on BuySportsCards" never shows: every second here is our own.
      if (role === "status") return { filter: () => ({ first: () => ({ isVisible: async () => false }) }) };
      if (role === "heading") return locator(() => [heading()].filter((text) => named(name!, text)));
      if (role !== "region") throw new Error(`stand-in: no ${role}`);
      return {
        getByText: (text: RegExp) =>
          locator(() => {
            const { heading: region, count } = at(elapsed());
            return count !== null && named(name!, region) && text.test(count) ? [count] : [];
          }),
      };
    },
  };
}

const building = (k: number) => `Building parallels of Base — ${k} of 2`;
const END = "Base parallels — 2 built";
const soFar = (n: number) => `${n} card${n === 1 ? "" : "s"} so far`;

/** What the panel shows from each second on: its heading, and its count (null: none). */
type Script = Array<[second: number, heading: string, count: number | null]>;
const play = (script: Script) => (ms: number): Shown => {
  const [, heading, count] = script.filter(([second]) => second * 1000 <= ms).at(-1)!;
  return { heading, count: count === null ? null : soFar(count) };
};

/** Follow the build to its end or its failure, and say when that was. */
async function follow(at: (ms: number) => Shown) {
  const rises: Array<[parallel: number, count: number]> = [];
  const outcome = await followParallelBuild(panelPage(at) as never, "Base", {
    what: "the build",
    onCount: (parallel, count) => rises.push([parallel, count]),
  }).catch((e: Error) => `FAILED ${e.message}`);
  return { outcome, rises, seconds: elapsed() / 1000 };
}

describe("cardsSoFarAbove", () => {
  test.each([0, 1, 8, 9, 10, 11, 19, 60, 89, 90, 98, 99, 100, 101, 109, 185, 199, 989, 998, 999, 1000, 1001, 9999, 10_000])(
    "above %i: every larger count matches, and that one and every smaller one do not",
    (floor) => {
      const above = cardsSoFarAbove(floor);
      const wrong = Array.from({ length: 11_000 }, (_, n) => n).filter((n) => above.test(soFar(n)) !== n > floor);
      expect(wrong).toEqual([]);
    },
  );

  test("only the panel's own words match", () => {
    for (const text of ["10 cards", "10 cards so far today", "about 10 cards so far", "010 cards so far", "10.5 cards so far"]) {
      expect(cardsSoFarAbove(9).test(text), text).toBe(false);
    }
  });
});

describe("followParallelBuild", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
  });
  afterEach(() => vi.useRealTimers());

  test("a count that keeps rising passes, however long the parallel takes", async () => {
    // 42 s on one parallel, never more than 6 s without a change, over every digit-length boundary.
    const counts = [9, 10, 99, 100, 999, 1000];
    const { outcome, rises, seconds } = await follow(
      play([
        [0, building(1), null],
        ...counts.map((count, i): Script[number] => [6 * (i + 1), building(1), count]),
        [42, building(2), null],
        [48, END, null],
      ]),
    );
    expect(outcome).toBe(END);
    expect(rises).toEqual(counts.map((count) => [1, count]));
    expect(seconds).toBeGreaterThan(48);
  });

  test("the next parallel's count starts again from nothing", async () => {
    const { outcome, rises } = await follow(
      play([
        [0, building(1), null],
        [1, building(1), 185],
        [2, building(2), null],
        [3, building(2), 1],
        [4, building(2), 4],
        [5, END, null],
      ]),
    );
    expect(outcome).toBe(END);
    expect(rises).toEqual([[1, 185], [2, 1], [2, 4]]);
  });

  // Each reaches 60 at 1 s and never passes it, so each fails when 7 s have gone by since then.
  const first: Script = [[0, building(1), null], [1, building(1), 60]];
  const noProgress: Array<[string, Script]> = [
    ["stands still", first],
    ["falls", [...first, ...[50, 40, 30, 20, 10].map((n, i): Script[number] => [2 * i + 3, building(1), n])]],
    [
      "bounces back up to where it was",
      [...first, ...Array.from({ length: 40 }, (_, i): Script[number] => [1.5 + i / 2, building(1), [50, null, 59, 60][i % 4]])],
    ],
  ];
  test.each(noProgress)("a count that %s fails 7 s after its last rise", async (_, script) => {
    const { outcome, rises, seconds } = await follow(play(script));
    expect(outcome).toMatch(
      /^FAILED the build: parallel 1 of 2 was not on screen: 7\.\d s passed, .* our own time is 7\.\d s against 7\.0 s; last count "60 cards so far"$/,
    );
    expect(rises).toEqual([[1, 60]]);
    expect(seconds).toBeGreaterThan(8);
    expect(seconds).toBeLessThan(9);
  });
});
