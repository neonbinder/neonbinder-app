/**
 * NEO-827 — one roster person as the nightly hands the loader. Pure.
 *
 * The person's own id is `npbPlayerId`; the club's code is sent as the row's
 * `npbTeamCode` career so the loader's NEO-701 fit (a name match must also fit
 * the teams NB holds for the candidate, in the NPB world) applies as it does
 * to every other source. The stint is the roster page's season on the club's
 * NB team row.
 */
import type { Id } from "../../_generated/dataModel";
import { isBirthDate } from "../birthDate";

/** One roster person: the name and birth date as npb.jp prints them (never stored raw). */
export type NpbRosterRow = {
  npbId: string;
  name: string;
  aliases?: string[];
  birthDate?: string;
};

/** `birthYear` is `datableBirthYear(row.birthDate)` (the writer's own floor), undefined when the date is not datable. */
export function npbLoaderRow(
  row: NpbRosterRow,
  club: { teamId: Id<"teams">; npbTeamCode: string; season: number },
  birthYear: number | undefined,
) {
  return {
    key: row.npbId,
    name: row.name,
    ...(row.aliases && row.aliases.length > 0 ? { aliases: row.aliases } : {}),
    ...(birthYear !== undefined && row.birthDate !== undefined && isBirthDate(row.birthDate)
      ? { birthYear, birthDate: row.birthDate }
      : {}),
    sourceId: { slot: "npbPlayerId" as const, value: row.npbId },
    sourceTeamIds: { slot: "npbTeamCode" as const, values: [club.npbTeamCode] },
    stints: [{ teamId: club.teamId, fromYear: club.season, toYear: club.season }],
  };
}
