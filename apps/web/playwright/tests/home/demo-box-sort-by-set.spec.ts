// NEO-765 (R1): a box's "Sort by set" setting, on the public demo's Show box.
// NEO-804: the setting lives in the box's settings (the header's "Box settings"
// dialog, "Show box settings"), no longer on the page. It saves as it is
// flipped and the dialog says so while open; the page's status line sits behind
// the modal, so the dialog closes before it is read. A flip made in the dialog
// carries no Undo (the dialog said it; its scrim hid the page's Undo). Ticking it shows the box's cards in the Pick List's walk order (sport A-Z,
// year newest first, set name; inside a set Base, then parallels, then each
// insert), with a card-size divider naming each set and each variant that has
// cards, dealt over the five rows with each divider's section (the divider run
// and the cards behind it) whole in one row, each divider seen whole (the phone
// is the narrow case); the row pickers and the "Not sorted
// into a row yet" strip go, since nothing is moved by hand while it is on. A
// sorted box's card still opens its drawer. Unticking brings the collector's
// own rows back. Display only: no card's row changes either way.
//
// The Show box's cards (the demo's seed and `final/data/sample`, NEO-759's
// three Sync status dupes included), as the walk orders them: Baseball 2024
// Topps Chrome (the Chrome Rookie Autographs insert only, #RA-JH and #RA-PS),
// 1993 Finest (nine base dupes, then a Refractor #5); Football 2024 Score (two
// #301 parallels, Artist's Proof before Gold Zone by name), 1989 Score (three
// base dupes, one a stack of 2); Hockey 1996-97 Upper Deck (a stack of 3).
// 18 tiles of cards (21 copies) and 9 dividers: 27 tiles, 30 units, 7 sections.
//
// The demo is hard-coded data in the browser's sessionStorage, never Convex,
// so nothing here writes anywhere (R7); the spec still unticks the box at the
// end, leaving the demo as it found it. Public: signed out (R4).
import { openBoxSettings } from "../../support/collection";
import { test, expect, expectAccessible } from "../../support/fixtures";
import type { Locator } from "@playwright/test";

type Tile = { divider: string } | { card: RegExp };

const divider = (label: string): Tile => ({ divider: label });
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The box's parallels: a card's name carries one after the team ("..., Gold Zone /50, ..."). */
const PARALLELS = ["Refractor", "Artist's Proof", "Gold Zone"];
const parallelPart = (names: string[]) => `, (${names.map(escape).join("|")})( /\\d+)?,`;
/**
 * A card tile, by how its button's name begins ("<set> [<insert>] #<number> <player>, ...")
 * and which parallel it is, none for Base: Finest #5 and Score #301 each sit in the box twice.
 */
const card = (prefix: string, parallel?: string): Tile => ({
  card: new RegExp(
    `^${escape(prefix)} ` + (parallel ? `.*${parallelPart([parallel])}` : `(?!.*${parallelPart(PARALLELS)})`),
  ),
});

// The whole box, front to back, in walk order.
const WALK: Tile[] = [
  divider("Set divider: 2024 Topps Chrome"),
  divider("Insert divider: Chrome Rookie Autographs"),
  card("2024 Topps Chrome Chrome Rookie Autographs #RA-JH"),
  card("2024 Topps Chrome Chrome Rookie Autographs #RA-PS"),
  divider("Set divider: 1993 Finest"),
  ...["1", "2", "4", "5", "6", "7", "8", "9", "10"].map((n) => card(`1993 Finest #${n}`)),
  divider("Parallel divider: Refractor"),
  card("1993 Finest #5", "Refractor"),
  divider("Set divider: 2024 Score"),
  divider("Parallel divider: Artist's Proof"),
  card("2024 Score #301", "Artist's Proof"),
  divider("Parallel divider: Gold Zone"),
  card("2024 Score #301", "Gold Zone"),
  divider("Set divider: 1989 Score"),
  ...["211", "257", "270"].map((n) => card(`1989 Score #${n}`)),
  divider("Set divider: 1996-97 Upper Deck"),
  card("1996-97 Upper Deck #1"),
];

