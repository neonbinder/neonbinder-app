/**
 * NEO-771 — the suggestion table keyed per source: an MLB question and an
 * nflverse question about one player never overwrite or clear each other, and
 * the MLB-only passes (sweep, age rule) leave another source's rows alone
 * until S5 adds that source's re-verify. Ids and names are invented.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizePlayerName } from "./players";
import {
  clearSuggestion,
  clearSuggestionsForPlayer,
  upsertSuggestion,
  type MlbSyncSuggestionDraft,
} from "./mlbSyncSuggestions";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const S = 2026;
type T = ReturnType<typeof convexTest>;

afterEach(() => vi.unstubAllEnvs());

async function world(): Promise<{ t: T; a: Id<"players">; b: Id<"players"> }> {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: 1,
      });
    return { a: await player("Zed Quillfeather"), b: await player("Orin Vasquell") };
  });
  return { t, ...ids };
}

const rowsOf = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const upsert = (t: T, draft: MlbSyncSuggestionDraft) => t.run(async (ctx) => upsertSuggestion(ctx, draft));

const nflIdentity = (
  targetId: Id<"players">,
  over: Partial<Extract<MlbSyncSuggestionDraft, { kind: "playerIdentity" }>> = {},
): MlbSyncSuggestionDraft => ({
  kind: "playerIdentity",
  targetId,
  season: S,
  syncSource: "nflverse",
  reason: "nameTie",
  sourceId: { slot: "gsisId", value: "00-0091234" },
  mlbName: "Zed Quillfeather",
  otherPlayerIds: [],
  ...over,
});

describe("upsertSuggestion keys on the source", () => {
  test("an MLB and an nflverse rename question on one player are two rows", async () => {
    const { t, a } = await world();
    expect(await upsert(t, { kind: "playerName", targetId: a, season: S, mlbName: "Zed Q. Quillfeather" })).toBe(
      "inserted",
    );
    expect(
      await upsert(t, {
        kind: "playerName",
        targetId: a,
        season: S,
        syncSource: "nflverse",
        mlbName: "Zeddy Quillfeather",
      }),
    ).toBe("inserted");
    // A rerun of MLB's question updates MLB's row only.
    expect(await upsert(t, { kind: "playerName", targetId: a, season: S, mlbName: "Zed Quill" })).toBe("updated");
    const rows = await rowsOf(t);
    expect(rows.map((r) => [r.syncSource ?? "mlb", (r as { mlbName: string }).mlbName]).sort()).toEqual([
      ["mlb", "Zed Quill"],
      ["nflverse", "Zeddy Quillfeather"],
    ]);
  });

  test("an nflverse identity question is one row per source person, wherever its target", async () => {
    const { t, a, b } = await world();
    expect(await upsert(t, nflIdentity(a))).toBe("inserted");
    expect(await upsert(t, nflIdentity(b, { otherPlayerIds: [a] }))).toBe("updated");
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].targetId).toBe(b);
    // Another person's question is its own row.
    expect(await upsert(t, nflIdentity(a, { sourceId: { slot: "gsisId", value: "00-0095678" } }))).toBe(
      "inserted",
    );
    expect(await rowsOf(t)).toHaveLength(2);
  });

  test("an MLB identity question and an nflverse one on the same player stand side by side", async () => {
    const { t, a } = await world();
    await upsert(t, nflIdentity(a));
    expect(
      await upsert(t, {
        kind: "playerIdentity",
        targetId: a,
        season: S,
        reason: "nameTie",
        mlbamId: 900771,
        mlbName: "Zed Quillfeather",
        otherPlayerIds: [],
      }),
    ).toBe("inserted");
    expect(await rowsOf(t)).toHaveLength(2);
  });

  test("a row with both keys, or neither, is refused", async () => {
    const { t, a } = await world();
    expect(await upsert(t, nflIdentity(a, { mlbamId: 900771 }))).toBe("invalid");
    expect(await upsert(t, nflIdentity(a, { sourceId: undefined }))).toBe("invalid");
    expect(await rowsOf(t)).toEqual([]);
  });
});

describe("clearSuggestion narrows to the source", () => {
  test("an MLB clear never deletes an nflverse row; an nflverse clear does", async () => {
    const { t, a } = await world();
    await upsert(t, { kind: "playerName", targetId: a, season: S, mlbName: "Zed Quill" });
    await upsert(t, { kind: "playerName", targetId: a, season: S, syncSource: "nflverse", mlbName: "Zeddy" });

    expect(await t.run((ctx) => clearSuggestion(ctx, a, "playerName"))).toBe(1);
    expect((await rowsOf(t)).map((r) => r.syncSource)).toEqual(["nflverse"]);
    expect(await t.run((ctx) => clearSuggestion(ctx, a, "playerName", undefined, "nflverse"))).toBe(1);
    expect(await rowsOf(t)).toEqual([]);
  });

  test("a merged-away player's questions go for every source", async () => {
    const { t, a } = await world();
    await upsert(t, { kind: "playerName", targetId: a, season: S, mlbName: "Zed Quill" });
    await upsert(t, nflIdentity(a));
    expect(await t.run((ctx) => clearSuggestionsForPlayer(ctx, a))).toBe(2);
    expect(await rowsOf(t)).toEqual([]);
  });
});

describe("the MLB passes skip another source's rows", () => {
  test("sweepResolved deletes a resolved MLB row and leaves the nflverse one", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    const { t, a } = await world();
    // Both name the player's own name, so neither describes a difference.
    await upsert(t, { kind: "playerName", targetId: a, season: S, mlbName: "Zed Quillfeather" });
    await upsert(t, {
      kind: "playerName",
      targetId: a,
      season: S,
      syncSource: "nflverse",
      mlbName: "Zed Quillfeather",
    });
    const page = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { cursor: null });
    expect(page.cleared).toBe(1);
    expect((await rowsOf(t)).map((r) => r.syncSource)).toEqual(["nflverse"]);
  });

  test("the age-rule page judges an nflverse identity row as it judges MLB's (M3)", async () => {
    const { t, a } = await world();
    // No roster team: "A new player" would write no stint, for either source.
    await upsert(t, nflIdentity(a));
    await upsert(t, { ...nflIdentity(a), syncSource: undefined, sourceId: undefined, mlbamId: 900771 });
    const page = await t.query(internal.mlbSyncSuggestions.identityAgeRulePage, {
      cursor: null,
      numItems: 10,
    });
    expect(page.eligible).toEqual([]);
    expect(page.skipped).toEqual({ noStint: 2 });
  });
});
