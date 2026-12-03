/**
 * NEO-720 — the engine's refusal copy and codes. Env-free. Every sentence is
 * read by a collector or the crew; the codes let a client tell a refusal
 * from a crash without matching words.
 */

import { MAX_COLLECTOR_THREAD_MESSAGES, MAX_REQUEST_BODY, MAX_REQUEST_GROUP } from "./limits";

export const REQUEST_ERRORS = {
  notFound: "REQUEST_NOT_FOUND",
  invalid: "REQUEST_INVALID",
  limit: "REQUEST_LIMIT",
  /** The hourly cap: a different refusal from a full thread, so the UI can say "try later". */
  slowDown: "REQUEST_SLOW_DOWN",
  /** A legacy request id the backfill has not moved yet. */
  moving: "REQUEST_MOVING",
} as const;

export const REQUEST_COPY = {
  notYours: "That request isn't one of yours.",
  gone: "That request is gone. The collector may have withdrawn it.",
  bodyTooLong: `Keep it under ${MAX_REQUEST_BODY.toLocaleString("en-US")} characters.`,
  bodyEmpty: "Write a message first.",
  slowDown: "Whoa, slow down. Our crew's reading. Try again in a bit.",
  threadFull: `This thread is full (${MAX_COLLECTOR_THREAD_MESSAGES} messages from you). Open a new request to add more.`,
  alreadyClosed: "That request is closed already.",
  notClosable: "That kind of request is decided in its own review, not closed from the thread.",
  wrongResolution: "That request can't be closed that way.",
  noteRequired: "Add a note saying why. The collector reads it.",
  groupTooBig: `More than ${MAX_REQUEST_GROUP} collectors reported this set, which is more than one close can settle.`,
  moving: "That request is being moved. Try again in a minute.",
} as const;
