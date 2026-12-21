/**
 * Text that came from outside NeonBinder, made safe to show a model (NEO-928, N14).
 *
 * A checklist or a marketplace listing is typed by a stranger. Anything of theirs
 * that reaches a tool result is a prompt-injection path into an agent that holds
 * write scope, so every string in a result loses the characters that hide or
 * reshape text:
 *
 *  - Cc  control characters (NUL, escape, backspace, the C1 block; also newline
 *        and tab, which a card name or a note has no business carrying)
 *  - Cf  format characters (zero-width space and joiner, bidi overrides and
 *        isolates, the BOM, tag characters)
 *  - Co / Cs  private-use and surrogate code points
 *  - Zl / Zp  the Unicode line and paragraph separators
 *  - variation selectors and the Hangul fillers (blank-looking letters)
 *
 * The exact set lives in `../lib/stripInvisible`, shared with the answer path.
 *
 * Plain visible text, accents and emoji pass through untouched. This is the one
 * helper; the registry applies it to every structured result (keys included, as
 * `evidence` is free-form), then derives the compact text from the cleaned value.
 */

import { stripInvisible } from "../lib/stripInvisible";

export function stripControlChars(text: string): string {
  return stripInvisible(text);
}

/** `value` with every string (and object key) cleaned. Numbers, booleans and null pass. */
export function sanitizeDeep<T>(value: T): T {
  if (typeof value === "string") return stripControlChars(value) as T;
  if (Array.isArray(value)) return value.map((item) => sanitizeDeep(item)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[stripControlChars(key)] = sanitizeDeep(item);
    }
    return out as T;
  }
  return value;
}
