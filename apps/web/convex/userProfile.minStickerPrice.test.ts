// NEO-831 — the minimum price to print a QR sticker: userProfile.getMinStickerPrice
// answers the caller's own (90 cents until they set one) and setMinStickerPrice
// refuses a negative or fractional amount whatever the client checked.

import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

const USER = "user_min_sticker_price";

describe("userProfile minimum sticker price", () => {
  it("answers null signed out and 90 cents until one is set", async () => {
    const t = convexTest(schema, modules);
    expect(await t.query(api.userProfile.getMinStickerPrice, {})).toBeNull();
    expect(await t.withIdentity({ subject: USER }).query(api.userProfile.getMinStickerPrice, {})).toBe(90);
  });

  it("saves the caller's own, creating the profile row, and carries the other preferences across", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity({ subject: USER });
    await me.mutation(api.userProfile.setThemePreference, { theme: "light" });
    await me.mutation(api.userProfile.setMinStickerPrice, { cents: 150 });
    expect(await me.query(api.userProfile.getMinStickerPrice, {})).toBe(150);
    const rows = await t.run((ctx) => ctx.db.query("userProfiles").collect());
    expect(rows.map((r) => [r.userId, r.minStickerPriceCents, r.preferences])).toEqual([[USER, 150, { theme: "light" }]]);
    // Another dealer still reads the default.
    expect(await t.withIdentity({ subject: "someone-else" }).query(api.userProfile.getMinStickerPrice, {})).toBe(90);
  });

  it("refuses a negative, fractional or non-finite amount and a signed-out caller, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity({ subject: USER });
    for (const cents of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(me.mutation(api.userProfile.setMinStickerPrice, { cents }), String(cents)).rejects.toThrow();
    }
    await expect(t.mutation(api.userProfile.setMinStickerPrice, { cents: 100 })).rejects.toThrow(/Not authenticated/);
    expect(await t.run((ctx) => ctx.db.query("userProfiles").collect())).toEqual([]);
    await me.mutation(api.userProfile.setMinStickerPrice, { cents: 0 });
    expect(await me.query(api.userProfile.getMinStickerPrice, {})).toBe(0);
  });
});
