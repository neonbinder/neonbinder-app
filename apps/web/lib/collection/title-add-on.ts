/**
 * NEO-979 — the card panel's "Title add-on": what sits under the field while a
 * seller sets one copy of a 1/1 or a serial numbered card apart from the next.
 *
 * The title itself is the sync's own (`convex/lib/copyListingTitle`), composed
 * here with eBay's limit so the panel shows what will list. Buyers see the
 * add-on; the copy's note is private, and only a phrase the seller taps is ever
 * taken from it. Pure and env-free.
 */
import { copyListingTitle, MAX_LISTING_LABEL_CHARS } from "../../convex/lib/copyListingTitle";
import { EBAY_TITLE_MAX } from "../../convex/lib/ebayListing";

/** The most phrases offered from a copy's note. */
export const MAX_TITLE_SUGGESTIONS = 4;

/** The card's facts a copy's title is composed from (`cardListedOn.titleFacts`). */
export interface CardTitleFacts {
  listingTitle: string;
  printRun?: number;
  sport?: string;
}

/** What sets one copy apart, as typed. */
export interface CopyTitleWords {
  serialNumber?: string;
  listingLabel?: string;
}

const oneSpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The title this copy lists under on eBay. `hasOtherListing`: the card has
 * another listing for sale beside this copy's, so a serial number goes in.
 */
export function ebayCopyTitle(facts: CardTitleFacts, copy: CopyTitleWords, hasOtherListing: boolean): string {
  return copyListingTitle({
    title: facts.listingTitle,
    ...(facts.printRun !== undefined ? { printRun: facts.printRun } : {}),
    ...(facts.sport !== undefined ? { sport: facts.sport } : {}),
    copy: {
      serialNumber: copy.serialNumber,
      // As the server stores it.
      listingLabel: copy.listingLabel === undefined ? undefined : oneSpaced(copy.listingLabel),
    },
    hasOtherListing,
    max: EBAY_TITLE_MAX,
  });
}

/**
 * Phrases from this copy's note a seller can tap into the add-on: the note cut
 * at commas, periods and semicolons, without any phrase another copy's note also
 * holds (it sets nothing apart), and only those the title has room for.
 */
export function titleAddOnSuggestions(input: {
  facts: CardTitleFacts;
  serialNumber?: string;
  /** As `ebayCopyTitle`. */
  hasOtherListing: boolean;
  note: string;
  /** The notes of the card's other copies. */
  otherNotes: readonly string[];
}): string[] {
  const others = input.otherNotes.map((note) => oneSpaced(note).toLowerCase());
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of input.note.split(/[,.;]/)) {
    const phrase = oneSpaced(piece);
    const key = phrase.toLowerCase();
    if (!phrase || seen.has(key)) continue;
    seen.add(key);
    if (phrase.length > MAX_LISTING_LABEL_CHARS) continue;
    if (others.some((note) => note.includes(key))) continue;
    const title = ebayCopyTitle(
      input.facts,
      { serialNumber: input.serialNumber, listingLabel: phrase },
      input.hasOtherListing,
    );
    if (title.length > EBAY_TITLE_MAX) continue;
    out.push(phrase);
    if (out.length === MAX_TITLE_SUGGESTIONS) break;
  }
  return out;
}

/** The line under the field when eBay would refuse the title, or another copy has it. Neither blocks a save. */
export const TITLE_TOO_LONG = `Over eBay's ${EBAY_TITLE_MAX} characters.`;
export const TITLE_TAKEN = "Another copy of this card already has this title.";

export interface TitleAddOnView {
  suggestions: string[];
  preview?: { title: string; max: number };
  error?: string;
  /** `false`: the words are fine to save and the line is a note, not a bad entry. */
  invalid?: false;
}

/**
 * Everything under the field for one copy. `facts` absent (still loading, a
 * store with no listing, a copy that does not list by itself): the field alone.
 */
export function titleAddOnView(input: {
  facts: CardTitleFacts | null | undefined;
  copy: CopyTitleWords & { notes: string };
  /**
   * The card's other copies. `listed`: it is for sale (raw, with a condition,
   * in a listed box). `distinct`: it lists by itself, under its own title.
   */
  others: ReadonlyArray<CopyTitleWords & { notes: string; distinct: boolean; listed: boolean }>;
}): TitleAddOnView {
  const { facts, copy, others } = input;
  if (!facts) return { suggestions: [] };
  const hasOtherListing = others.some((o) => o.listed);
  const title = ebayCopyTitle(facts, copy, hasOtherListing);
  const taken = others.some(
    (o) => o.listed && o.distinct && ebayCopyTitle(facts, o, true).toLowerCase() === title.toLowerCase(),
  );
  return {
    suggestions: titleAddOnSuggestions({
      facts,
      serialNumber: copy.serialNumber,
      hasOtherListing,
      note: copy.notes,
      otherNotes: others.map((o) => o.notes),
    }),
    preview: { title, max: EBAY_TITLE_MAX },
    ...(title.length > EBAY_TITLE_MAX
      ? { error: TITLE_TOO_LONG }
      : taken
        ? { error: TITLE_TAKEN, invalid: false as const }
        : {}),
  };
}
