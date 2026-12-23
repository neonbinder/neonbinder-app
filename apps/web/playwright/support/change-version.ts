/**
 * NEO-946: Change version, the card drawer's dialog that files a saved copy
 * under another version of its set. Used by `collection/change-version-*` (the
 * real collection) and `home/demo-change-version` (the logged-out demo).
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { addCardViaForm, escapeRe } from "./cards";
import { TOPPS_CHROME_2024, confirmRemoved, type CollectorSet } from "./collection";
import type { FlowEnv } from "./env";
import { drillToCustom, selectOrCreate } from "./set-builder";

/** One card of a 2024 set as the collection names it. */
export interface VersionCard {
  /** The set's own name ("Topps Chrome"). */
  set: string;
  /** The insert it is in, said as part of the set's name. */
  insert?: string;
  number: string;
  /** Who is linked to it; a hand-made card has nobody and reads as its number. */
  player?: string;
  /** The parallel it is, said last. */
  parallel?: string;
}

/**
 * How the collection names a card: "2024 Topps Chrome #12 First Last, Team",
 * "2024 Topps Chrome Future Stars #FS-12 ...", "2024 <set> #7, <parallel>". A card's
 * name opens its parallels' names too, so without a parallel the pattern allows only
 * what a Base card adds (its team, then "have" or the box it is in).
 */
export function versionCardName({ set, insert, number, player, parallel }: VersionCard): RegExp {
  const card = `^2024 ${escapeRe(set)}${insert ? ` ${escapeRe(insert)}` : ""} #${escapeRe(number)}${player ? ` ${escapeRe(player)}` : ""}`;
  if (parallel) return new RegExp(`${card}, (?:.*, )?${escapeRe(parallel)}(?:,|$)`);
  return new RegExp(`${card}${player ? "(?:, [^,]+)?" : ""}(?:, (?:have|in)\\b.*)?$`);
}

/** The two versions of one card in a hand-made set of this attempt's own. */
export interface TwoVersionSet {
  /** The parallel's name, as the dialog's Version field lists it. */
  wave: string;
  base: VersionCard;
  parallel: VersionCard;
  /** What both cards are called on their own checklist ("#7"). */
  short: string;
  /** Where the collector's Checklists find the two checklists. */
  baseChecklist: CollectorSet;
  parallelChecklist: CollectorSet;
}

/**
 * A hand-made 2024 Topps set `cvr<token>`, no marketplace id beneath it: one card, `7`,
 * in Base and again in the parallel `Wave<token>`, under the same card name. A copy of a
 * 2024 Topps Chrome parallel is never made instead: SET-REGISTRY.md forbids it (the
 * base-parallel build reads every collector's copies).
 *
 * Contract: ENTRY signed in, on any page. EXIT the Set Builder is on the Base checklist.
 */
export async function makeTwoVersionSet(page: Page, env: FlowEnv): Promise<TwoVersionSet> {
  const T = env.ATTEMPT_TOKEN;
  const set = `cvr${T}`;
  const wave = `Wave${T}`;
  const number = "7";
  const card = { cardNumber: number, playerName: `Ann Cvr${T}` };
  const where = { sport: "Baseball", year: "2024", manufacturer: "Topps", set };
  await drillToCustom(page, { ...where, variantType: "Parallel", variant: wave });
  await addCardViaForm(page, card);
  await drillToCustom(page, where);
  await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
  await addCardViaForm(page, card);
  const baseChecklist: CollectorSet = { ...TOPPS_CHROME_2024, set };
  return {
    wave,
    base: { set, number },
    parallel: { set, number, parallel: wave },
    short: `#${number}`,
    baseChecklist,
    parallelChecklist: { ...baseChecklist, checklist: { type: "Parallel", name: wave } },
  };
}

/** The card drawer open on `card`. */
export function versionDrawer(page: Page, card: VersionCard): Locator {
  return page.getByRole("dialog", { name: versionCardName(card) });
}

/** The drawer's "Your copies" list of `short` ("#12 First Last"). */
export function copiesOf(drawer: Locator, short: string): Locator {
  return drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
}

/** "Change version" on one saved line; `line` is what the line is ("Raw, Excellent"). */
export function changeVersionButton(drawer: Locator, short: string, line: string): Locator {
  return drawer.getByRole("button", { name: `Change version of ${short}, ${line}`, exact: true });
}

/** The Change version dialog's parts, by the names a collector reads. */
export function changeVersionDialog(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Change version", exact: true });
  const version = dialog.getByRole("combobox", { name: "Version", exact: true });
  const versions = dialog.getByRole("listbox", { name: "Version suggestions", exact: true });
  const picker = dialog.getByRole("group", { name: "Which card is yours?", exact: true });
  return {
    dialog,
    version,
    versions,
    /** The card the copy is filed as now. */
    filedAs: dialog.getByRole("group", { name: "Filed as", exact: true }),
    /** The card it will become; there only once a card is chosen. */
    willBe: dialog.getByRole("group", { name: "Will be filed as", exact: true }),
    /** "Different name!", in the block pinned above Cancel and the confirm; there only when the names differ. */
    warning: dialog.getByText(/^Different name!/),
    /** The cards to pick from, when no one card there has the copy's number. */
    picker,
    search: picker.getByRole("searchbox", { name: "Search for your card", exact: true }),
    cancel: dialog.getByRole("button", { name: "Cancel", exact: true }),
    /** The confirm button before a card is chosen. */
    notReady: dialog.getByRole("button", { name: "Change version", exact: true }),
    /** The confirm button once one is: "Change to Lava #1". */
    confirm: (name: string, number: string) =>
      dialog.getByRole("button", { name: `Change to ${name} #${number}`, exact: true }),
    /** Types `typed` in Version and clicks the one version called `name`. */
    pick: async (typed: string, name: string) => {
      await version.fill(typed);
      // A row's name may go on with its print run and where the copy is filed ("Lava /50", "Base Filed here").
      await versions.getByRole("option", { name: new RegExp(`^${escapeRe(name)}( ?/\\d+)?( ?Filed here)?$`) }).click();
      await expect(versions).toHaveCount(0);
      await expect(version).toHaveValue(name);
    },
  };
}

/** The collection's My Cards shelf: the cards on no set build, each a button named for its card. */
export function shelfCard(page: Page, card: VersionCard): Locator {
  return page.getByRole("list", { name: /^Off the board/ }).getByRole("button", { name: versionCardName(card) });
}

/** Clean up (R7): takes the one line `line` off the open drawer's card, and sees the server say so. */
export async function removeLine(drawer: Locator, short: string, line: string): Promise<void> {
  await drawer.getByRole("button", { name: `Remove ${short}, ${line}`, exact: true }).click();
  await confirmRemoved(drawer, `Removed ${short}, ${line}`);
  await expect(changeVersionButton(drawer, short, line)).toHaveCount(0);
}
