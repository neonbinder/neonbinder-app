/**
 * NEO-907 (H2): the hockey sport row, read through the shared lookup.
 */
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import schema from "../../schema";
import { findHockeySportId, hockeySportId } from "./sportRow";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../../**/*.*s");

describe("hockey sport row", () => {
  test("found by value, trimmed and case-insensitively, at the sport level only", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const row = (level: "sport" | "year", value: string) =>
        ctx.db.insert("selectorOptions", { level, value, platformData: {}, children: [], lastUpdated: 1 });
      await row("year", "hockey");
      expect(await findHockeySportId(ctx)).toBeNull();
      const hockey = await row("sport", " Hockey ");
      expect(await findHockeySportId(ctx)).toBe(hockey);
      expect(await hockeySportId(ctx)).toBe(hockey);
    });
  });

  test("no sport row: the read is null and the throwing form says the sync never creates one", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      expect(await findHockeySportId(ctx)).toBeNull();
      await expect(hockeySportId(ctx)).rejects.toBeInstanceOf(ConvexError);
    });
  });
});
