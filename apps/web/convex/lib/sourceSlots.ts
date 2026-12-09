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

/** Player slots that live in `playerSourceIds`. PR 2 adds "cfbdAthleteId", "cfbdCoachId". */
export const playerSourceSlotValidator = v.union(
  v.literal("gsisId"), // nflverse gsis_id, e.g. "00-0033873"
  v.literal("espnAthleteId"), // nflverse espn_id; a link only, nothing reads ESPN
  v.literal("nflverseCoach"), // games.csv home_coach/away_coach, exactly as written
);
export type PlayerSourceSlot = Infer<typeof playerSourceSlotValidator>;
export const PLAYER_SOURCE_SLOTS = ["gsisId", "espnAthleteId", "nflverseCoach"] as const;

/**
 * Each slot in the operator's words: the merge refusal names a slot with it
 * ("take it off that player first") and Player Management's take-off control
 * carries the same words, so the refusal points at a control that exists.
 */
export const SOURCE_SLOT_WORDS: Record<PlayerSourceSlot, string> = {
  gsisId: "NFL player id",
  espnAthleteId: "ESPN id",
  nflverseCoach: "NFL coach link",
};

/** Which sync raised a suggestion. Absent on a row = MLB. PR 2 adds "cfbd". */
export const syncSourceValidator = v.union(v.literal("nflverse"));
export type SyncSource = Infer<typeof syncSourceValidator>;
export const SYNC_SOURCES = ["nflverse"] as const;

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

/** The guard for one player slot. */
export function isPlayerSourceValue(slot: PlayerSourceSlot, x: unknown): x is string {
  switch (slot) {
    case "gsisId":
      return isGsisId(x);
    case "espnAthleteId":
      return isEspnAthleteId(x);
    case "nflverseCoach":
      return isNflverseCoachKey(x);
  }
}
