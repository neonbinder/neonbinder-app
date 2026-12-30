/**
 * NEO-771 — what each sync source is called, and the sport its people play,
 * for copy only. A suggestion row with no `syncSource` is MLB's. The suggestion
 * block and the list rows' mark both read these, so the two never disagree.
 */
export type SourceWords = { name: string; sport: string };

export const MLB_WORDS: SourceWords = { name: "MLB", sport: "baseball" };

export const SOURCE_WORDS = {
  nflverse: { name: "nflverse", sport: "football" },
  cfbd: { name: "CFBD", sport: "football" },
  npb: { name: "NPB", sport: "baseball" },
  hoopr: { name: "hoopR", sport: "basketball" },
  wehoop: { name: "wehoop", sport: "basketball" },
  espnBasketball: { name: "ESPN", sport: "basketball" },
  hooprCollege: { name: "hoopR", sport: "basketball" },
  wehoopCollege: { name: "wehoop", sport: "basketball" },
  espnCollegeBasketball: { name: "ESPN", sport: "basketball" },
  nhl: { name: "NHL", sport: "hockey" },
  espnSoccer: { name: "ESPN", sport: "soccer" },
  cfl: { name: "CFL", sport: "football" },
} as const satisfies Record<string, SourceWords>;

/** A source's display words; a key with none reads as itself. */
export function sourceWordsOf(source: string | undefined): SourceWords {
  if (source === undefined) return MLB_WORDS;
  const known = (SOURCE_WORDS as Record<string, SourceWords>)[source];
  return known ?? { name: source, sport: source };
}
