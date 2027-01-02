/**
 * NEO-742 — the pure half of `adapters/marketplaceNames`: how one free-text
 * value is cut into the several players it names, with no import beyond the
 * two pure `lib/` helpers it cleanses and bounds with.
 *
 * It lives apart so the listing generator (`features/generateListing`) can
 * split a card name into its people without importing the adapter module,
 * whose team-cap import reaches `features/cardAttention` -> `listingInputs`
 * -> `generateListing` again (an import cycle). `adapters/marketplaceNames`
 * re-exports everything here, so no other caller changes; the rules and the
 * reasons for them are written there.
 */

import { cleanseExternalName, cleanseSavedName } from "../../lib/entities/cleanse-name";
import { MAX_PLAYER_NAME_LENGTH } from "../../lib/players/name-limits";

/**
 * NEO-220 — the hard cap on how many players one card can be LINKED to.
 *
 * Deliberately much wider than `MAX_CARD_TEAMS`: a card is never printed for
 * more than a handful of teams, but a League Leaders / rookie-combo / team
 * checklist card legitimately names well past eight players. 20 is a sanity
 * bound on a picker, not a marketplace rule: it sits comfortably above the
 * widest real multi-player card while still being a hard bound, and it is the
 * SAME number `selectorOptions.MAX_PENDING_PLAYER_NAMES` already uses for the
 * typed-name shape of the same field, so the two spellings of "the players on
 * this card" cannot accept different amounts.
 *
 * Enforced server-side by BOTH writers of the field (`selectorOptions.addCustomCard`
 * and `selectorOptions.updateCard`) through the one shared
 * `resolvePlayerIdsForWrite` (NEO-246). Defined here (NEO-742) and re-exported
 * by `features/cardAttention`, where every other caller still imports it.
 */
export const MAX_CARD_PLAYERS = 20;

/** Player values: comma, slash or pipe. No NB player name contains one. */
export const PLAYER_NAME_SEPARATOR = /[,/|]/;

/**
 * A part that is only a generational suffix: "Jr", "jr.", "III", "iv.". No
 * surrounding whitespace — callers test a trimmed value. Exported so the
 * NEO-333 stored-data report flags exactly what this splitter re-attaches.
 */
export const GENERATIONAL_SUFFIX_ONLY = /^(?:jr|sr|ii|iii|iv)\.?$/i;

/** What a split produced, plus whether anything was dropped or refused. */
export type SplitMarketplaceNames = {
  names: string[];
  /**
   * `true` when this value carried text NB could not represent (an
   * over-length name, or more names than `limit`). A flag only, never the
   * text: see `boundParsedNames`.
   */
  unrepresentable: boolean;
};

/**
 * NEO-246/NEO-251 — bound what a parser is allowed to emit for one card.
 *
 * A free-text marketplace field is split into a list, so the list's length is
 * a property of a marketplace page, not of anything NB controls: a row
 * carrying a checklist blob in the player field, or an upstream change to how
 * that field is punctuated, turns one string into an arbitrary list.
 * `assertCardBatchWithinLimits` refuses such a card at the commit boundary —
 * which is the right answer for a payload a client hands us, but a poor one
 * for a real upstream row, because it fails the operator's whole sync over a
 * page NB merely read. So the bound is closed at the parse too, and the
 * boundary becomes the backstop it was meant to be rather than the only guard.
 *
 * Derived from the shared constants rather than respelled, the same way the
 * SportLots parser does it (`SL_MAX_SUBJECTS = Math.min(4, MAX_CARD_PLAYERS)`,
 * `SL_MAX_SUBJECT_LENGTH = MAX_PLAYER_NAME_LENGTH`), so this can never emit a
 * list the DB side refuses.
 *
 * ## Over-cap is a REFUSED roster, not a trimmed one
 *
 * The count cap returns `[]`. It does not keep the first N. A field holding
 * more names than a card can carry is not a long roster — it is a field whose
 * meaning NB has misread, almost always a checklist blob or a punctuation
 * change upstream. Keeping the first 20 of 27 mints a plausible-looking roster
 * out of one, and a wrong roster that looks right is worse than no roster at
 * all: nothing downstream can tell it from a real one, and it would be
 * committed, listed and read back as fact. This is the same rule
 * `startCandidateBatch` states for the pairing conflict — "refused, never
 * trimmed: a truncated roster is a wrong roster that looks right" — and the
 * two must not disagree about the same field.
 *
 * The card itself still survives; only its roster is dropped, so it lands as
 * `Card #<n>` with no players, exactly as a BSC row with an empty player field
 * always has. The entity-review wizard already handles a card with no names.
 *
 * ## An over-length name is a DROP, and that argument is different
 *
 * A single name past `MAX_PLAYER_NAME_LENGTH` says nothing about its
 * neighbours — "Mike Trout" is still Mike Trout — so the row keeps what is
 * sound. It is dropped rather than truncated because a truncated name is a
 * person who does not exist and would reach `players.findOrCreate` looking
 * exactly like a real one.
 *
 * ## Nothing is silent
 *
 * Either outcome sets `unrepresentable`, which `fetchBscChecklist` counts and
 * reports in its `message`. A COUNT only: the dropped names are the very text
 * NB could not make sense of, and echoing marketplace text into an operator
 * message is what the no-echo rule in `assertCardBatchWithinLimits` exists to
 * prevent.
 */
