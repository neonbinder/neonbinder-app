/**
 * NEO-939 — the queue a wide intake run's card checks wait on. One model call
 * (`adapters/preprocess.ts`) is one job.
 *
 * Kept in its own module for the reason placeholderPool.ts is: this is the only
 * file that touches `components.intakeCheckPool`.
 *
 * WHY IT EXISTS: a run of 500 cards is up to 1,500 calls on the FAST
 * preprocess service, which `fastPreprocessPool` already fills to its instance
 * ceiling while a run is processing. Its default width is `intakePhotoPool`'s,
 * a quarter of the ceiling with a floor of 2, and `INTAKE_CHECK_MAX_PARALLELISM`
 * moves it, up to the ceiling itself.
 *
 * NO RETRIES BY DEFAULT: a retried check is billed again, and the adapter
 * answers with a typed result rather than throwing. A job that should be tried
 * again says so at its enqueue.
 */

import { Workpool } from "@convex-dev/workpool";
import { components } from "./_generated/api";
import { PREPROCESS_MAX_PARALLELISM } from "./preprocessCapacity";

export const INTAKE_CHECK_PARALLELISM_ENV = "INTAKE_CHECK_MAX_PARALLELISM";

/**
 * The pool's width for a FAST ceiling. A value that is not a whole number from
 * 1 to the ceiling is ignored for the default, with a warning; unset is silent.
 */
export function intakeCheckParallelism(raw: string | undefined, fastCeiling: number): number {
  const fallback = Math.max(2, Math.floor(fastCeiling / 4));
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= fastCeiling) return parsed;
  console.warn(
    JSON.stringify({
      msg: "intake_setting_invalid",
      variable: INTAKE_CHECK_PARALLELISM_ENV,
      configured: trimmed,
      using: fallback,
    }),
  );
  return fallback;
}

export const INTAKE_CHECK_MAX_PARALLELISM = intakeCheckParallelism(
  process.env[INTAKE_CHECK_PARALLELISM_ENV],
  PREPROCESS_MAX_PARALLELISM,
);

export const intakeCheckPool = new Workpool(components.intakeCheckPool, {
  maxParallelism: INTAKE_CHECK_MAX_PARALLELISM,
  retryActionsByDefault: false,
});
