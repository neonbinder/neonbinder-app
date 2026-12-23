/**
 * NEO-939 — every threshold and setting of the wide-pick matching rules, with
 * its default, its bounds and the deployment variable that moves it.
 *
 * Env-free on purpose: the web bundles modules under `convex/lib/`, so nothing
 * here reads `process.env`. A Convex function passes it in:
 *
 *     const thresholds = resolveIntakeThresholds(process.env);
 *
 * Reading follows `resolveMaxActiveJobsPerUser` (placeholderPipeline.ts): a
 * value outside its bounds is ignored in favour of the default, never clamped,
 * and warned about so a typo shows in the log. Unset is silent.
 */

/**
 * What to do when Haiku says Base and the set has no confirmed Base scan:
 * `pass` treats it as usual, `sonnet` always asks Sonnet, `likelyBase` never
 * goes above Likely Base.
 */
export type NoBaseScanMode = "pass" | "sonnet" | "likelyBase";

export interface IntakeThresholds {
  /** Haiku says Base and is at least this sure: Matched. */
  baseBar: number;
  /** Haiku says Base, below `baseBar` but at least this sure: Likely Base. */
  likelyBaseBar: number;
  /** Haiku names another version at least this sure: Matched. */
  otherBar: number;
  /** Sonnet at least this sure: Matched. */
  sonnetBar: number;
  /** A front's border this close to a confirmed Base scan counts as Base's. */
  borderMaxDistance: number;
  /** Reference fronts sent with a version check, one per version. */
  maxReferences: number;
  /** See {@link NoBaseScanMode}. */
  noBaseScan: NoBaseScanMode;
  /** Replaces `otherBar` in a set with no Base scan. `null` is off. */
  noBaseScanOtherBar: number | null;
  /** Replaces `sonnetBar` in a set with no Base scan. `null` is off. */
  noBaseScanSonnetBar: number | null;
  /** Checked cards per collector per day. */
  cardsPerOwnerPerDay: number;
  /** Checked cards per day across the deployment. */
  cardsPerDay: number;
  /** Whether a collector may pick above a single checklist. */
  widePicksEnabled: boolean;
}

/**
 * The stricter bars proposed for sets with no Base scan. Not yet proven on
 * fresh cards, so both settings are off until a deployment sets them.
 */
export const PROPOSED_NO_BASE_SCAN_OTHER_BAR = 80;
export const PROPOSED_NO_BASE_SCAN_SONNET_BAR = 90;

export const DEFAULT_INTAKE_THRESHOLDS: Readonly<IntakeThresholds> = {
  baseBar: 85,
  likelyBaseBar: 70,
  otherBar: 70,
  sonnetBar: 85,
  borderMaxDistance: 20,
  maxReferences: 8,
  noBaseScan: "pass",
  noBaseScanOtherBar: null,
  noBaseScanSonnetBar: null,
  cardsPerOwnerPerDay: 3000,
  cardsPerDay: 5000,
  widePicksEnabled: false,
};

type NumericKey =
  | "baseBar"
  | "likelyBaseBar"
  | "otherBar"
  | "sonnetBar"
  | "borderMaxDistance"
  | "maxReferences"
  | "noBaseScanOtherBar"
  | "noBaseScanSonnetBar"
  | "cardsPerOwnerPerDay"
  | "cardsPerDay";

/** A confidence bar below 50 is a typo (8 for 85), not a setting. */
const BAR_BOUNDS = [50, 100] as const;

/**
 * Each numeric setting's variable and its inclusive integer bounds.
 * `maxReferences` stops at 8 because the preprocess route takes no more.
 */
export const INTAKE_NUMERIC_SETTINGS: Readonly<
  Record<NumericKey, { env: string; min: number; max: number }>
> = {
  baseBar: { env: "INTAKE_BASE_BAR", min: BAR_BOUNDS[0], max: BAR_BOUNDS[1] },
  likelyBaseBar: { env: "INTAKE_LIKELY_BASE_BAR", min: BAR_BOUNDS[0], max: BAR_BOUNDS[1] },
  otherBar: { env: "INTAKE_OTHER_BAR", min: BAR_BOUNDS[0], max: BAR_BOUNDS[1] },
  sonnetBar: { env: "INTAKE_SONNET_BAR", min: BAR_BOUNDS[0], max: BAR_BOUNDS[1] },
  borderMaxDistance: { env: "INTAKE_BORDER_MAX_DISTANCE", min: 0, max: 100 },
  maxReferences: { env: "INTAKE_MAX_REFERENCES", min: 0, max: 8 },
  noBaseScanOtherBar: {
    env: "INTAKE_NO_BASE_SCAN_OTHER_BAR",
    min: BAR_BOUNDS[0],
    max: BAR_BOUNDS[1],
  },
  noBaseScanSonnetBar: {
    env: "INTAKE_NO_BASE_SCAN_SONNET_BAR",
    min: BAR_BOUNDS[0],
    max: BAR_BOUNDS[1],
  },
  cardsPerOwnerPerDay: { env: "INTAKE_CARDS_PER_OWNER_PER_DAY", min: 0, max: 20_000 },
  cardsPerDay: { env: "INTAKE_CARDS_PER_DAY", min: 0, max: 50_000 },
};

export const INTAKE_NO_BASE_SCAN_ENV = "INTAKE_NO_BASE_SCAN";
export const INTAKE_WIDE_PICKS_ENV = "INTAKE_WIDE_PICKS_ENABLED";

function warnInvalid(env: string, configured: string, using: unknown): void {
  console.warn(
    JSON.stringify({ msg: "intake_setting_invalid", variable: env, configured, using }),
  );
}

/** Every setting, read from `env` with its bounds. */
export function resolveIntakeThresholds(
  env: Readonly<Record<string, string | undefined>>,
): IntakeThresholds {
  const out: IntakeThresholds = { ...DEFAULT_INTAKE_THRESHOLDS };

  for (const key of Object.keys(INTAKE_NUMERIC_SETTINGS) as NumericKey[]) {
    const { env: name, min, max } = INTAKE_NUMERIC_SETTINGS[key];
    const trimmed = env[name]?.trim();
    if (!trimmed) continue;
    const parsed = Number(trimmed);
    if (Number.isInteger(parsed) && parsed >= min && parsed <= max) {
      out[key] = parsed;
    } else {
      warnInvalid(name, trimmed, DEFAULT_INTAKE_THRESHOLDS[key]);
    }
  }

  const mode = env[INTAKE_NO_BASE_SCAN_ENV]?.trim();
  if (mode) {
    if (mode === "pass" || mode === "sonnet" || mode === "likelyBase") {
      out.noBaseScan = mode;
    } else {
      warnInvalid(INTAKE_NO_BASE_SCAN_ENV, mode, DEFAULT_INTAKE_THRESHOLDS.noBaseScan);
    }
  }

  const wide = env[INTAKE_WIDE_PICKS_ENV]?.trim();
  if (wide) {
    if (wide === "true" || wide === "false") {
      out.widePicksEnabled = wide === "true";
    } else {
      warnInvalid(INTAKE_WIDE_PICKS_ENV, wide, false);
    }
  }

  return out;
}
