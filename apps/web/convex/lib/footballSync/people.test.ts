/**
 * NEO-771 (S4): the football people rules (D6) over the synthetic roster
 * fixture: production's birth-date and name plans, stamped with the source.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { normalizeEntityName } from "../../../lib/entities/normalize-name";
import { isStorableSuggestion } from "../mlbSyncSuggestion";
import { getSeasonRoster } from "../../adapters/nflverse";
import { planNflPerson, type LivePlayer } from "./people";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

async function row(season: number, gsisId: string) {
  const r = await getSeasonRoster(season, {
    fetch: (async () => new Response(fixture(`roster_${season}.csv`))) as typeof fetch,
  });
  if (!r.ok) throw new Error(r.error);
  const found = r.data.rows.find((x) => x.gsisId === gsisId);
  if (!found) throw new Error(`no ${gsisId}`);
  return found;
}

const S = 2026;
const live = (name: string, over: Partial<LivePlayer> = {}): LivePlayer => ({
  id: "p1" as Id<"players">,
  nameNormalized: normalizeEntityName(name),
  ...over,
});

describe("planNflPerson (D6)", () => {
  test("a missing birth date is filled from the roster row (year too when NB has none)", async () => {
    const r = await row(S, "00-0090001");
    expect(planNflPerson(live("Dexter Quillfeather"), r, S)).toEqual({
      birth: { kind: "fill", birthDate: "1999-03-14", birthYear: 1999 },
      name: null,
    });
  });

  test("a birth date that disagrees is an nflverse playerBirthDate question, nothing filled", async () => {
    const r = await row(S, "00-0090001");
    const plan = planNflPerson(live("Dexter Quillfeather", { birthDate: "1999-03-15", birthYear: 1999 }), r, S);
    expect(plan.birth).toEqual({
      kind: "suggest",
      draft: {
        kind: "playerBirthDate",
        targetId: "p1",
        season: S,
        mlbBirthDate: "1999-03-14",
        syncSource: "nflverse",
      },
    });
  });

  test("a different name with no matching alias is an nflverse playerName question; an alias quiets it", async () => {
    const r = await row(S, "00-0090003");
    const plan = planNflPerson(live("Orville Brantwhistle Jr", { birthDate: "2000-05-02", birthYear: 2000 }), r, S);
    expect(plan.birth).toEqual({ kind: "none" });
    expect(plan.name).toEqual({
      kind: "playerName",
      targetId: "p1",
      season: S,
      mlbName: "Orville Brantwhistle",
      syncSource: "nflverse",
    });
    if (plan.name) expect(isStorableSuggestion({ ...plan.name, updatedAt: 0 })).toBe(true);
    expect(
      planNflPerson(live("Orville Brantwhistle Jr", { aliases: ["Orville Brantwhistle"] }), r, S).name,
    ).toBeNull();
  });

  test("a row with no birth date fills nothing", () => {
    expect(planNflPerson(live("Someone"), { fullName: "Someone" }, S)).toEqual({
      birth: { kind: "none" },
      name: null,
    });
  });
});
