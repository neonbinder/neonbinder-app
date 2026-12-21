/**
 * NEO-743 - a checklist's card-type chips survive the candidate table: the
 * batch the fetch streams carries them as `chips`, the modal's read returns
 * them as the card-level `claimedChips`, and a paired row keeps its `chips` so
 * an Unlink or a relink puts back the same row.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { CARD_TYPE_CHIP_TOKENS, MAX_CLAIMED_CHIPS } from "./lib/cardAttributes";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_cand_chips", role: "admin" };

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
    batchId: "batch-743",
    userId: ADMIN.subject,
    candidates,
    readyImmediately: true,
  });
  return t.withIdentity(ADMIN).query(api.checklistCandidates.getReadyCandidates, { selectorOptionId: id });
}

describe("checklistCandidates: card-type chip claims", () => {
  test("chips come back as claimedChips, and stay absent where there is no claim", async () => {
    const res = await startAndRead([
      cand("1", { chips: ["CL", "LL"] }),
      cand("2", { chips: ["AS"], isManager: true }),
      cand("3"),
    ]);
    const by = (n: string) => res.cards.find((c) => c.cardNumber === n)!;
    expect(by("1").claimedChips).toEqual(["CL", "LL"]);
    expect(by("2").claimedChips).toEqual(["AS"]);
    expect(by("2").isManager).toBe(true);
    expect(by("3").claimedChips).toBeUndefined();
  });

  test("chips are stored canonical: trimmed, upper-cased, deduped, in chip order", async () => {
    const res = await startAndRead([
      cand("1", { chips: [" tc ", "TC", "tc"] }),
      cand("2", { chips: ["ll", " CL", "LL"] }),
    ]);
    const by = (n: string) => res.cards.find((c) => c.cardNumber === n)!;
    expect(by("1").claimedChips).toEqual(["TC"]);
    expect(by("2").claimedChips).toEqual(["CL", "LL"]);
  });

  test("a paired row carries its chips through checklistLink.row", async () => {
    const res = await startAndRead([
      cand("1", {
        chips: ["LL"],
        checklistLink: {
          via: "player" as const,
          row: {
            number: "1",
            players: ["Ryuta Inagawa"],
            teams: ["Tigers"],
            chips: ["LL"],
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
      chips: ["LL"],
      cardName: "Ryuta Inagawa",
    });
  });
  describe("bounds", () => {
    const start = async (chips: string[]) => {
      const t = convexTest(schema, modules);
      const id = await seedRow(t);
      return t.mutation(internal.checklistCandidates.startCandidateBatch, {
        selectorOptionId: id,
        batchId: "batch-743-bounds",
        userId: ADMIN.subject,
        candidates: [cand("1", { chips })],
        readyImmediately: true,
      });
    };

    test("a token that is not a tag NeonBinder can read is refused", async () => {
      await expect(start(["TC", "N0PE"])).rejects.toThrow(/claims a tag NeonBinder cannot read/);
      // A code the code table owns has its own door, so it is no tag claim.
      await expect(start(["SSP"])).rejects.toThrow(/claims a tag NeonBinder cannot read/);
    });

    test("a tag a name's end can hold is accepted beside the card-type chips (NEO-915)", async () => {
      await expect(start(["TC", "HC", "TRAINR"])).resolves.toBeDefined();
    });

    test("more tags than the limit is refused, even if each is real", async () => {
      await expect(start(Array.from({ length: 41 }, () => "TC"))).rejects.toThrow(
        /claims 41 tags; the limit is 40/,
      );
    });

    test("exactly the limit of distinct claims is accepted and one more is refused (NEO-915)", async () => {
      const claims = (n: number) =>
        [...CARD_TYPE_CHIP_TOKENS, ...Array.from({ length: n }, (_, i) => `T${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`)].slice(0, n);
      await expect(start(claims(MAX_CLAIMED_CHIPS))).resolves.toBeDefined();
      await expect(start(claims(MAX_CLAIMED_CHIPS + 1))).rejects.toThrow(
        new RegExp(`claims ${MAX_CLAIMED_CHIPS + 1} tags; the limit is ${MAX_CLAIMED_CHIPS}`),
      );
    });

    test("every chip at once is accepted", async () => {
      await expect(
        start(["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST"]),
      ).resolves.not.toThrow();
    });
  });
});
