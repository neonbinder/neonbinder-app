/**
 * NEO-771 — the outside-source id slots a player can carry beyond
 * `externalIds.mlbamId`, the sync sources a review question can come from,
 * and the guard every writer of a slot goes through.
 *
 * Linkage only (invariant 2b): nothing user-facing reads a slot's value, and
 * no NB behaviour keys on one. Every value is stored as canonical text (the
 * adapter normalises before the guard), so one `value` type serves every slot.
 *
 * Pure and dependency-free (bar `convex/values`): `schema.ts` and the
 * suggestion validator import it.
 */
import { v, type Infer } from "convex/values";

/** The longest value any source slot may hold (a coach name is the long one). */
export const MAX_SOURCE_ID_LENGTH = 120;

/** Player slots that live in `playerSourceIds`. */
export const playerSourceSlotValidator = v.union(
  v.literal("gsisId"), // nflverse gsis_id, e.g. "00-0033873"
  v.literal("espnAthleteId"), // nflverse espn_id; a link only, nothing reads ESPN
  v.literal("nflverseCoach"), // games.csv home_coach/away_coach, exactly as written
  // NEO-772: CollegeFootballData.com's athlete id. CFBD's athlete id is ESPN's,
  // so it has the ESPN shape; it sits in its own slot all the same.
  v.literal("cfbdAthleteId"),
  // NEO-772: CFBD's head-coach id, a number at the source, stored as its
  // decimal text so the table keeps one `value` type.
  v.literal("cfbdCoachId"),
  // NEO-827: npb.jp's player id, the eight-digit URL path segment, kept as
  // text (a leading zero stays). One id per person.
  v.literal("npbPlayerId"),
  // NEO-834: ESPN's basketball ids, one slot per ESPN league. ESPN reuses old
  // athlete ids from one league to the next (a low id names one person in the
  // NBA and another in the WNBA), so a shared slot would link the wrong player.
  // Players and coaches alike, kept as canonical decimal text, one id per person.
  v.literal("espnNbaAthleteId"), // hoopR athlete_id
  v.literal("espnWnbaAthleteId"), // wehoop athlete_id
  v.literal("espnNbaCoachId"),
  v.literal("espnWnbaCoachId"),
  // NEO-835: ESPN's college ids, men's and women's apart. Athlete ids are many-value, coach ids one per person.
  v.literal("espnMcbbAthleteId"), // hoopR men's college athlete_id
  v.literal("espnWcbbAthleteId"), // wehoop women's college athlete_id
  v.literal("espnMcbbCoachId"),
  v.literal("espnWcbbCoachId"),
  // NEO-907: the NHL's own ids, one per person. A coach who also played has both:
  // the NHL numbers its players and its coaches separately.
  v.literal("nhlPlayerId"),
  v.literal("nhlCoachId"),
  // NEO-956: ESPN's soccer athlete ids, one id per person. The men's and the
  // women's slot are apart so a row can set the other gender aside (`candidateDrop`).
  v.literal("espnSoccerAthleteId"),
  v.literal("espnWomensSoccerAthleteId"),
  // NEO-1033: cfl.ca's player id, digits kept as text. One id per person.
  v.literal("cflPlayerId"),
);
export type PlayerSourceSlot = Infer<typeof playerSourceSlotValidator>;
export const PLAYER_SOURCE_SLOTS = [
  "gsisId",
  "espnAthleteId",
  "nflverseCoach",
  "cfbdAthleteId",
  "cfbdCoachId",
  "npbPlayerId",
  "espnNbaAthleteId",
  "espnWnbaAthleteId",
  "espnNbaCoachId",
  "espnWnbaCoachId",
  "espnMcbbAthleteId",
  "espnWcbbAthleteId",
  "espnMcbbCoachId",
  "espnWcbbCoachId",
  "nhlPlayerId",
  "nhlCoachId",
  "espnSoccerAthleteId",
  "espnWomensSoccerAthleteId",
  "cflPlayerId",
] as const;

/** NEO-989: who a player's link comes from. `mlb` is `externalIds.mlbamId`, not a slot. */
export type LinkProvider = "mlb" | "nflverse" | "cfbd" | "npb" | "espn" | "nhl" | "cfl";

