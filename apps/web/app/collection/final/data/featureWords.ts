import type { RuleFeature } from "@/lib/collection/binder-rule";

/**
 * NEO-743 — what a collector calls each card feature (every chip is one):
 * the smart-binder picker's options and the rule said in words. Plain NB
 * words, never a marketplace's.
 */
export const FEATURE_WORDS: Record<RuleFeature, string> = {
  RC: "Rookie cards",
  AU: "Autographs",
  Relic: "Relics",
  SP: "Short prints",
  SSP: "Super short prints",
  PROSPECT: "Prospect cards",
  MGR: "Manager cards",
  VAR: "Variations",
  ERR: "Error cards",
  UER: "Uncorrected errors",
  FY: "First Year cards",
  CASEHIT: "Case hits",
  REPRINT: "Reprints",
  TC: "Team cards",
  CL: "Checklist cards",
  LL: "League leaders",
  AS: "All-Star cards",
  HL: "Highlight cards",
  RB: "Record breakers",
  PS: "Postseason cards",
  AW: "Award winners",
  CO: "Coach cards",
  DP: "Draft picks",
  IR: "Instant replays",
  PB: "Pro Bowl cards",
  "1ST": "1st cards",
};

/**
 * NEO-743 — a picker option that reads longer than the word the rule says
 * ("1st cards (first card)" in the picker, "1st cards" in the sentence).
 * Absent = the option is the word.
 */
export const FEATURE_PICKER_LABELS: Partial<Record<RuleFeature, string>> = {
  "1ST": "1st cards (first card)",
};

export const featurePickerLabel = (feature: RuleFeature): string =>
  FEATURE_PICKER_LABELS[feature] ?? FEATURE_WORDS[feature];
