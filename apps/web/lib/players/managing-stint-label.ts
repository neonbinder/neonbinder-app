import { COACH_STINT_LABEL, type StintRole } from "./stint-role";

/**
 * NEO-771 — what a managing stint (`role: "manager"`) is called on a sport's
 * careers. The word is NB data on the sport row (`sportConfig.managingStintLabel`,
 * "Head coach" on football); a sport without one reads "Manager", which is what
 * every career said before. Read by the row, never by the sport's name.
 */
export const DEFAULT_MANAGING_STINT_LABEL = "Manager";

type SportLike = { sportConfig?: { managingStintLabel?: string } } | null | undefined;

/** The sport's managing-stint label ("Head coach"), or "Manager". */
export function managingStintLabel(sport: SportLike): string {
  const label = sport?.sportConfig?.managingStintLabel?.trim();
  return label ? label : DEFAULT_MANAGING_STINT_LABEL;
}

/**
 * The label as it reads inside a sentence: only its first letter lowered, so
 * "Head coach" reads "head coach" and "Manager" reads "manager".
 */
export function inSentence(label: string): string {
  return label.length === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * The indefinite article for the phrase that follows it: "an" before a vowel
 * letter ("an owner"), "a" otherwise ("a head coach", "a manager", "a 2024
 * manager"). Read from the first letter only.
 */
export function aOrAn(phrase: string): "a" | "an" {
  return /^[aeiou]/i.test(phrase.trimStart()) ? "an" : "a";
}

/**
 * NEO-858 — what a stint's role is called on a sport's careers: the sport's
 * managing-stint label for a manager, the constant "Coach" for a coach (every
 * sport). A playing stint has no role label.
 */
export function stintRoleLabel(role: StintRole | undefined, sport: SportLike): string | undefined {
  if (role === "manager") return managingStintLabel(sport);
  if (role === "coach") return COACH_STINT_LABEL;
  return undefined;
}
