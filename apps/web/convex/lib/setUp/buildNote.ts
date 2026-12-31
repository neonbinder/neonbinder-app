/**
 * NEO-1107 — what a built parallel's row has to say, as sentences.
 *
 * Read once off `buildParallelChecklist`'s answer and kept on the Set Up job
 * (`setUpJobs.note`), so the ledger, the MCP's `set_setup` and any other
 * client show the same words. Two sentences, either or both absent:
 *
 *   check    something a person can act on: marketplace cards the build could
 *            not place, or a parallel no marketplace lists, so it was copied
 *            from its parent without links. The ledger shows this one.
 *   leftOff  parent cards that are not on the parallel: on no list, or left out
 *            because the parent left them out. Not on the ledger (NEO-917,
 *            Jason: "no action an admin can take from it"); `set_setup` has it.
 *
 * Card names are data: they are only ever listed after the sentence's colon,
 * split by semicolons (a name may hold a comma: its variation's, or "Jr."),
 * with their invisible characters stripped (`lib/stripInvisible`). That also
 * drops the half of a surrogate pair a cut name can end on, which a stored
 * string may not hold.
 */

import { stripInvisible } from "../stripInvisible";

/** The longest either sentence may be. */
export const MAX_NOTE_CHARS = 300;

export type BuildNote = { check?: string; leftOff?: string };

type Side = "bsc" | "sportlots";
type CardList = { count: number; cards: readonly string[] };

/**
 * The fields of the build's answer this reads. All optional, so it takes the
 * answer of a build that reports fewer of them.
 */
export type BuildNoteSource = {
  copied?: number;
  notCopied?: number;
  skippedChangedSource?: number;
  sidesFetched?: readonly Side[];
  extraOnMarketplace?: Record<Side, CardList>;
  /** `addNew` only: its cards that couldn't be placed. */
  ties?: Record<Side, CardList>;
  cards?: { leftOff: readonly string[] };
  leftOutOnSource?: CardList;
  /** Every marketplace asked returned nothing: the parent was copied, unlinked. */
  copiedUnlisted?: boolean;
  /** With `copiedUnlisted`: sides the parallel holds ids on that are paused, so were not read. */
  sidesPaused?: readonly Side[];
};

const SITE_NAMES: Record<Side, string> = { bsc: "BuySportsCards", sportlots: "SportLots" };

/** `lead: a; b and 3 more.`, with as many names as fit in `MAX_NOTE_CHARS`. */
function listSentence(lead: string, rawNames: readonly string[], total: number): string {
  const names = rawNames.map(stripInvisible);
  for (let shown = names.length; shown > 0; shown--) {
    const more = total - shown;
    const rest = more > 0 ? ` and ${more} more` : "";
    const text = `${lead}: ${names.slice(0, shown).join("; ")}${rest}.`;
    if (text.length <= MAX_NOTE_CHARS) return text;
  }
  return `${lead}.`;
}

/**
 * No marketplace asked listed a card, so the parent was copied without links.
 * A paused side the parallel holds ids on was not read, and that is said too.
 * No full stop: the Set Builder panel's line runs on from it.
 */
export function copiedUnlistedText(
  result: Pick<BuildNoteSource, "copied" | "sidesFetched" | "sidesPaused">,
): string {
  const sites = (result.sidesFetched ?? []).map((side) => SITE_NAMES[side]);
  const who =
    sites.length === 0
      ? "The marketplaces list"
      : sites.length === 1
        ? `${sites[0]} lists`
        : `${sites.join(" and ")} list`;
  const copied = result.copied ?? 0;
  const what = copied === 0 ? "it was" : copied === 1 ? "1 card was" : `${copied} cards were`;
  const paused = (result.sidesPaused ?? []).map((side) => SITE_NAMES[side]);
  const unchecked =
    paused.length > 0 ? `. ${paused.join(" and ")} is paused and wasn't checked` : "";
  return `${who} no cards for this parallel, so ${what} copied from its parent without marketplace links${unchecked}`;
}

function checkSentence(result: BuildNoteSource): string | undefined {
  if (result.copiedUnlisted) return `${copiedUnlistedText(result)}.`;
  const lists = [result.extraOnMarketplace, result.ties].flatMap((bySide) =>
    bySide ? [bySide.bsc, bySide.sportlots] : [],
  );
  const total = lists.reduce((sum, list) => sum + list.count, 0);
  if (total === 0) return undefined;
  const lead = total === 1 ? "1 marketplace card couldn't be placed" : `${total} marketplace cards couldn't be placed`;
  return listSentence(lead, lists.flatMap((list) => list.cards), total);
}

function leftOffSentence(result: BuildNoteSource): string | undefined {
  const unlistedNames = result.cards?.leftOff ?? [];
  // The names are capped, so the count comes off the totals: `notCopied` less
  // the cards that changed while the build ran.
  const onNoList = Math.max(
    unlistedNames.length,
    (result.notCopied ?? 0) - (result.skippedChangedSource ?? 0),
  );
  const byParent = result.leftOutOnSource?.count ?? 0;
  const total = onNoList + byParent;
  if (total === 0) return undefined;
  const names = [...unlistedNames, ...(result.leftOutOnSource?.cards ?? [])];
  if (byParent === 0) {
    const lead =
      total === 1
        ? "1 card from its parent is on no list for this parallel and was left off"
        : `${total} cards from its parent are on no list for this parallel and were left off`;
    return listSentence(lead, names, total);
  }
  if (onNoList === 0) {
    const lead =
      total === 1
        ? "1 card was left out because its parent left it out"
        : `${total} cards were left out because its parent left them out`;
    return listSentence(lead, names, total);
  }
  return listSentence(
    `${total} cards were left off, ${onNoList} on no list and ${byParent} left out on its parent`,
    names,
    total,
  );
}

/** The build's answer as the two sentences; `{}` when there is nothing to say. */
export function buildNote(result: BuildNoteSource): BuildNote {
  const check = checkSentence(result);
  const leftOff = leftOffSentence(result);
  return { ...(check ? { check } : {}), ...(leftOff ? { leftOff } : {}) };
}
