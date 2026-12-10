/**
 * NEO-771 — who may touch `playerSourceIds`.
 *
 * A player's outside-source ids are links (invariant 5): an attached one is
 * never overwritten, never stolen by a second player, and moves only with a
 * merge. One owner module keeps those rules in one place, so nothing else can
 * insert a row that skips the holder check or read a value into a public
 * return. Two modules may touch the table: the owner,
 * `convex/lib/playerSourceIds.ts`, and `convex/selectorOptions.ts`, whose
 * set-builder reset drains it wholesale. Same shape as
 * `mlbSyncSuggestions.pin.test.ts`.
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

const WRITE = /\.(insert|patch|replace|delete)\(\s*["']playerSourceIds["']/;
const READ = /query\(\s*["']playerSourceIds["']/g;

describe("NEO-771: only the owner and the reset touch playerSourceIds", () => {
  test("no other module reads or writes the table", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(CONVEX_DIR)) {
      if (file.endsWith(join("convex", "lib", "playerSourceIds.ts"))) continue;
      const src = readFileSync(file, "utf8");
      const reads = src.match(READ) ?? [];
      if (!WRITE.test(src) && reads.length === 0) continue;
      // The one sanctioned exception, checked by NAME and POSITION rather
      // than by file alone: one `query` inside the reset drain, no writes.
      const drain = src.indexOf("export const resetPlayerSourceIdsBatch");
      const onlyUse =
        file.endsWith(join("convex", "selectorOptions.ts")) &&
        drain !== -1 &&
        src.indexOf('query("playerSourceIds"') > drain &&
        reads.length === 1 &&
        !WRITE.test(src);
      if (!onlyUse) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  test("the reset drain exists, is internal and runs before the players", () => {
    const src = readFileSync(join(CONVEX_DIR, "selectorOptions.ts"), "utf8");
    expect(src).toContain("export const resetPlayerSourceIdsBatch = internalMutation(");
    expect(src).toMatch(
      /"playerSourceIdsDeleted",\s*internal\.selectorOptions\.resetPlayerSourceIdsBatch/,
    );
    const step = src.indexOf('["playerSourceIdsDeleted"');
    const players = src.indexOf('["playersDeleted"');
    expect(step).toBeGreaterThan(-1);
    expect(players).toBeGreaterThan(step);
  });

  test("the reference-seed list does not carry it, so the scoped reset drains it", () => {
    const src = readFileSync(join(CONVEX_DIR, "selectorOptions.ts"), "utf8");
    const start = src.indexOf("export const REFERENCE_SEED_TABLES");
    const end = src.indexOf("]);", start);
    expect(src.slice(start, end)).not.toContain("playerSourceIdsDeleted");
  });
});
