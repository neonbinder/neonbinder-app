/** The years of a stint as the screens print them: "1998–2004", "2012–present", or "years unknown". */
export function stintRange(stint: { fromYear?: number; toYear?: number }): string {
  // NEO-285 — the college load writes a stint whenever its source names the
  // school, with years only when the source has them.
  if (stint.fromYear === undefined) return "years unknown";
  return `${stint.fromYear}–${stint.toYear ?? "present"}`;
}
