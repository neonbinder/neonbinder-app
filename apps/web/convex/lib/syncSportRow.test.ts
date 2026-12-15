/**
 * NEO-834 (A2) - the one sport-row lookup behind every nightly sync's wrapper.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { findBaseballSportId } from "./mlbSync/sportRow";
import { findFootballSportId } from "./footballSync/sportRow";
import { findSportRowByValue } from "./syncSportRow";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

describe("findSportRowByValue", () => {
  test("matches the sport value trimmed and case-insensitively, and only at the sport level", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const row = (level: "sport" | "year", value: string) =>
        ctx.db.insert("selectorOptions", { level, value, platformData: {}, children: [], lastUpdated: 1 });
      const football = await row("sport", " Football ");
      const baseball = await row("sport", "BASEBALL");
      await row("year", "basketball");

      expect(await findSportRowByValue(ctx, "football")).toBe(football);
      expect(await findSportRowByValue(ctx, "baseball")).toBe(baseball);
      // A value that only exists below the sport level is not a sport row.
      expect(await findSportRowByValue(ctx, "basketball")).toBeNull();
      // The two wrappers read through it.
      expect(await findFootballSportId(ctx)).toBe(football);
      expect(await findBaseballSportId(ctx)).toBe(baseball);
    });
  });
});