/**
 * NEO-989: the provider of each slot; several slots of one provider are one
 * source (`lib/settledBirthDate.ts`). A new slot fails to compile until it is
 * placed here. Every basketball slot is one ESPN id: hoopR and wehoop
 * republish ESPN's records, so ESPN's coach ids are no second source (and the
 * basketball coach passes send no birth date, though the adapter reads one).
 */
export const PLAYER_SLOT_PROVIDER: Record<PlayerSourceSlot, Exclude<LinkProvider, "mlb">> = {
  gsisId: "nflverse",
  espnAthleteId: "nflverse", // written by the nflverse night from its own file
  nflverseCoach: "nflverse",
  cfbdAthleteId: "cfbd",
  cfbdCoachId: "cfbd",
  npbPlayerId: "npb",
  espnNbaAthleteId: "espn",
  espnWnbaAthleteId: "espn",
  espnNbaCoachId: "espn",
  espnWnbaCoachId: "espn",
  espnMcbbAthleteId: "espn",
  espnWcbbAthleteId: "espn",
  espnMcbbCoachId: "espn",
  espnWcbbCoachId: "espn",
  nhlPlayerId: "nhl",
  nhlCoachId: "nhl",
  espnSoccerAthleteId: "espn",
  espnWomensSoccerAthleteId: "espn",
  cflPlayerId: "cfl",
};

/**
 * NEO-822: the slots a player may hold several values in. CFBD gives one
 * person more than one athlete id, and (NEO-835) ESPN renumbered college
 * basketball players around 2014-16; every other slot (the coach ones
 * included) keeps one id per player. One value still belongs to at most one
 * player.
 */
export type ManyValueSlot = "cfbdAthleteId" | "espnMcbbAthleteId" | "espnWcbbAthleteId";
export function playerSlotHoldsMany(slot: PlayerSourceSlot): slot is ManyValueSlot {
  return slot === "cfbdAthleteId" || slot === "espnMcbbAthleteId" || slot === "espnWcbbAthleteId";
}

/**
 * One player's ids by slot: a many-value slot lists its values, every other
 * slot is one string. A caller indexing by a generic slot meets the union and
 * has to say which it means.
 */
export type PlayerSourceIdMap = {
  [S in PlayerSourceSlot]?: S extends ManyValueSlot ? string[] : string;
};

/**
 * Each slot in the operator's words: the merge refusal names the differing
 * slot with it, then points at Player Management's "Remove Sync Links".
 */
export const SOURCE_SLOT_WORDS: Record<PlayerSourceSlot, string> = {
  gsisId: "NFL player id",
  espnAthleteId: "ESPN id",
  nflverseCoach: "NFL coach link",
  cfbdAthleteId: "college player id",
  cfbdCoachId: "college coach link",
  npbPlayerId: "NPB player id",
  espnNbaAthleteId: "NBA player id",
  espnWnbaAthleteId: "WNBA player id",
  espnNbaCoachId: "NBA coach link",
  espnWnbaCoachId: "WNBA coach link",
  espnMcbbAthleteId: "men's college basketball player id",
  espnWcbbAthleteId: "women's college basketball player id",
  espnMcbbCoachId: "men's college basketball coach link",
  espnWcbbCoachId: "women's college basketball coach link",
  nhlPlayerId: "NHL player id",
  nhlCoachId: "NHL coach link",
  espnSoccerAthleteId: "men's soccer player id",
  espnWomensSoccerAthleteId: "women's soccer player id",
  cflPlayerId: "CFL player id",
};

/**
 * Which sync raised a suggestion. Absent on a row = MLB. "cfbd" = the college
 * nightly (NEO-772). "npb" = the npb.jp nightly (NEO-827). NEO-834: "hoopr" =
 * the NBA roster night, "wehoop" = the WNBA roster night and history,
 * "espnBasketball" = the NBA and WNBA coach passes. NEO-835: "hooprCollege" =
 * the men's college rosters (night and history), "wehoopCollege" = the women's,
 * "espnCollegeBasketball" = both college coach passes. Never reuse a pro key for
 * college basketball (it would be judged under the pro flag). NEO-907: "nhl" =
 * the whole NHL night and its histories (players, draft picks and head coaches),
 * and the NHL only: another hockey league takes a key of its own. NEO-956:
 * "espnSoccer" = the soccer night, men's and women's clubs both. NEO-1033:
 * "cfl" = the cfl.ca roster nightly.
 */
