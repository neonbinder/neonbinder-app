/**
 * NEO-715 — a checklist's rookie and manager claims survive the candidate
 * table: the batch the fetch streams, and the modal's read of it, carry
 * `isRookie` (the flag a marketplace's RC also sets, so one RC chip) and
 * `isManager` exactly as written, and a paired row keeps its `rookie` /
 * `manager` so an Unlink or a relink puts back the same row.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_cand_rookie", role: "admin" };

async function seedRow(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      lastUpdated: Date.now(),
    }),
  );
}

const cand = (cardNumber: string, extra: Record<string, unknown> = {}) => ({
  cardNumber,
  cardName: `Card ${cardNumber}`,
  platformData: { bsc: { ref: `b${cardNumber}` } },
  bucket: "matched" as const,
  ...extra,
});

async function startAndRead(candidates: ReturnType<typeof cand>[]) {
  const t = convexTest(schema, modules);
  const id = await seedRow(t);
  await t.mutation(internal.checklistCandidates.startCandidateBatch, {
    selectorOptionId: id,
    batchId: "batch-715",
    userId: ADMIN.subject,
    candidates,
    readyImmediately: true,
  });
  return t.withIdentity(ADMIN).query(api.checklistCandidates.getReadyCandidates, { selectorOptionId: id });
}

describe("checklistCandidates: rookie and manager claims", () => {
  test("isRookie and isManager come back as written, and stay absent where there is no claim", async () => {
    const res = await startAndRead([
      cand("1", { isRookie: true, isManager: true }),
      cand("2", { isManager: true }),
      cand("3"),
    ]);
    const by = (n: string) => res.cards.find((c) => c.cardNumber === n)!;
    expect(by("1").isRookie).toBe(true);
    expect(by("1").isManager).toBe(true);
    expect(by("2").isManager).toBe(true);
    expect(by("2").isRookie).toBeUndefined();
    expect(by("3").isRookie).toBeUndefined();
    expect(by("3").isManager).toBeUndefined();
  });

  test("a paired row carries its rookie and manager claims through checklistLink.row", async () => {
    const res = await startAndRead([
      cand("1", {
        isRookie: true,
        isManager: true,
        checklistLink: {
          via: "player" as const,
          row: {
            number: "1",
            players: ["Ryuta Inagawa"],
            teams: ["Tigers"],
            rookie: true as const,
            manager: true as const,
            cardName: "Ryuta Inagawa",
          },
          revert: { teamsFromRow: false },
        },
      }),
    ]);
    expect(res.cards[0].checklistLink?.row).toEqual({
      number: "1",
      players: ["Ryuta Inagawa"],
      teams: ["Tigers"],
      rookie: true,
      manager: true,
      cardName: "Ryuta Inagawa",
    });
  });
});
