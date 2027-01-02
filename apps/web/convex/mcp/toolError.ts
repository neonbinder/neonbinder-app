/**
 * What a failed tool call tells the model (NEO-1188). A security boundary on a
 * public endpoint: ONLY a sentence NeonBinder wrote may reach the caller.
 *
 * That sentence is a `ConvexError`'s `data`, which is also the one thing
 * production does not redact: the string itself, or the `reason` / `message`
 * string of an object that carries a `code`. Nothing else of the error is ever
 * sent. A plain `Error`'s message, a machine code, a URL, a request id, a stack
 * or text wrapped round another error becomes one of the fixed sentences below,
 * and so does any shape this file does not know.
 *
 * `error.message` is read only to CHOOSE a fixed sentence (too large, timed
 * out). It is never part of one.
 */

import { ConvexError } from "convex/values";
import { stripControlChars } from "./sanitize";

/** How a failed call ended, for the audit log line. A fixed list: never text or inputs. */
export type ToolFailureReason =
  | "refused"
  | "too_large"
  | "timed_out"
  | "not_admin"
  | "no_session"
  | "failed";

export type ToolFailure = { reason: ToolFailureReason; text: string };

export const TOOL_FAILED_TEXT =
  "NeonBinder could not run this tool. Try again, and tell the admin if it keeps happening.";
export const TOO_LARGE_TEXT =
  "That answer is too large to send. Ask for less: one row, must-fix only, or a smaller limit.";
export const TIMED_OUT_TEXT = "That took too long and was stopped. Ask for less, or try again.";
export const NOT_ADMIN_TEXT = "This account isn't a NeonBinder admin.";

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

const TIMED_OUT = /timed out|took too long|maximum duration/i;

/** Convex's own read and answer limits: asking for less is what helps. */
const TOO_LARGE =
  /too many (bytes|documents) (read|scanned)|too many reads in a single|scanned too many documents|return(ed)? value\b.{0,60}too large|array length is too long/i;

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
function refusalOf(error: unknown): string | null {
  if (!(error instanceof ConvexError)) return null;
  const raw = wordsOf(error.data);
  if (raw === null || STACK_LINE.test(raw)) return null;
  // Line breaks become spaces first, so stripping them does not join two words.
  const text = stripControlChars(raw.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")).trim();
  if (!text || MACHINE_CODE.test(text) || ONE_TOKEN.test(text)) return null;
  if (NOT_OURS.some((shape) => shape.test(text))) return null;
  // The cut must not leave half of a surrogate pair behind.
  return text.slice(0, MAX_REFUSAL_CHARS).replace(/[\uD800-\uDBFF]$/, "");
}

/** What `error` says about itself, only ever used to choose a fixed sentence. */
function clueOf(error: unknown): string {
  if (error === null || typeof error !== "object") return "";
  const { name, message, data } = error as { name?: unknown; message?: unknown; data?: unknown };
  return [name, message, data].filter((part) => typeof part === "string").join("\n");
}

/** The refusal NB wrote, or the fixed sentence for what went wrong. */
export function classifyToolError(error: unknown): ToolFailure {
  const refusal = refusalOf(error);
  if (refusal !== null) return { reason: "refused", text: refusal };
  const clue = clueOf(error);
  // Timed out first: "timed out performing too many system operations" is both.
  if (TIMED_OUT.test(clue) || /TimeoutError/.test(clue)) {
    return { reason: "timed_out", text: TIMED_OUT_TEXT };
  }
  if (TOO_LARGE.test(clue)) return { reason: "too_large", text: TOO_LARGE_TEXT };
  return { reason: "failed", text: TOOL_FAILED_TEXT };
}

/**
 * `classifyToolError`, plus the two answers only the caller's session can give:
 * there is none, or its owner is not an admin (`requireAdmin` throws a plain
 * `Error`, which production redacts, so an unexplained failure asks).
 */
export async function toolFailure(
  error: unknown,
  session: {
    /** No Convex session could be opened for this call. */
    missing: boolean;
    /** Asks whether the caller is an admin; absent when the call never reached Convex. */
    isAdmin?: () => Promise<boolean>;
  },
): Promise<ToolFailure> {
  if (session.missing) return { reason: "no_session", text: TOOL_FAILED_TEXT };
  const failure = classifyToolError(error);
  if (failure.reason !== "failed" || !session.isAdmin) return failure;
  try {
    if ((await session.isAdmin()) === false) return { reason: "not_admin", text: NOT_ADMIN_TEXT };
  } catch {
    // the probe only words the answer; a failed probe leaves it as it was
  }
  return failure;
}
