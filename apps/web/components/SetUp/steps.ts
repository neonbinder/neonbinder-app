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
  return pathname === "/admin/set-builder/set-up";
}

export type StepKey = (typeof STEPS)[number]["key"];

export const STEP_KEYS: readonly StepKey[] = STEPS.map((s) => s.key);

export function isStepKey(value: string | null): value is StepKey {
  return value !== null && (STEP_KEYS as readonly string[]).includes(value);
}

export function stepLabel(key: StepKey): string {
  return STEPS.find((s) => s.key === key)!.label;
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
  /** Marks the step done and opens the next one. */
  next: () => void;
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