export const syncSourceValidator = v.union(
  v.literal("nflverse"),
  v.literal("cfbd"),
  v.literal("npb"),
  v.literal("hoopr"),
  v.literal("wehoop"),
  v.literal("espnBasketball"),
  v.literal("hooprCollege"),
  v.literal("wehoopCollege"),
  v.literal("espnCollegeBasketball"),
  v.literal("nhl"),
  v.literal("espnSoccer"),
  v.literal("cfl"),
);
export type SyncSource = Infer<typeof syncSourceValidator>;
export const SYNC_SOURCES = [
  "nflverse",
  "cfbd",
  "npb",
  "hoopr",
  "wehoop",
  "espnBasketball",
  "hooprCollege",
  "wehoopCollege",
  "espnCollegeBasketball",
  "nhl",
  "espnSoccer",
  "cfl",
] as const;

/** nflverse's gsis id: two digits, a dash, seven digits ("00-0033873"). */
export function isGsisId(x: unknown): x is string {
  return typeof x === "string" && /^\d{2}-\d{7}$/.test(x);
}

/** An ESPN athlete id as canonical decimal text: no sign, no leading zero, no ".0". */
export function isEspnAthleteId(x: unknown): x is string {
  return typeof x === "string" && /^[1-9]\d{0,11}$/.test(x);
}

// C0 controls, DEL and C1 controls.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * A games.csv coach string, exactly as written: 1..MAX_SOURCE_ID_LENGTH
 * characters, no surrounding whitespace, no control characters. It is the
 * coach's name, used as his key: a coach the night creates takes it as his
 * player name (`footballSyncWrites.applyCoaches`, after `rosterNameIsUsable`),
 * and an operator question shows it as the name nflverse lists. As a key it is
 * matched exactly, never cleansed; the guard here is what keeps it safe to
 * store and show.
 */
export function isNflverseCoachKey(x: unknown): x is string {
  return (
    typeof x === "string" &&
    x.length >= 1 &&
    x.length <= MAX_SOURCE_ID_LENGTH &&
    x === x.trim() &&
    !CONTROL_CHARS.test(x)
  );
}

/** nflverse's team code: two to four capital letters ("LA", "LAC", "JAX", "WAS"). */
export function isNflverseTeamCode(x: unknown): x is string {
  return typeof x === "string" && /^[A-Z]{2,4}$/.test(x);
}

/** A CFBD athlete id: ESPN's athlete id, so the same canonical decimal text. */
export function isCfbdAthleteId(x: unknown): x is string {
  return isEspnAthleteId(x);
}

/** A CFBD coach id as canonical decimal text of a positive safe integer ("1", "4528"). */
export function isCfbdCoachId(x: unknown): x is string {
  return typeof x === "string" && /^[1-9]\d*$/.test(x) && Number.isSafeInteger(Number(x));
}

/**
 * CFBD's team id (`/teams` `id`, roster and coach rows' team), a link only,
 * stored as a number on `teams.externalIds.cfbdTeamId` like `mlbamId`.
 */
export function isCfbdTeamId(x: unknown): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x > 0;
}

/** An npb.jp player id: the eight-digit URL path segment, kept as text. */
export function isNpbPlayerId(x: unknown): x is string {
  return typeof x === "string" && /^\d{8}$/.test(x);
}

/**
 * An npb.jp team code: the seven-digit URL path segment (a year plus a
 * sequence), a link only, stored as text on `teams.externalIds.npbTeamCode`.
 * It is never used in arithmetic, so it stays a string.
 */
export function isNpbTeamCode(x: unknown): x is string {
  return typeof x === "string" && /^\d{7}$/.test(x);
}

/**
 * An ESPN basketball player or coach id (NBA, WNBA, or men's or women's
 * college), or a soccer player id (NEO-956), as canonical decimal text. One
 * guard for all those slots: same id shape, scoped by slot not by shape.
 */
