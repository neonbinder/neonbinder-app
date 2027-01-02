/**
 * NEO-681 — the Set Up wizard (`/catalog/set-builder/set-up?set=…`), driven the way an admin drives
 * it: the "Set up this set" door on a brand-new set's own row, one footer ("Wizard actions") whose
 * primary button walks the steps, and the Build step's ledger ("Build results").
 *
 * `buildTwoTidyRowsInSetUp` is the fixture a ledger-level spec needs and no step-by-step spec
 * reaches: a hand-made set whose Build ends with TWO built rows waiting on Tidy Up, the Base and
 * an insert that the "Reconcile inserts" step kept from the pasted checklist's second section.
 *
 * Every wait is 7 s (R5): the set has no marketplace id, so nothing is fetched, and each step and
 * each row's build is our own work.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import type { FlowEnv } from "./env";
import {
  columnOption,
  columnSelection,
  customSport,
  drillToCustom,
  drillToCustomSet,
  selectOrCreate,
} from "./set-builder";
import { setChecklistPanel } from "./published-checklist";

/** A step's own heading (an h2; the shell focuses it as the step opens). */
export function setUpStepHeading(page: Page, name: string): Locator {
  return page.getByRole("heading", { name, exact: true, level: 2 });
}

/** The wizard's one footer. */
export function setUpFooter(page: Page): Locator {
  return page.getByRole("group", { name: "Wizard actions" });
}

/** The footer's primary button by its words ("Next", "Save 1 set", "Build it", "Done"). */
export function setUpNext(page: Page, name = "Next"): Locator {
  return setUpFooter(page).getByRole("button", { name, exact: true });
}

/** Press the footer's `name` once it is usable (a held one is `aria-disabled`). */
async function pressNext(page: Page, name = "Next"): Promise<void> {
  const next = setUpNext(page, name);
  await expect(next, `"${name}" is usable`).not.toHaveAttribute("aria-disabled", "true");
  await next.click();
}

/**
 * Open the embedded Reconcile step's Ready section (NEO-716). At every width it starts folded,
 * behind a button inside the "Ready (N)" heading, named the same, whose `aria-expanded` is false;
 * its filter, set-name boxes and attach buttons sit inside. The toggle is required: a wizard Ready
 * with no toggle is a regression, never a no-op. Safe to call twice.
 */
