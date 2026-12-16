/**
 * NEO-852 — the short names a team's listing titles may use, as the browser
 * and the server share them. Pure by contract: no Convex imports, no I/O.
 * `convex/teams.ts` imports the prefix, `TeamManagement` the rest.
 */

/**
 * The stable prefix of a refused short-names save, in the shape of
 * `NAME_TAKEN:<id>`: the server throws `SHORT_NAMES:<sentence>` and the panel
 * strips it, showing the sentence under the short-names box. The prefix is
 * for code; no operator may ever read it.
 */
export const SHORT_NAMES_REFUSAL_PREFIX = "SHORT_NAMES:";

/** The sentence a refused save carries, or null when it was not about short names. */
export function shortNamesRefusalText(error: unknown): string | null {
  const data =
    error && typeof error === "object" && "data" in error
      ? (error as { data: unknown }).data
      : undefined;
  if (typeof data === "string") {
    return data.startsWith(SHORT_NAMES_REFUSAL_PREFIX)
      ? data.slice(SHORT_NAMES_REFUSAL_PREFIX.length)
      : null;
  }
  // The dev path, where only `.message` survives: the prefix sits inside the
  // client's own wrapper text, so read from it to the end of the line.
  const message = error instanceof Error ? error.message : "";
  const at = message.indexOf(SHORT_NAMES_REFUSAL_PREFIX);
  if (at < 0) return null;
  return message
    .slice(at + SHORT_NAMES_REFUSAL_PREFIX.length)
    .split("\n")[0]
    .replace(/["\s]+$/, "");
}

/** `text` with the refusal prefix removed wherever it leads a message. */
export function withoutShortNamesPrefix(text: string): string {
  return text.startsWith(SHORT_NAMES_REFUSAL_PREFIX)
    ? text.slice(SHORT_NAMES_REFUSAL_PREFIX.length)
    : text;
}

/**
 * The short-names box as the list it stands for: a comma OR a new line ends a
 * name, so "Fighters" Enter "Nippon-Ham Fighters" is two names. Trims, drops
 * empties and repeats (case-folded) and never sorts, so the typed order is
 * the order the title tries them in. This box only: `parseAliases` and the
 * alias box still split on commas alone.
 */
export function parseShortNames(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\r\n]/)) {
    const name = part.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}