// Sections stay whole (Jason, 2026-12-13: "once a divider is in place we
// should complete it in that row ... We should still lean towards balance, but
// we should treat full stacks as priority over balance."): a section is a run
// of dividers plus every card up to the next divider, in units (a divider is 1,
// a stack its quantity): Chrome and its insert 4 (#RA-JH, #RA-PS), Finest 10
// (#1-#10, nine cards), Refractor 2, 2024 Score with Artist's Proof 3, Gold
// Zone 2, 1989 Score 5 (#211 a stack of 2, #257, #270), Upper Deck 4. Split
// into five contiguous rows so the fullest is as small as it can be (10, the
// Finest section), then as even as that allows (the smallest sum of squared
// row units), the front rows fuller on a tie: Row 1 Chrome (4), Row 2 Finest
// (10), Row 3 Refractor, Score and Gold Zone (7), Row 4 1989 Score (5), Row 5
// Upper Deck (4); no row is empty. A row's name counts its copies only.
const ROWS = ["Row 1, 2 cards", "Row 2, 9 cards", "Row 3, 3 cards", "Row 4, 4 cards", "Row 5, 3 cards"];

async function expectWalk(open: Locator): Promise<void> {
  const tiles = open.getByRole("listitem");
  await expect(tiles).toHaveCount(WALK.length);
  for (const [i, tile] of WALK.entries()) {
    if ("divider" in tile) await expect(tiles.nth(i), `tile ${i + 1}`).toHaveAccessibleName(tile.divider);
    else await expect(tiles.nth(i).getByRole("button", { name: tile.card }), `tile ${i + 1}`).toBeVisible();
  }
}

