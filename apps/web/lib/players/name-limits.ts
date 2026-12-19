/**
 * NEO-251 — the bound on a single player name, in the one place every side of
 * the wire can read it.
 *
 * It lives in `lib/` rather than in `convex/players.ts` because the number now
 * has three enforcement points and they must not be able to disagree:
 *
 *  1. `convex/players.ts` — the write path, where an over-length name is
 *     refused rather than trimmed (silently storing something other than what
 *     was typed is how a mangled name becomes canonical for every listing
 *     title and spine label downstream).
 *  2. `convex/adapters/sportlots.ts` — the parse path, so an adapter cannot
 *     mint a subject the mutations would reject.
 *  3. `components/SetSelector/CardPairingModal.tsx` — the operator's own
 *     custom-roster field, so they find out while the field is still in front
 *     of them rather than at the end of a 900-card commit.
 *
 * The modal is a browser bundle and `convex/players.ts` pulls in
 * `./_generated/server`, so the constant could not have stayed there and been
 * shared with (3). Same value and same reasoning as
 * `teams.MAX_TEAM_NAME_LENGTH`.
 */
export const MAX_PLAYER_NAME_LENGTH = 120;

/**
 * NEO-254 — how many same-name rows the searches and the "none / one /
 * several" lookups read before they stop counting. (The auto-link paths and,
 * since NEO-865, the Tidy Up pick list read a wider window:
 * `PLAYER_AUTO_LINK_SCAN_LIMIT`.)
 *
 * Not a page size: the server only ever branches on "none / exactly one / more
 * than one", and the third answer is settled by the second row. Reading a
 * bounded window rather than collecting keeps a pathological name — a
 * checklist header that normalizes to something a thousand rows share — from
 * turning a per-name lookup inside a commit into an unbounded read. Eight
 * stays trivially cheap for the lookups that only branch on "several".
 *
 * In `lib/` for the same reason `MAX_PLAYER_NAME_LENGTH` is: the browser
 * bundle must be able to read the number too.
 */
export const PLAYER_AMBIGUITY_SCAN_LIMIT = 8;

/**
 * NEO-873 — how many same-name rows an AUTO-LINK decision reads before it
 * gives up and hands the card to the operator.
 *
 * The 8-row window above is enough to know "several", but an auto-link acts on
 * a `playerId`, and a window that stopped at eight could be missing the one
 * namesake who is the player on the card (the twelfth "Chris Jones"). So every
 * path that links a card to a player on its own (the review gate, the commit
 * prelude, Tidy Up's name resolution, the parallel-checklist build) reads up
 * to this many namesakes and, when there are more, does not try to match.
 *
 * Jason, 2026-12-17: "32 feels reasonable I gotta think if there are more than
 * 32 players with the same name in the same sport that would be an extreme
 * edge case. ... if we hit a case where there are more than 32 then don't try
 * to match and force the user to do it."
 *
 * NEO-865: the Tidy Up pick list ("Which <name> is this?") reads the same
 * window, so the one the operator should pick is on it when auto-linking could
 * see it. A list exactly this long means "at least 32", and the panel has to say
 * so rather than imply the operator has seen everyone. Every other lookup keeps
 * `PLAYER_AMBIGUITY_SCAN_LIMIT`.
 */
export const PLAYER_AUTO_LINK_SCAN_LIMIT = 32;
