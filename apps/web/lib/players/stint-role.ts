/**
 * NEO-858 — the role a career stint can carry. Absent is a playing stint;
 * "manager" marks a managing stint (NEO-676) and "coach" a coaching one. Every
 * rule that treats a managing stint like a playing one (NEO-738) treats a
 * coaching stint the same way: the role only labels the stint and keeps it a
 * separate stint from the playing one.
 */
export type StintRole = "manager" | "coach";

/** The label a coach stint carries on every sport (no per-sport word). */
export const COACH_STINT_LABEL = "Coach";

/** Whether a stint carries a role at all (manager or coach), narrowing to it. */
export function hasStintRole<T extends { role?: StintRole }>(
  stint: T,
): stint is T & { role: StintRole } {
  return stint.role !== undefined;
}

/**
 * The role as it reads inside a stint's identity key: `(teamId, fromYear,
 * role ?? "player")`, so a player-manager-coach can hold all three in a season.
 */
export function stintRoleKey(role: StintRole | undefined): string {
  return role ?? "player";
}

/** `{ role }` for a stint that has one, `{}` for a playing stint. */
export function roleField(role: StintRole | undefined): { role?: StintRole } {
  return role === undefined ? {} : { role };
}
