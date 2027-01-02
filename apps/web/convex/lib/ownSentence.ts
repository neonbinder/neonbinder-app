/**
 * The one screen for a refusal NeonBinder wrote (NEO-1188). A security boundary:
 * ONLY a sentence of ours may reach a caller from a caught error. The tool
 * answers (`mcp/toolError.ts`) and the built-card corrections (`cardEdits.ts`)
 * both read it.
 *
 * That sentence is a `ConvexError`'s `data`, which is also the one thing
 * production does not redact: the string itself, or the `reason` / `message`
 * string of an object that carries a `code`. Nothing else of the error is ever
 * passed on, and neither is any shape this file does not know.
 *
 * Pure: no `ctx`.
 */

import { ConvexError } from "convex/values";
import { stripInvisible } from "./stripInvisible";

/** The most of a refusal's own words that reach the model. */
export const MAX_REFUSAL_CHARS = 500;

/** A `SCREAMING_CODE`, alone or with a value after a colon (`NAME_TAKEN:<id>`). */
const MACHINE_CODE = /^[A-Z][A-Z0-9_]{3,}(:|$)/;

/** One token with no space in it is a code or an id, never a sentence. */
const ONE_TOKEN = /^\S+$/;

/**
 * Text that did not start as an NB sentence, or carries something that must not
 * leave. Any one of these refuses the whole string. Each is linear on a long
 * input.
 */
const NOT_OURS: readonly RegExp[] = [
  /:\/\/|\bwww\./i, // a URL
  /request[ _-]?id/i,
  /server error/i,
  /uncaught/i,
  /\[CONVEX /i, // the client's own wrapper
  /:\d+:\d+\)|\.[cm]?[jt]sx?:\d+/, // a stack frame's file and line
  // `selectorOptions`' commit phases wrap whatever they caught, ours or not.
  /^commitCardChecklist:.*\bfailed —/,
];

/** A stack on its own lines, looked for before the newlines are taken out. */
const STACK_LINE = /\n[ \t]*at /;

/** The words a `ConvexError` carries for a person, or `null` for any other shape. */
function wordsOf(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  const { code, reason, message } = data as { code?: unknown; reason?: unknown; message?: unknown };
  if (typeof code !== "string") return null;
  if (typeof reason === "string") return reason;
  return typeof message === "string" ? message : null;
}

/** The sentence `error` may be answered with, cleaned and capped, or `null`. */
export function ownSentenceOf(error: unknown): string | null {
  if (!(error instanceof ConvexError)) return null;
  const raw = wordsOf(error.data);
  if (raw === null || STACK_LINE.test(raw)) return null;
  // Line breaks become spaces first, so stripping them does not join two words.
  const text = stripInvisible(raw.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")).trim();
  if (!text || MACHINE_CODE.test(text) || ONE_TOKEN.test(text)) return null;
  if (NOT_OURS.some((shape) => shape.test(text))) return null;
  // The cut must not leave half of a surrogate pair behind.
  return text.slice(0, MAX_REFUSAL_CHARS).replace(/[\uD800-\uDBFF]$/, "");
}