export function boundParsedNames(
  names: string[],
  limit: number,
): SplitMarketplaceNames {
  const kept = names.filter((n) => n.length <= MAX_PLAYER_NAME_LENGTH);
  // Over the count cap: the whole list is refused, because the field's meaning
  // is in doubt rather than merely its tail.
  if (kept.length > limit) return { names: [], unrepresentable: true };
  // Under it: what survived the length filter stands, and a name having been
  // dropped is still reported.
  return { names: kept, unrepresentable: kept.length !== names.length };
}

/**
 * Split one marketplace value into names on `separator`, re-attach
 * generational suffixes, dedupe case-insensitively and bound the result to
 * `limit`. See the module header for the rules and why players and teams use
 * different separators; prefer the two named wrappers below.
 */
export function splitMarketplaceNames(
  raw: string,
  limit: number,
  separator: RegExp,
  cleanse: (part: string) => string = cleanseExternalName,
): SplitMarketplaceNames {
  // Each part is cleansed: invisible junk would otherwise make "Mike Trout\u200B"
  // and "Mike Trout" two names that read the same (trim does not remove
  // U+200B), a part of nothing but a zero-width space would survive the empty
  // check, and BSC's "Wilmer R\ios" would be stored with its backslash.
  const parts = raw
    .split(separator)
    .map((part) => cleanse(part))
    .filter(Boolean);

  const joined: string[] = [];
  for (const part of parts) {
    if (GENERATIONAL_SUFFIX_ONLY.test(part)) {
      // A suffix with nothing before it names nobody: dropped.
      if (joined.length === 0) continue;
      const previous = joined[joined.length - 1];
      // A name carries one generational suffix. "Ken Griffey Jr, Jr." is the
      // suffix written twice, not "Ken Griffey Jr Jr.": the first one stands.
      const lastToken = previous.slice(previous.lastIndexOf(" ") + 1);
      if (previous.includes(" ") && GENERATIONAL_SUFFIX_ONLY.test(lastToken)) {
        continue;
      }
      joined[joined.length - 1] = `${previous} ${part}`;
      continue;
    }
    joined.push(part);
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const name of joined) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(name);
  }

  return boundParsedNames(unique, limit);
}

/** A player value: split on `,`, `/` and `|`, bounded by `MAX_CARD_PLAYERS`. */
export function splitMarketplacePlayerNames(raw: string): SplitMarketplaceNames {
  return splitMarketplaceNames(raw, MAX_CARD_PLAYERS, PLAYER_NAME_SEPARATOR);
}

/**
 * NEO-1109: the same split for a name already saved on a card, whose spelling is
 * read as it stands (`cleanseSavedName`): the title, and the old side of a
 * spelling fix. Never for a name coming in from outside.
 */
export function splitSavedPlayerNames(raw: string): SplitMarketplaceNames {
  return splitMarketplaceNames(raw, MAX_CARD_PLAYERS, PLAYER_NAME_SEPARATOR, cleanseSavedName);
}
