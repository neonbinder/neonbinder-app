/**
 * What a failed tool call tells the model (NEO-1188). A security boundary on a
 * public endpoint: ONLY a sentence NeonBinder wrote may reach the caller.
 *
 * Which sentences are ours is `lib/ownSentence.ts`, shared with `cardEdits`. A
 * plain `Error`'s message, a machine code, a URL, a request id, a stack or text
 * wrapped round another error becomes one of the fixed sentences below, and so
 * does any shape that screen does not know.
 *
 * `error.message` is read only to CHOOSE a fixed sentence (too large, timed
 * out). It is never part of one.
 */

import { MAX_REFUSAL_CHARS, ownSentenceOf } from "../lib/ownSentence";

export { MAX_REFUSAL_CHARS };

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

const TIMED_OUT = /timed out|took too long|maximum duration/i;

/** Convex's own read and answer limits: asking for less is what helps. */
const TOO_LARGE =
  /too many (bytes|documents) (read|scanned)|too many reads in a single|scanned too many documents|return(ed)? value\b.{0,60}too large|array length is too long/i;

/** What `error` says about itself, only ever used to choose a fixed sentence. */
function clueOf(error: unknown): string {
  if (error === null || typeof error !== "object") return "";
  const { name, message, data } = error as { name?: unknown; message?: unknown; data?: unknown };
  return [name, message, data].filter((part) => typeof part === "string").join("\n");
}

/** The refusal NB wrote, or the fixed sentence for what went wrong. */
export function classifyToolError(error: unknown): ToolFailure {
  const refusal = ownSentenceOf(error);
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
