/**
 * NEO-681 — the Set Up wizard's eight steps, shared by the real wizard
 * (`app/admin/set-builder/set-up`) and its logged-out demo (`set-up-demo`).
 *
 * Only the step the admin is looking at lives in the URL (`?step=`), so Back
 * walks the steps one at a time and a refresh or a pasted link reopens the
 * same one.
 */

export const STEPS = [
  { key: "checklist", label: "Checklist" },
  { key: "fetch", label: "Fetch from marketplaces" },
  { key: "base", label: "Map Base" },
  { key: "inserts", label: "Reconcile inserts" },
  { key: "parallels", label: "Reconcile parallels" },
  { key: "group", label: "Group Parallels" },
  { key: "attributes", label: "Attributes" },
  { key: "build", label: "Build" },
] as const;

/** The wizard's own page: the one place the binder frame gives more than the 6xl column (the Pick List's precedent). */
export function isSetUpPage(pathname: string): boolean {
  return pathname === "/catalog/set-builder/set-up";
}

export type StepKey = (typeof STEPS)[number]["key"];

export const STEP_KEYS: readonly StepKey[] = STEPS.map((s) => s.key);

export function isStepKey(value: string | null): value is StepKey {
  return value !== null && (STEP_KEYS as readonly string[]).includes(value);
}

export function stepLabel(key: StepKey): string {
  return STEPS.find((s) => s.key === key)!.label;
}

/** The Checklist step's rail line on a run that links the set's own cards instead of reading a checklist (NEO-779). */
export const LINKING_CHECKLIST_SKIP = "Uses this set's cards";

/**
 * NEO-872 — the Sets to Build page opens the wizard with `from=sets-to-build` (and `sport=<id>` when its Sport filter
 * is set), so Done can return there with the same filter. Both live in the URL and survive every step move
 * (`SET_UP_KEEP`). The wizard only ever returns to the one fixed path, never to anything the URL names.
 */
export const SETS_TO_BUILD_PATH = "/catalog/sets-to-build";
export const FROM_PARAM = "from";
export const FROM_SETS_TO_BUILD = "sets-to-build";
export const SPORT_PARAM = "sport";
export const SET_UP_KEEP: readonly string[] = ["set", FROM_PARAM, SPORT_PARAM];

/** Where Done goes when the wizard was opened from Sets to Build (its sport filter kept), else undefined. */
export function setsToBuildReturnPath(params: URLSearchParams): string | undefined {
  if (params.get(FROM_PARAM) !== FROM_SETS_TO_BUILD) return undefined;
  const sport = params.get(SPORT_PARAM);
  return sport ? `${SETS_TO_BUILD_PATH}?${SPORT_PARAM}=${encodeURIComponent(sport)}` : SETS_TO_BUILD_PATH;
}

/** The steps that are skipped over, each with what the rail says about it. */
export type SkippedSteps = Partial<Record<StepKey, string>>;

/**
 * The next step Next goes to (NEO-724): the first following step that is not
 * skipped and not checked (`done`, the rail's green marks); when every
 * following step is checked, the last one (Build). Null at the end. The step
 * Next leaves is never the target, whatever its own mark says.
 */
export function nextStepKey(
  key: StepKey,
  skipped: SkippedSteps,
  done: ReadonlySet<StepKey> = NO_DONE,
): StepKey | null {
  const after = STEP_KEYS.indexOf(key) + 1;
  for (let i = after; i < STEP_KEYS.length; i += 1) {
    if (!skipped[STEP_KEYS[i]] && !done.has(STEP_KEYS[i])) return STEP_KEYS[i];
  }
  for (let i = STEP_KEYS.length - 1; i >= after; i -= 1) {
    if (!skipped[STEP_KEYS[i]]) return STEP_KEYS[i];
  }
  return null;
}

const NO_DONE: ReadonlySet<StepKey> = new Set();

/**
 * What Next leaves in the history entry it pushes. `from` lets Back pop
 * instead of pushing; `advance` says the admin arrived by Next, so Map Base
 * may save and skip a lone pre-picked set (NEO-724). Map Base clears it as it
 * reads it, so a Back, a refresh or a rail link never repeats it.
 */
export interface StepNavState {
  from?: StepKey;
  advance?: boolean;
  /** What the shell's live region says on arrival (`nextAnnouncement`); only a Next that passed over something sets it. */
  announce?: string;
}

/**
 * NEO-724 — what a screen reader is told when Next did more than move one step:
 * it passed over steps the rail shows checked, and/or Map Base saved its own
 * pick. Null when it did neither, so an ordinary Next says nothing.
 */
export function nextAnnouncement(from: StepKey, to: StepKey, done: ReadonlySet<StepKey>, linkedBase: boolean): string | null {
  const passed = STEP_KEYS.slice(STEP_KEYS.indexOf(from) + 1, STEP_KEYS.indexOf(to)).filter((k) => done.has(k));
  if (!linkedBase && passed.length === 0) return null;
  const names = passed.map(stepLabel);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  if (linkedBase) {
    return passed.length > 0 ? `Base set linked. Skipped to ${stepLabel(to)}.` : `Base set linked. Moved on to ${stepLabel(to)}.`;
  }
  return `Skipped ${list}, already done.`;
}

/** The step Back goes to, past any skipped one; null at the start. */
export function previousStepKey(key: StepKey, skipped: SkippedSteps): StepKey | null {
  for (let i = STEP_KEYS.indexOf(key) - 1; i >= 0; i -= 1) {
    if (!skipped[STEP_KEYS[i]]) return STEP_KEYS[i];
  }
  return null;
}

/** How a step moves the wizard. */
export interface StepGo {
  /**
   * Marks the step done and opens the next one. `linkedBase` (NEO-724): Map Base
   * saved its own pick on the way, which the live region says.
   */
  next: (opts?: { linkedBase?: boolean }) => void;
  back: () => void;
  to: (step: StepKey) => void;
}

/**
 * The tab title for the step the URL names ("Set up a set · Attributes"), so a
 * screen reader hears the step change (SC 2.4.2). An unknown or absent `?step=`
 * is the first step, as the wizard reads it.
 */
export function setUpDocumentTitle(stepParam: string | null, base = "Set up a set"): string {
  return `${base} · ${stepLabel(isStepKey(stepParam) ? stepParam : "checklist")}`;
}
