import type { RuleFeature } from "@/lib/collection/binder-rule";

/**
 * NEO-743 — what a collector calls each card feature (every chip is one):
 * the smart-binder picker's options, the rule said in words, and the words a
 * checklist search reads. Plain NB words, never a marketplace's.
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
  "1ST": "First cards",
};

/** The text a checklist search reads for a card's features: each token, then its words. */
export function featureSearchText(features: readonly RuleFeature[]): string {
  return features.map((f) => `${f} ${FEATURE_WORDS[f]}`).join(" ");
}
