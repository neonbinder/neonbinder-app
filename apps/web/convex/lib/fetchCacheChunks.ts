/**
 * NEO-681 — cutting a cached answer's JSON text into chunk slices, and putting
 * it back. Pure; limits come from `fetchCacheKey.ts`.
 *
 * A slice is at most `CHUNK_CHARS` UTF-16 units and is never cut between a high
 * and a low surrogate (a lone surrogate is not a valid Convex string, and would
 * not round-trip). Joining is plain concatenation in `seq` order.
 */

import { CHUNK_CHARS, MAX_ENTRY_CHUNKS } from "./fetchCacheKey";

/** True when `code` is a UTF-16 high (leading) surrogate. */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * The JSON text as slices of at most `chunkChars` units each, never splitting a
 * surrogate pair. An empty text is one empty slice's worth of nothing: `[]`.
 */
export function splitIntoChunks(text: string, chunkChars: number = CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(at + chunkChars, text.length);
    // Cutting here would leave a high surrogate at the end of this slice.
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    // A slice size under 2 cannot hold a pair: take the pair whole.
    if (end <= at) end = Math.min(at + 2, text.length);
    chunks.push(text.slice(at, end));
    at = end;
  }
  return chunks;
}

/** Would this many chunks be kept? Over `MAX_ENTRY_CHUNKS` the answer is used live, not stored. */
export function fitsEntryCap(chunkCount: number): boolean {
  return chunkCount <= MAX_ENTRY_CHUNKS;
}

/** The slices, in `seq` order, as the text they were cut from. */
export function joinChunks(chunks: readonly string[]): string {
  return chunks.join("");
}
