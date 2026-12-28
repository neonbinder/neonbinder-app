/**
 * NEO-979 — the listing title of ONE distinct copy (`lib/distinctCopies`).
 *
 * The card's stored title names the checklist row, so two copies of it would
 * list under the same title. A copy's own title is that title with
 *
 *   - its serial number in place of the print run ("/50" reads "12/50"), only
 *     when the card has another listing to be told apart from, and only when
 *     the free text reads as this card's serial (`copySerialText`), and
 *   - the owner's own words for it at the end (`collectionCopies.listingLabel`,
 *     "FOX silver dress").
 *
 * A copy's own title never says "NNO" or "#NNO" as a whole word, in any case,
 * whatever its length (NEO-986, NEO-1075). When it is still over the platform's limit, the sport at the
 * end ("Non Sport") goes too. Nothing else is ever cut (NEO-535): a title with a
 * label that is still too long is returned with the sport on, and the platform's
 * own length check holds the copy back. With no label, a serial number that does
 * not fit is left off and the card's title is returned exactly. The label itself
 * is never altered. A copy that gets neither a serial number nor a label keeps
 * the card's title exactly.
 *
 * Pure and env-free.
 */
import { saysNoNumber } from "../../lib/cards/card-number";
import { copySerialText } from "./stickerCaption";

/** Longest `collectionCopies.listingLabel`. */
export const MAX_LISTING_LABEL_CHARS = 40;

/** Characters that don't show (control, format, lone surrogate, line and paragraph breaks). */
export const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const EVERY_HIDDEN_CHAR = new RegExp(HIDDEN_CHARS.source, "gu");

export interface CopyTitleFacts {
  serialNumber?: string;
  listingLabel?: string;
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** `title` without the sport it ends with, however that is hyphenated. */
function withoutSport(title: string, sport: string | undefined): string {
  const wanted = plain(sport ?? "");
  if (!wanted) return title;
  const words = title.split(" ");
  for (let n = 1; n <= 3 && n < words.length; n += 1) {
    if (plain(words.slice(-n).join("")) === wanted) return words.slice(0, -n).join(" ");
  }
  return title;
}

export function copyListingTitle(input: {
  /** The card's stored listing title. */
  title: string;
  printRun?: number;
  sport?: string;
  copy: CopyTitleFacts;
  /** The card has another listing in the same sync, so the serial is said. */
  hasOtherListing: boolean;
  /** The platform's title limit. */
  max: number;
}): string {
  const base = input.title.trim();
  const serial = input.hasOtherListing
    ? copySerialText(input.copy.serialNumber?.replace(EVERY_HIDDEN_CHAR, ""), input.printRun)
    : undefined;
  const label = input.copy.listingLabel?.trim();
  if (serial === undefined && !label) return base;
  const token = input.printRun ? `/${input.printRun}` : null;
  const compose = (stem: string): string => {
    const words = stem.split(" ");
    const at = token === null ? -1 : words.lastIndexOf(token);
    if (serial !== undefined) {
      if (at >= 0) words[at] = serial;
      else words.push(serial);
    }
    return [...words, ...(label ? [label] : [])].join(" ");
  };
  // A copy's own title never says "NNO", whatever its length. Only the card's words are
  // filtered: the owner's label is added after and is never altered.
  const stem = base.split(" ").filter((word) => !saysNoNumber(word)).join(" ");
  let title = compose(stem);
  // Over the limit, the sport at the end goes. Nothing else is cut.
  if (title.length > input.max) title = compose(withoutSport(stem, input.sport));
  if (title.length <= input.max) return title;
  // Only the serial NB added is too much: the stored title goes up as it is. Words the owner
  // typed are never dropped, so a title with them is returned over the limit (sport kept,
  // still no "NNO") and held.
  return label ? compose(stem) : base;
}

/**
 * The title of every distinct copy's listing, and the ones (`shared`) whose
 * title another copy of the same card already has. The first keeps it: a
 * listing that is live, else the first given (oldest). The others wait for
 * words of their own. A live listing is never `shared`: it stays up as it is.
 */
export function copyListingTitles<T extends { sku: string; cardId: string; copy?: CopyTitleFacts }>(input: {
  targets: readonly T[];
  /** Every listing of this sync, held ones too: what says a card has another. */
  scope: ReadonlyArray<{ cardId: string }>;
  isLive: (target: T) => boolean;
  cardOf: (cardId: string) => { listingTitle: string; facts: { printRun?: number; sport?: string } } | undefined;
  max: number;
}): { titles: Map<string, string>; shared: Set<string> } {
  const titles = new Map<string, string>();
  const shared = new Set<string>();
  const taken = new Set<string>();
  const listings = new Map<string, number>();
  for (const t of input.scope) listings.set(t.cardId, (listings.get(t.cardId) ?? 0) + 1);
  for (const t of [...input.targets].sort((a, b) => Number(input.isLive(b)) - Number(input.isLive(a)))) {
    const card = input.cardOf(t.cardId);
    if (!t.copy || !card) continue;
    const title = copyListingTitle({
      title: card.listingTitle,
      ...(card.facts.printRun !== undefined ? { printRun: card.facts.printRun } : {}),
      ...(card.facts.sport !== undefined ? { sport: card.facts.sport } : {}),
      copy: t.copy,
      hasOtherListing: (listings.get(t.cardId) ?? 0) > 1,
      max: input.max,
    });
    titles.set(t.sku, title);
    const key = `${t.cardId}|${title.toLowerCase()}`;
    if (taken.has(key) && !input.isLive(t)) shared.add(t.sku);
    taken.add(key);
  }
  return { titles, shared };
}