test(
  "Demo: Sort by set on the Show box walks its cards by set with dividers, and unticking brings the rows back",
  { tag: ["@smoke", "@home"] },
  async ({ page }) => {
    await page.goto("/demo/inventory?tab=boxes&b=box-show");
    await expect(page.getByRole("heading", { level: 2, name: "Show box", exact: true })).toBeVisible();
    const open = page.getByRole("region", { name: "Show box, open", exact: true });
    const settings = page.getByRole("dialog", { name: "Show box settings", exact: true });
    const sortBySet = settings.getByRole("checkbox", { name: "Sort by set", exact: true });
    /** Flip Sort by set in Box settings (it opens as `from`), then close the dialog. */
    const flip = async (from: boolean) => {
      await openBoxSettings(page, "Show box");
      await expect(sortBySet).toBeFocused();
      if (from) {
        await expect(sortBySet).toBeChecked();
        await sortBySet.uncheck();
        await expect(sortBySet).not.toBeChecked();
      } else {
        await expect(sortBySet).not.toBeChecked();
        await sortBySet.check();
        await expect(sortBySet).toBeChecked();
      }
      // Closed once the flip has landed (the dialog says it), so the page's line carries no Undo.
      // The dialog has two status lines (a flip's, and Box name's limit line): the flip's by its words.
      const landed = from ? "Show box is back to your rows." : "Show box is sorted by set.";
      await expect(settings.getByRole("status").filter({ hasText: landed })).toHaveText(landed);
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
    };
    const pickers = open.getByRole("combobox", { name: /^Row for / });
    const strip = page.getByRole("group", { name: "Not sorted into a row yet", exact: true });
    const dividers = open.getByRole("listitem", { name: /divider: / });
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });

    // --- As the collector filed it: rows with their pickers, the strip, no dividers ---
    // The setting is off the page (paired with the open box), in Box settings.
    await expect(open).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Sort by set" })).toHaveCount(0);
    await expect(open.getByRole("group", { name: /^Row \d, \d+ cards?$/ })).toHaveCount(5);
    await expect(strip).toBeVisible();
    await expect(pickers.first()).toBeVisible();
    const filed = await pickers.count();
    await expect(dividers).toHaveCount(0);

    // --- Tick: saved at once, the box walks by set ------------------------------------
    await flip(false);
    await expect(said("Show box is sorted by set.")).toBeVisible();
    await expectWalk(open);
    for (const name of ROWS) await expect(open.getByRole("group", { name, exact: true })).toBeVisible();
    // The front row opens on the first set's divider, its insert's divider behind it.
    await expect(
      open.getByRole("group", { name: ROWS[0], exact: true }).getByRole("listitem", { name: "Set divider: 2024 Topps Chrome" }),
    ).toBeVisible();
    // A section is never split: Finest's set divider and all nine of its base cards stand in Row 2.
    await expect(
      open.getByRole("group", { name: ROWS[1], exact: true }).getByRole("listitem", { name: "Set divider: 1993 Finest" }),
    ).toBeVisible();
    await expect(open.getByRole("group", { name: ROWS[1], exact: true }).getByRole("button", { name: /^1993 Finest #\d+ / })).toHaveCount(9);
    // A divider stands in the same row as the card it heads, and so do the sections that
    // fit beside it: Row 3 holds Refractor, Artist's Proof and Gold Zone with their cards.
    await expect(
      open.getByRole("group", { name: ROWS[2], exact: true }).getByRole("listitem", { name: "Parallel divider: Artist's Proof" }),
    ).toBeVisible();
    await expect(
      open.getByRole("group", { name: ROWS[2], exact: true }).getByRole("button", { name: /^2024 Score #301 .*, Artist's Proof / }),
    ).toBeVisible();
    await expect(
      open.getByRole("group", { name: ROWS[2], exact: true }).getByRole("listitem", { name: "Parallel divider: Gold Zone" }),
    ).toBeVisible();
    await expect(
      open.getByRole("group", { name: ROWS[2], exact: true }).getByRole("button", { name: /^2024 Score #301 .*, Gold Zone / }),
    ).toBeVisible();
    // The sections that no longer share a row stand apart: 1989 Score alone in Row 4 (its
    // stack of 2 counted as two units), Upper Deck alone in Row 5.
    await expect(
      open.getByRole("group", { name: ROWS[3], exact: true }).getByRole("listitem", { name: "Set divider: 1989 Score" }),
    ).toBeVisible();
    await expect(open.getByRole("group", { name: ROWS[3], exact: true }).getByRole("button", { name: /^1989 Score #\d+ / })).toHaveCount(3);
    await expect(
      open.getByRole("group", { name: ROWS[4], exact: true }).getByRole("listitem", { name: "Set divider: 1996-97 Upper Deck" }),
    ).toBeVisible();
    // Every divider can be seen whole: scrolled to, it sits inside the viewport, nothing
    // clipping it. The phone (e2e-mobile) is the narrow case; the desktop must hold too.
    const labels = WALK.flatMap((tile) => ("divider" in tile ? [tile.divider] : []));
    await expect(dividers).toHaveCount(labels.length);
    for (const [i, label] of labels.entries()) {
      const one = dividers.nth(i);
      await expect(one).toHaveAccessibleName(label);
      // Scroll the divider's ROW into view, never the divider itself: scrolling to an element
      // also scrolls a clipping (overflow: hidden) row sideways to it, which hides the very clip
      // this proves absent (a planted nowrap + overflow: hidden row stayed green that way).
      await open.getByRole("group", { name: /^Row \d, \d+ cards?$/ }).filter({ has: page.getByRole("listitem", { name: label, exact: true }) }).scrollIntoViewIfNeeded();
      // 0.99, not 1: a scroll lands on whole pixels and a tile's edge on a fraction, so a tile
      // flush to the viewport's edge reads ~0.998 (measured, NEO-765). A real clip of a
      // 72px-wide divider is far more than that.
      await expect(one, label).toBeInViewport({ ratio: 0.99 });
    }
    // Nothing moves by hand while it is sorted: no row pickers, no strip (paired with the walk above).
    await expect(pickers).toHaveCount(0);
    await expect(strip).toHaveCount(0);
    await expectAccessible(page, { label: "Demo, a box sorted by set" });

    // --- A sorted box's card still opens its drawer; Back closes it onto the sorted box ---
    const yzerman = open.getByRole("button", { name: /^1996-97 Upper Deck #1 Steve Yzerman, .*3 copies/ });
    await yzerman.click();
    // The drawer is named for the card it opened.
    const drawer = page.getByRole("dialog", { name: /^1996-97 Upper Deck #1 Steve Yzerman/ });
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(drawer).toBeHidden();
    await expect(dividers).toHaveCount(labels.length);

    // --- Untick: "is back to your rows", and the rows the collector filed are back ----------
    // The dialog opens ticked: the flip was saved, not just drawn. No Undo rides on a flip
    // made in the dialog (paired with the status line).
    await flip(true);
    await expect(said("Show box is back to your rows.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
    await expect(strip).toBeVisible();
    await expect(pickers).toHaveCount(filed);
    await expect(dividers).toHaveCount(0);
  },
);