export async function expandReady(scope: Page | Locator): Promise<void> {
  const heading = scope.getByRole("heading", { name: /^Ready \(/ });
  await expect(heading, "the Ready section").toBeVisible();
  const toggle = heading.getByRole("button", { name: /^Ready \(/ });
  await expect(toggle, "the Ready section's fold toggle").toHaveCount(1);
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

/**
 * A Reconcile step whose only source is the checklist opens with its lists already kept (NEO-1108):
 * `Ready (N)` counts exactly `lists`, and, unfolded, each holds its name box, with no "Make its own
 * set" left for its section in Pending. Only the lists of the step's own kind start kept, and only
 * while no saved row of the step has a checklist link. EXIT: Ready is open, nothing is saved.
 */
export async function expectKeptLists(
  scope: Page | Locator,
  lists: readonly { section: string; name: string }[],
): Promise<void> {
  await expect(
    scope.getByRole("heading", { name: `Ready (${lists.length})`, exact: true, level: 3 }),
    "the checklist's lists open kept, in Ready",
  ).toBeVisible();
  await expandReady(scope);
  for (const { section, name } of lists) {
    await expect(scope.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toHaveValue(name);
    await expect(
      scope.getByRole("button", { name: `Make its own set from checklist section: ${section}`, exact: true }),
    ).toHaveCount(0);
  }
}

/** The Build step's ledger. */
export function buildResults(page: Page): Locator {
  return page.getByRole("list", { name: "Build results" });
}

/** A built row's "Tidy Up for <row>" (the ledger's own row action). */
export function tidyUpRowButton(page: Page, row: string): Locator {
  return page.getByRole("button", { name: `Tidy Up for ${row}`, exact: true });
}

/** One checklist line in the published line format: `<number> <player>[ - <team>]`. */
export interface PastedCard {
  number: string;
  player: string;
  /**
   * The line's team part (NEO-811: a team already on file, so the build links it). Omitted: NO
   * team part, a blank team (no claim).
   */
  team?: string;
}

/**
 * Make a hand-made set and walk the Set Up wizard to its Build step, where two rows end waiting
 * on Tidy Up.
 *
 * The set: `<set>` under `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet, R9), with
 * an empty `Insert` type, then a `Base` type (one Base, no cards: the door shows). No marketplace
 * id anywhere beneath it. The checklist is pasted on the Checklist step: `BASE CARDS` with `base`,
 * then `insert.section` with `insert.cards`, each line naming a player and, only where the caller
 * gives one, a team (`<number> <player> - <team>`). A player nobody has (the caller mints them) in
 * a sport with no lookup, with no team part, makes a card pink on two counts (an unknown player, no
 * team); a line naming a player and a team the caller made first links both at the build (the
 * caller's own fixture decides what that card reads). The build asks nothing first. Map Base, reached by
 * Next, saves its lone pre-pick `BASE CARDS` itself and goes on (NEO-724); "Reconcile inserts" opens
 * with the insert section already kept as its own set (NEO-1108; the insert
 * `insert.name`, the product's Title Case of the section) and saves it; Group Parallels and Attributes go on
 * unchanged; Build it builds both rows (one checklist job at a time).
 *
 * Contract: ENTRY signed in, the Set Builder ready. EXIT on the Build step; "Tidy Up for Base" and
 * "Tidy Up for <insert.name>" are visible (both rows built, both with cards to tidy: a row is
 * waiting on Tidy Up only while one of its cards is pink, so each row needs at least one pink
 * line). Nothing is deleted: the set, its rows, its cards and its run are this attempt's alone.
 */
export async function buildTwoTidyRowsInSetUp(
  page: Page,
  env: FlowEnv,
  {
    set,
    base,
    insert,
  }: {
    set: string;
    base: readonly PastedCard[];
    insert: { section: string; name: string; cards: readonly PastedCard[] };
  },
): Promise<void> {
  // ══ The set: an empty Insert type, then the Base (R9) ══
  await drillToCustomSet(page, env, { set, variantType: "Insert" });
  await drillToCustom(page, { sport: customSport(env), year: "2026", manufacturer: "Topps", set });
  await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
  await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
  // The door is on the set's own row, not on its Base.
  await page.goBack();
  await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
  await page.getByRole("link", { name: "Set up this set", exact: true }).click();

  // ══ Checklist: pasted, two sections ══
  await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
  const line = (c: PastedCard) => (c.team === undefined ? `${c.number} ${c.player}` : `${c.number} ${c.player} - ${c.team}`);
  const text = [
    "BASE CARDS",
    ...base.map(line),
    insert.section,
    ...insert.cards.map(line),
    "",
  ].join("\n");
  await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
  const preview = page.getByRole("dialog", { name: "Checklist preview" });
  await preview.getByRole("textbox", { name: "Paste the set's checklist" }).fill(text);
  const cards = base.length + insert.cards.length;
  await expect(preview.getByText("2 sections", { exact: true })).toBeVisible();
  await expect(preview.getByText(`${cards} cards`, { exact: true })).toBeVisible();
  await preview.getByRole("button", { name: "Save checklist" }).click();
  await expect(preview).toBeHidden();
  await pressNext(page);

  // ══ Fetch: nothing to ask (no marketplace id), so no fetch line and the rail leaves it unchecked ══
  await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
  await pressNext(page);

  // ══ Map Base saves itself (NEO-724): reached by Next, unmapped, with one pre-pick (the checklist's
  // BASE CARDS; neither marketplace offers a set), it links that pick and goes on with no press. The
  // empty Insert type leaves Reconcile inserts unchecked, so that is where it lands. ══
  await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);

  // ══ Reconcile inserts: the second section opens kept as its own insert (NEO-1108) ══
  await expectKeptLists(page, [insert]);
  await pressNext(page, "Save 1 set");

  // ══ Group Parallels (one insert, nothing to group), then Attributes, unchanged ══
  await expect(page.getByRole("heading", { name: "Group Parallels" }).first()).toBeVisible();
  await pressNext(page);
  await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
  await pressNext(page, "Build it");

  // ══ Build: the Base, then the insert (one checklist job at a time), each ending on Tidy Up ══
  await expect(setUpStepHeading(page, "Build")).toBeVisible();
  await expect(tidyUpRowButton(page, "Base")).toBeVisible();
  await expect(tidyUpRowButton(page, insert.name)).toBeVisible();
}
