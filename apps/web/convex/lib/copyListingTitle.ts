/**
 * NEO-979 — the listing title of ONE distinct copy (`lib/distinctCopies`).
 *
 * The card's stored title names the checklist row, so two copies of it would
 * list under the same title. A copy's own title is that title with
 *
 *   - its serial number in place of the print run ("/50" reads "12/50"), and
 *   - the owner's own words for it at the end (`collectionCopies.listingLabel`,
 *     "FOX silver dress").
 *
 * When that is over the platform's limit the words that say least about the card
 * go first: the sport at the end ("Non Sport"), then "NNO". Nothing else is ever
 * cut (NEO-535): a title still too long is returned as it is, and the platform's
 * own length check holds the copy back. A copy with neither a serial number nor
 * a label keeps the card's title exactly.
 *
 * Pure and env-free.
 */
import { copySerialText } from "./stickerCaption";

/** Longest `collectionCopies.listingLabel`. */
export const MAX_LISTING_LABEL_CHARS = 40;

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
  /** The platform's title limit. */
  max: number;
}): string {
  const base = input.title.trim();
  const raw = input.copy.serialNumber?.trim();
  const label = input.copy.listingLabel?.trim();
  if (!raw && !label) return base;
  const serial = raw ? (copySerialText(raw, input.printRun) ?? raw) : undefined;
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
  let stem = base;
  let title = compose(stem);
  if (title.length > input.max) {
    stem = withoutSport(stem, input.sport);
    title = compose(stem);
  }
  if (title.length > input.max) {
    stem = stem.split(" ").filter((word) => word !== "NNO").join(" ");
    title = compose(stem);
  }
  return title.length <= input.max ? title : compose(base);
}

/** The card's description with what sets this copy apart on its own line. */
export function copyListingDescription(description: string | undefined, copy: CopyTitleFacts): string | undefined {
  const label = copy.listingLabel?.trim();
  const own = description?.trim();
  return label && own ? `${label}\n\n${own}` : description;
}

/**
 * The title of every distinct copy's listing, and the ones (`shared`) whose
 * title another copy of the same card already has. The first keeps it: a
 * listing that is live, else the first given (oldest). The others wait for
 * words of their own.
 */
export function copyListingTitles<T extends { sku: string; cardId: string; copy?: CopyTitleFacts }>(input: {
  targets: readonly T[];
  isLive: (target: T) => boolean;
  cardOf: (cardId: string) => { listingTitle: string; facts: { printRun?: number; sport?: string } } | undefined;
  max: number;
}): { titles: Map<string, string>; shared: Set<string> } {
  const titles = new Map<string, string>();
  const shared = new Set<string>();
  const taken = new Set<string>();
  for (const t of [...input.targets].sort((a, b) => Number(input.isLive(b)) - Number(input.isLive(a)))) {
    const card = input.cardOf(t.cardId);
    if (!t.copy || !card) continue;
    const title = copyListingTitle({
      title: card.listingTitle,
      ...(card.facts.printRun !== undefined ? { printRun: card.facts.printRun } : {}),
      ...(card.facts.sport !== undefined ? { sport: card.facts.sport } : {}),
      copy: t.copy,
      max: input.max,
    });
    titles.set(t.sku, title);
    const key = `${t.cardId}|${title.toLowerCase()}`;
    if (taken.has(key)) shared.add(t.sku);
    taken.add(key);
  }
  return { titles, shared };
}
