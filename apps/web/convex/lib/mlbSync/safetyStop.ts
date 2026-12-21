/**
 * NEO-677 BC1 — the nightly sync's safety stop (Jason, 2026-11-28): a night
 * that would create more than a set number of players, teams, leagues or
 * suggestions writes nothing and reports; a rerun with the override goes
 * through (the first prod night does, after Jason sees the dry-run numbers).
 *
 * "More than": a count AT its threshold passes. Pure and env-free.
 */

export type SafetyCounts = {
  playersCreated: number;
  teamsCreated: number;
  leaguesCreated: number;
  suggestionsRaised: number;
};

export type SafetyThresholds = SafetyCounts;

/** The default thresholds, per night. */
export const DEFAULT_SAFETY_THRESHOLDS: Readonly<SafetyThresholds> = {
  playersCreated: 1500,
  teamsCreated: 25,
  leaguesCreated: 3,
  suggestionsRaised: 300,
};

export const SAFETY_COUNTERS = [
  "playersCreated",
  "teamsCreated",
  "leaguesCreated",
  "suggestionsRaised",
] as const;
export type SafetyCounter = (typeof SAFETY_COUNTERS)[number];

export type SafetyExceeded = { counter: SafetyCounter; count: number; threshold: number };

export type SafetyVerdict =
  | { ok: true; overridden: boolean; exceeded: SafetyExceeded[] }
  | { ok: false; reason: string; exceeded: SafetyExceeded[] };

/** NEO-817: the suggestions count also holds the ids a night would swap (they were questions before). */
const SUGGESTIONS_NOTE = " Suggestions count the ids swapped to the newest as well.";

const LABEL: Record<SafetyCounter, string> = {
  playersCreated: "players created",
  teamsCreated: "teams created",
  leaguesCreated: "leagues created",
  suggestionsRaised: "suggestions raised",
};

const noteFor = (exceeded: ReadonlyArray<SafetyExceeded>): string =>
  exceeded.some((e) => e.counter === "suggestionsRaised") ? SUGGESTIONS_NOTE : "";

/**
 * `ok` when no count is over its threshold. Over, and `override` is true: still
 * ok, `overridden` and `exceeded` say what was let through. Over without the
 * override: `ok: false` with the reason (one sentence naming every counter over
 * its limit), and the caller writes nothing.
 */
export function checkSafetyStop(
  counts: SafetyCounts,
  thresholds: SafetyThresholds = DEFAULT_SAFETY_THRESHOLDS,
  override = false,
): SafetyVerdict {
  const exceeded: SafetyExceeded[] = [];
  for (const counter of SAFETY_COUNTERS) {
    if (counts[counter] > thresholds[counter]) {
      exceeded.push({ counter, count: counts[counter], threshold: thresholds[counter] });
    }
  }
  if (exceeded.length === 0) return { ok: true, overridden: false, exceeded };
  if (override) return { ok: true, overridden: true, exceeded };
  const parts = exceeded.map((e) => `${e.count} ${LABEL[e.counter]} (limit ${e.threshold})`);
  return {
    ok: false,
    reason: `Safety stop: the night would write ${parts.join(", ")}.${noteFor(exceeded)} Nothing was written; rerun with the override to go through.`,
    exceeded,
  };
}

/**
 * How far past the plan's own count the apply phase may run before it stops
 * scheduling write chunks (N1). The plan is the night's promise; the apply
 * reads live data a second time, so a few more are ordinary, a flood is not.
 */
export const APPLY_OVERRUN_MARGIN = 10;

/**
 * The apply phase's running totals against what the plan promised. A counter
 * is over when its running total passes the plan's count plus
 * `APPLY_OVERRUN_MARGIN`, and, unless the night was overridden, when it passes
 * its threshold. Over: `ok: false` with the reason; the caller schedules no
 * further write chunk and reports it like the plan's safety stop.
 */
export function checkApplyOverrun(
  running: SafetyCounts,
  plan: SafetyCounts,
  thresholds: SafetyThresholds = DEFAULT_SAFETY_THRESHOLDS,
  override = false,
  margin = APPLY_OVERRUN_MARGIN,
): SafetyVerdict {
  const exceeded: SafetyExceeded[] = [];
  for (const counter of SAFETY_COUNTERS) {
    // A plan can't see a namesake who collides with a player that same night
    // creates, so its suggestion count is an estimate: apply stops on
    // suggestions only past the night's own threshold, never below it.
    const planned =
      counter === "suggestionsRaised"
        ? Math.max(plan[counter] + margin, thresholds[counter])
        : plan[counter] + margin;
    const limit = override ? planned : Math.min(planned, thresholds[counter]);
    if (running[counter] > limit) {
      exceeded.push({ counter, count: running[counter], threshold: limit });
    }
  }
  if (exceeded.length === 0) return { ok: true, overridden: false, exceeded };
  const parts = exceeded.map((e) => `${e.count} ${LABEL[e.counter]} (limit ${e.threshold})`);
  return {
    ok: false,
    reason: `Safety stop: the night wrote ${parts.join(", ")}, past what its plan counted.${noteFor(exceeded)} No further chunk was written; the rest is read again on the next run.`,
    exceeded,
  };
}