export function isEspnLeagueId(x: unknown): x is string {
  return isEspnAthleteId(x);
}

/**
 * An ESPN basketball team id (NBA, WNBA or college) or soccer team id
 * (NEO-956), a link only, stored as text on `teams.externalIds.espnNbaTeamId` /
 * `espnWnbaTeamId` / `espnCollegeBasketballTeamId` / `espnSoccerTeamId`. Never
 * used in arithmetic.
 */
export function isEspnTeamId(x: unknown): x is string {
  return isEspnAthleteId(x);
}

/** An NHL player id: `8` and six digits, kept as text. */
export function isNhlPlayerId(x: unknown): x is string {
  return typeof x === "string" && /^8\d{6}$/.test(x);
}

/** An NHL coach id: one to six plain digits, no leading zero, kept as text. */
export function isNhlCoachId(x: unknown): x is string {
  return typeof x === "string" && /^[1-9]\d{0,5}$/.test(x);
}

/**
 * An NHL team id: one to three plain digits, no leading zero. A link only,
 * stored as text on `teams.externalIds.nhlTeamId`. Never used in arithmetic.
 */
export function isNhlTeamId(x: unknown): x is string {
  return typeof x === "string" && /^[1-9]\d{0,2}$/.test(x);
}

/**
 * An NHL franchise id, the same shape as a team id. Not a slot and never stored
 * on an NB row: it only joins the NHL's coach records to its team ids.
 */
export function isNhlFranchiseId(x: unknown): x is string {
  return typeof x === "string" && /^[1-9]\d{0,2}$/.test(x);
}

/** A cfl.ca player id: one to eight plain digits, no leading zero, kept as text. */
export function isCflPlayerId(x: unknown): x is string {
  return typeof x === "string" && /^[1-9]\d{0,7}$/.test(x);
}

/** A cfl.ca team id: one to six plain digits, no leading zero. A link only, text on `teams.externalIds.cflTeamId`. */
export function isCflTeamId(x: unknown): x is string {
  return typeof x === "string" && /^[1-9]\d{0,5}$/.test(x);
}

/** The guard for one player slot. */
export function isPlayerSourceValue(slot: PlayerSourceSlot, x: unknown): x is string {
  switch (slot) {
    case "gsisId":
      return isGsisId(x);
    case "espnAthleteId":
      return isEspnAthleteId(x);
    case "nflverseCoach":
      return isNflverseCoachKey(x);
    case "cfbdAthleteId":
      return isCfbdAthleteId(x);
    case "cfbdCoachId":
      return isCfbdCoachId(x);
    case "npbPlayerId":
      return isNpbPlayerId(x);
    case "espnNbaAthleteId":
    case "espnWnbaAthleteId":
    case "espnNbaCoachId":
    case "espnWnbaCoachId":
    case "espnMcbbAthleteId":
    case "espnWcbbAthleteId":
    case "espnMcbbCoachId":
    case "espnWcbbCoachId":
    case "espnSoccerAthleteId":
    case "espnWomensSoccerAthleteId":
      return isEspnLeagueId(x);
    case "nhlPlayerId":
      return isNhlPlayerId(x);
    case "nhlCoachId":
      return isNhlCoachId(x);
    case "cflPlayerId":
      return isCflPlayerId(x);
  }
}

/** Years a source's season starts before its stored label: 0 = `{L, L}`, 1 = `{L-1, L}` (NEO-835). */
export const SYNC_SOURCE_SEASON_SPAN: Record<SyncSource, 0 | 1> = {
  nflverse: 0,
  cfbd: 0,
  npb: 0,
  hoopr: 0,
  wehoop: 0,
  espnBasketball: 0,
  hooprCollege: 1,
  wehoopCollege: 1,
  espnCollegeBasketball: 1,
  // NB stores an NHL season as its start year alone (2026-27 is 2026).
  nhl: 0,
  // ESPN labels a soccer season by its start year, as NB stores it.
  espnSoccer: 0,
  cfl: 0,
};

/** The span of a suggestion row's source; no source is MLB, 0. */
export const seasonSpanOfSource = (source: SyncSource | undefined): 0 | 1 =>
  source === undefined ? 0 : SYNC_SOURCE_SEASON_SPAN[source];
