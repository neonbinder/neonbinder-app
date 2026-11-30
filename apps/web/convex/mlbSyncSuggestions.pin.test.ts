/**
 * NEO-677 — who may touch `mlbSyncSuggestions`.
 *
 * A suggestion is a question for an operator, and every one has a lifecycle:
 * raised by the nightly sync, cleared when it stops holding, deleted on
 * approve or dismiss. One owner module keeps that lifecycle in one place, so
 * nothing else can write a row that skips the upsert key (one row per target
 * and kind) or leaves one pointing at a deleted player. Two modules may touch
 * the table: the owner, `convex/mlbSyncSuggestions.ts` (created by the sync's
 * writer unit), and `convex/selectorOptions.ts`, whose set-builder reset
 * drains it wholesale and has no target. Same shape as
 * `players.aliasIndexPin.test.ts`.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const CONVEX_DIR = __dirname;

/** Every non-test `.ts` under convex/, recursively. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "_generated" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!entry.name.endsWith(".ts")) continue;
    if (entry.name.endsWith(".test.ts")) continue;
    out.push(full);
  }
  return out;
}

const TOUCH =
  /\.(insert|patch|replace)\(\s*["']mlbSyncSuggestions["']|query\(\s*["']mlbSyncSuggestions["']/;

describe("NEO-677: only the owner and the reset touch mlbSyncSuggestions", () => {
  test("no other module reads or writes the table", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(CONVEX_DIR)) {
      if (file.endsWith(join("convex", "mlbSyncSuggestions.ts"))) continue;
      const src = readFileSync(file, "utf8");
      if (!TOUCH.test(src)) continue;
      // The one sanctioned exception, checked by NAME and POSITION rather
      // than by file alone: one `query` inside the reset drain, no writes.
      const drain = src.indexOf("export const resetMlbSyncSuggestionsBatch");
      const onlyUse =
        file.endsWith(join("convex", "selectorOptions.ts")) &&
        drain !== -1 &&
        src.indexOf('query("mlbSyncSuggestions"') > drain &&
        (src.match(/query\(\s*["']mlbSyncSuggestions["']/g) ?? []).length === 1 &&
        !/\.(insert|patch|replace)\(\s*["']mlbSyncSuggestions["']/.test(src);
      if (!onlyUse) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  test("the reset drain exists, is internal and is wired into the reset loop", () => {
    const src = readFileSync(join(CONVEX_DIR, "selectorOptions.ts"), "utf8");
    expect(src).toContain("export const resetMlbSyncSuggestionsBatch = internalMutation(");
    expect(src).toMatch(
      /"mlbSyncSuggestionsDeleted",\s*internal\.selectorOptions\.resetMlbSyncSuggestionsBatch/,
    );
  });
});
