/**
 * NEO-976 — the testing helpers for shared photos: the per-account reset
 * answers "no" and removes the account's shared stock photos with their
 * references, and `clearMyTestStockPhotoConsent` puts "never asked" back.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import {
  THEM,
  copyOf,
  run,
  sharingWorld,
  stockRow,
  stockRows,
} from "./stockPhotoSharing.test-helpers";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubEnv("TESTING_RESET_SECRET", "test-secret");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("resetMyTestState and shared photos", () => {
  test("answers no, and removes the account's shared stock photos and their references", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const live = await stockRow(w, { status: "live", copyId });
    await stockRow(w, { status: "live", side: "back", source: "handPhoto", needsReview: undefined });
    // An admin's edit of one is the admin's row, found by the copy.
    await stockRow(w, { status: "replaced", source: "edit", addedBy: "admin", copyId, needsReview: undefined });
    const upload = await stockRow(w, { cardId: w.fx.gold1, status: "live", source: "upload", addedBy: "admin" });
    const theirs = await stockRow(w, { cardId: w.fx.strawberry2, status: "live", addedBy: THEM.subject });
    await w.t.run((ctx) =>
      ctx.db.insert("stockReferences", { checklistId: w.fx.baseId, cardId: w.fx.gooden1, photoId: live, rank: 1 }),
    );

    await w.me.action(api.testing.resetMyTestState, {});
    await run(w);

    expect((await stockRows(w)).map((r) => r._id).sort()).toEqual([upload, theirs].sort());
    expect(await w.t.run((ctx) => ctx.db.query("stockReferences").collect())).toEqual([]);
    expect(await w.me.query(api.stockPhotoConsent.get, {})).toBe("no");
  });

  test("clearMyTestStockPhotoConsent puts the caller, and only them, back to never asked", async () => {
    const w = await sharingWorld();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true });
    await w.them.mutation(api.stockPhotoConsent.set, { allowed: true });
    await w.me.mutation(api.testing.clearMyTestStockPhotoConsent, {});
    expect(await w.me.query(api.stockPhotoConsent.get, {})).toBe("unasked");
    expect(await w.them.query(api.stockPhotoConsent.get, {})).toBe("yes");
    expect(await w.t.run((ctx) => ctx.db.query("userProfiles").collect())).toHaveLength(2);
  });

  test("is refused in production and to a signed-out caller", async () => {
    const w = await sharingWorld();
    await expect(w.t.mutation(api.testing.clearMyTestStockPhotoConsent, {})).rejects.toThrow(/Not authenticated/);
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(w.me.mutation(api.testing.clearMyTestStockPhotoConsent, {})).rejects.toThrow(/not enabled/);
    expect(await w.me.query(api.stockPhotoConsent.get, {})).toBe("unasked");
  });
});
