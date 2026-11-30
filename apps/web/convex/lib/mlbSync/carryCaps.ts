/**
 * NEO-677 — what a night's plan may carry between steps. The carry rides in
 * every `scheduler.runAfter` argument and Convex caps an array at 8192 entries
 * (and an object at 1024 keys), so the plan carries bounded arrays; past a cap
 * it fails closed (a failure is recorded and the night writes nothing) rather
 * than being cut short.
 *
 * A plain object, not constants, so a test can lower a cap instead of building
 * a night of thousands of players (a real-cap fixture times out in the suite).
 * Nothing but a test writes it.
 */
export const CARRY_CAPS = {
  /** MLB person ids the plan has counted as created (an array of numbers). */
  planned: 8000,
  /** [NB player id, MLB person id] pairs the plan would newly link. */
  targets: 4000,
  /** The night's clubs, read once by the teams step (an array of objects). */
  teams: 8000,
  /** The night's releases, reduced to what the roster pass reads. */
  releases: 8000,
  /** The night's "person:club" rehab pairs, reduced the same way (strings). */
  rehabPairs: 8000,
};
