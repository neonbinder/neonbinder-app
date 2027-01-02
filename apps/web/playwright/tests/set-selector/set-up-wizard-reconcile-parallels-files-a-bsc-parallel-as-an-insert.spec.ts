// ONE FEATURE (R1, NEO-729; Jason, 2026-12-03: "BSC has a bunch of these inserts listed as parallels
// instead of inserts. I want them in the right place in NB because NB trusts our data as correct, but
// we also need to be able to map it so that it falls into the parallel filter in BSC."): a
// BuySportsCards "parallel" that is really an insert is filed as an insert (from the Set Up wizard's
// Reconcile parallels step, from the Set Builder's own Reconcile, or moved later by "Make insert of…"),
// and it stays linked to BSC's PARALLEL filter, so its checklist fetch reads its cards.
//
// R2:
// - The control: every unsaved Ready set reads "File as: Parallel" with its own `Change where <set> is
//   filed`, described by that folded line; unfolded, the group "File as, <set>" offers `Parallel, <set>`
//   (checked) and `New insert, <set>` (the set's Insert type holds no insert with no BSC link yet, so no
//   `Add to insert …, <set>` radio). Choosing folds it to "File as: New insert", and Change, focused
//   again, is described by the new line. axe reads it unfolded.
// - Filing: BSC's "1991 Topps Baseball 35th Anniversary Chrome Autographs" and one of its refractors
//   are made their own sets from BSC's Pending list and filed as new inserts; the checklist's
//   `BASE CARDS GOLD` rides on BSC's "Gold", left as a parallel. "Save 3 sets" files the two under
//   Insert and Gold under Parallel (the Set Builder's columns say so at the end).
// - The link survives an Inserts re-sync: Reconcile inserts is reopened from the rail, lists the two
//   filed sets in Ready, and its own "Save N sets" stores the Inserts again (the store's unlink pass
//   runs over every Insert row: a row whose BSC id the insert list does not return would be detached).
// - Group Parallels: the refractor goes under the autographs insert BY HAND. Its name extends the
//   autographs' name, but neither set's card count is known yet (their Fetch lines are not in, below),
//   and the wizard suggests a parallel only when both counts are known and equal (NEO-854): no count on
//   either row, no Suggested badge, no "Accept all suggestions". Grouping by hand takes any counts, so
//   the save keeps it. (The suggestion itself is set-up-wizard-group-parallels-shows-each-rows-card-count's.)
// - The proof that BSC's parallel filter is kept: the autographs insert's card checklist, fetched in
//   the Set Builder with its captured checklist uploaded, saves all 76 of BSC's cards (a dropped link
//   or a wrong filter, `variant=insert`, answers no card: the fetch would keep the checklist's rows
//   alone and say so) and every card carries its BSC source.
// - Back steps through the URL at the step changes the spec makes.
// - The Set Builder's own Reconcile Parallels (the modal, not the wizard) offers the same control: the
//   checklist's pending `BASE CARDS SPOTLIGHT`, made its own set, unfolds to two radios (every insert
//   holds a BSC link, so none is offered to join; axe reads it unfolded) and is filed as a new insert;
//   BSC's Oversized is saved as a Parallel beside it. Spotlight lands under Insert, not Parallel.
// - "Make insert of…" on that saved BSC-linked parallel (Jason, 2026-12-03: it "moves already-saved
//   BSC-linked parallels, keeping the filter; joining is only for inserts with no BSC link"): the set
//   is its own, settled; one visible sentence under the list says why (`“<set>” keeps its BSC link: it
//   moves as its own insert, or joins an insert with no BSC link.`, the list's description), and each
//   greyed row says its own reason on a line under it (its accessible description), with no
//   "unavailable" tag and no tooltip: the autographs (an insert holding a BSC id) "Already linked to
//   BSC", "Parallel of a new insert…" (no longer "New insert named…") "Would make it a parallel".
//   Joining Spotlight offers only "The insert itself", "New parallel" greyed with "Would make it a
//   parallel" (Spotlight has no parallel yet, so it is the one row that would make it a parallel and
//   keeps its own line; the "said once" sentence for two or more such rows is absent), and the sentence
//   moves under that list. axe reads the dialog. New insert it is: the Oversized lands under Insert,
//   and its fetch saves BSC's 16 cards (its parallel filter survived the move).
// - Filing into an existing insert: a second Reconcile Parallels no longer offers the moved Oversized;
//   BSC's Orange Refractor, made its own set, is offered `Add to insert Base Cards Spotlight, …` (its
//   visible words "Add to insert Base Cards Spotlight") and never the inserts holding a BSC link (the
//   autographs, the Oversized). Chosen, it folds to "File as: part of insert Base Cards Spotlight" (Change's
//   description), and the row's `NeonBinder set name for <set>` turns read-only, showing Spotlight's
//   title. Filed there, no Orange Refractor row exists and Spotlight carries its BSC link.
// - Counts and tags in the wizard's Reconcile (Jason, 2026-12-04): the Ready chip for `BASE CARDS
//   GOLD` shows its drawn "Checklist" tag and "2 cards"; the pending Spotlight and Shimmer rows are
//   described by "2 cards", and their "Checklist" tag is visually hidden (a 1 px box) while it still
//   begins the row's name. In Reconcile inserts a BSC row's "BSC" tag is hidden the same way. Back in
//   Reconcile parallels, the Base check sets BSC's Orange Refractor aside; opened, the group offers
//   Move all (as in the Set Builder), and the Orange Refractor is described by "76 cards", its Fetch
//   line's count (the wizard's Base check kept that line at step 3). (Group Parallels counts its rows
//   from the same lines, but its two sets' lines, BSC parallels near the end of a ~300-line Fetch, are
//   not in by then.)
// - "Move all to Inserts" (Jason, 2026-12-04), in that second Reconcile Parallels: the Base check sets
//   aside the six "1991 … Anniversary" sets the filter leaves (the Orange Refractor and five Chrome
//   refractors). Folded, no Move all; opened, it shows (axe reads it). The Orange Refractor is made its
//   own set from inside the group, then Move all files the other five as new inserts ("5 sets moved
//   to Inserts", said in a status), and leaves the Orange Refractor a parallel. Saved, the five sit
//   under Insert and not under Parallel.
// - A BSC NAME ARRIVES CLEAN (NEO-1109), last: BSC prints card AS-RO of the insert "All-Star Stitches"
//   as "Riley O''Brien" (two straight apostrophes); the card list and the drawer read "Riley O'Brien".
//   It rides here, not in a spec of its own, because Topps Update is the one recorded set small enough
//   to fetch whose names carry the doubled apostrophe, and cards committed in it by another spec would
//   take away this spec's "Set up this set" door (`setUp.eligibility`: a brand-new set). The proof is
//   BSC's: the pasted checklist prints the name with NO apostrophe ("Riley OBrien", which pairs by the
//   name key), so the clean one can only have come from BSC. Every row says `No Team` (a claim), so no
//   card is asked of BSC one by one.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Baseball → 2026 → Topps › Topps Update"): a REAL set, because the
// feature is a BSC link kept on an NB insert, and a hand-made set never carries a marketplace id. This
// spec is its SOLE WRITER and is FRESH-ONLY: the door must read "Set up this set" (a re-run on the same
// seed fails there by name: re-seed first). It writes the set's pasted checklist (BASE CARDS, BASE CARDS
// GOLD and two sections no marketplace lists, SPOTLIGHT and SHIMMER, two real Base cards each), the Base
// mapping, the Parallel `Gold`, the filed inserts, the grouping, the 76 and 16 committed cards, and the
// Set Builder writes above (SET-REGISTRY.md lists them). Nothing is removed: the next seed is its
// cleanup. BSC is the fake (NEO-552); its recordings hold the set's lists, the Base check's reads, and
// the autographs' and the Oversized's results. Both card lists are captured from BSC
// (`capture-bsc-checklist-teams.mjs`), so no card is asked of BSC one by one.
//
// Desktop and mobile: the same steps and names; on a phone the rail is behind the step disclosure.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSearch,
  drillToSet,
  escapeRe,
  openAttributesPanel,
  setBuilderReady,
  syncChecklistButton,
} from "../../support/set-builder";
import { cardTitle, closeCardDrawer, openCardDrawer } from "../../support/also-pictured";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import {
  CHECKLISTS,
  matchCardsDialog,
  savedLine,
  setChecklistPanel,
  settleChecklistFetch,
  usePastedChecklist,
  usePublishersChecklist,
} from "../../support/published-checklist";
import { expandReady, setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";
import { saveForLater, settleWalkAfterCommit } from "../../support/tidy-walk";

const TARGET = { sport: "Baseball", year: "2026", manufacturer: "Topps", set: "Topps Update" } as const;
/** BSC lists it under `variant=parallel`; it is an insert (its own 76 cards, not the Base's 352). */
const AUTOS = "1991 Topps Baseball 35th Anniversary Chrome Autographs";
/** One of its refractors, also a BSC parallel. */
const REFRACTOR = `${AUTOS} Red Refractor`;
/** A real Base parallel, auto-paired with the checklist's BASE CARDS GOLD: it stays a parallel. */
const GOLD = "Gold";
/** Another autographs refractor BSC files as a parallel: joined to an insert with no BSC link. */
const ORANGE = `${AUTOS} Orange Refractor`;
/** BSC's 16-card "parallel" that is an insert too: saved as a parallel, then moved by "Make insert of…". */
const OVERSIZED = "1991 Topps Baseball 35th Anniversary Oversized";
/** A pasted Base parallel no marketplace lists: filed as a new insert, so the set has an insert with no BSC link. */
const SPOTLIGHT_SECTION = "BASE CARDS SPOTLIGHT";
/** The pasted Gold section, auto-paired with BSC's Gold. */
const GOLD_SECTION = "BASE CARDS GOLD";
/**
 * BSC's 1991 Chrome refractors (not the autographs'): every one fails the Base check (another set's
 * cards), so they sit in "N that don't match the Base" and "Move all to Inserts" files them.
 */
const CHROME_REFRACTORS = ["Black", "Blue", "Gold", "Purple"]
  .map((colour) => `1991 Topps Baseball 35th Anniversary Chrome ${colour} Refractor`)
  .concat("1991 Topps Baseball 35th Anniversary Chrome SuperFractor");
/** A second one, left pending, so the checklist keeps every Parallels sync a two-source Reconcile. */
const SHIMMER_SECTION = "BASE CARDS SHIMMER";
/** BSC's first Insert by name (the first row of Reconcile inserts' BSC column, once filtered). */
const FIRST_INSERT = "1952 Rookie Variation Autographs";
/** The NB title Reconcile gives the Spotlight section (a checklist's capitals, title-cased). */
const SPOTLIGHT = "Base Cards Spotlight";

/** NEO-1109: BSC's 60-card insert whose AS-RO it prints as "Riley O''Brien". */
const STITCHES = "All-Star Stitches";
/**
 * Its 60 cards, `AS-<code> <name>`, as BSC lists them, but for AS-RO: printed here with no apostrophe
 * at all, so it pairs with BSC's card and cannot be where the card's "O'Brien" comes from.
 */
const STITCHES_CARDS = [
  "AC Aroldis Chapman; AP Andy Pages; AR Adley Rutschman; BA Braxton Ashcraft; BB Byron Buxton",
  "BH Bryce Harper; BM Brandon Marsh; BR Ben Rice; BW Bobby Witt Jr.; CA CJ Abrams",
  "CB Cody Bellinger; CBU Chase Burns; CC Corbin Carroll; CS Chris Sale; CSA Cristopher Sanchez",
  "CSC Cam Schlittler; CSM Cade Smith; DB Drake Baldwin; DC Dylan Cease; DD Dillon Dingler",
  "EC Ernie Clement; ER Eduardo Rodriguez; FF Freddie Freeman; JC Junior Caminero; JD Jhoan Duran",
  "JL Jacob Latz; JLU Jesus Luzardo; JM Jacob Misiorowski; JR Joe Ryan; JS Juan Soto",
  "JV Justin Verlander; JW Jordan Walker; JWO James Wood; KM Kevin McGonigle; KS Kyle Schwarber",
  "LA Luis Arraez; LV Louis Varland; LW Logan Webb; MM Munetaka Murakami; MME Max Meyer",
  "MMI Mason Miller; MMU Max Muncy; MO Matt Olson; MT Mike Trout; MV Miguel Vargas",
  "NK Nick Kurtz; OA Ozzie Albies; OL Otto Lopez; PC Pete Crow-Armstrong; PM Parker Messick",
  "PS Paul Skenes; RA Randy Arozarena; RG Riley Greene; RO Riley OBrien; SL Shea Langeliers",
  "SS Sal Stewart; TB Travis Bazzana; WC Willson Contreras; WCO William Contreras; YY Yoshinobu Yamamoto",
].flatMap((line) =>
  line.split("; ").map((card) => {
    const space = card.indexOf(" ");
    return { number: `AS-${card.slice(0, space)}`, name: card.slice(space + 1) };
  }),
);

/** Two real Base cards, and the same two as the Gold parallel: the checklist the wizard is given. */
const CHECKLIST = [
  "BASE CARDS",
  "US13 Danny Jansen - Texas Rangers",
  "US100 Andrew McCutchen - Texas Rangers",
  "BASE CARDS GOLD",
  "US13 Danny Jansen - Texas Rangers",
  "US100 Andrew McCutchen - Texas Rangers",
  SPOTLIGHT_SECTION,
  "US13 Danny Jansen - Texas Rangers",
  "US100 Andrew McCutchen - Texas Rangers",
  SHIMMER_SECTION,
  "US13 Danny Jansen - Texas Rangers",
  "US100 Andrew McCutchen - Texas Rangers",
  "",
].join("\n");

test(
  "Set Up wizard Reconcile parallels — a BSC parallel that is really an insert is filed as a new insert and keeps BSC's parallel filter, so its fetch saves its cards (NEO-729); a BSC name with a doubled apostrophe is saved clean (NEO-1109)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: the real 2026 Topps Update, brand new (R9: drillToSet) ══
    await drillToSet(page, env, TARGET);
    // Fresh-only: a run on this seed already began the set's run ("Continue set up").
    const door = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(door).toBeVisible();
    await door.click();

    // The rail: on a phone it is behind a disclosure naming the step.
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    const railStep = (label: string) => rail.getByRole("link", { name: new RegExp(`^${label}\\s*,`) });
    const goToStep = async (from: string, label: string) => {
      if (isMobile) {
        const disclosure = page.getByRole("button", { name: new RegExp(`^${from} · \\d of 8$`) });
        await disclosure.click();
        await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      }
      await railStep(label).click();
    };

    // ══ 1. CHECKLIST: pasted, two sections ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview.getByRole("textbox", { name: "Paste the set's checklist" }).fill(CHECKLIST);
    await expect(preview.getByText("4 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("8 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ 2. FETCH runs on in the background (one BSC read per line, every insert and parallel of a
    // large set); this spec needs none of it, so it goes straight to Reconcile parallels by the rail. ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();

    // ══ 3. RECONCILE PARALLELS ══
    await goToStep("Fetch from marketplaces", "Reconcile parallels");
    await expect(page).toHaveURL(/[?&]step=parallels(&|$)/);
    const reconcile = page.getByRole("group", { name: "Reconcile Parallels", exact: true });
    await expect(reconcile.getByRole("heading", { name: "Reconcile Parallels", exact: true, level: 2 })).toBeVisible();
    // BASE CARDS GOLD rides on BSC's Gold: a Ready set, unsaved.
    await expandReady(reconcile);
    await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${GOLD}`, exact: true })).toBeVisible();

    // ══ 3a. CARD COUNTS AND TAGS in the wizard's Reconcile (Jason, 2026-12-04: "show the count of
    // cards on every variant component through Reconcile Inserts, Reconcile Parallels and Group
    // Parallels"; "we don't need the BSC/Checklist tag on each variant component because the label is
    // at the top of the column") ══
    // A pasted section's count is its own rows (two each), so it is known before any Fetch line lands;
    // a BSC set's count waits on the background Fetch, so none is asserted here.
    // The Ready chip keeps its visible tag, and shows its count.
    const goldChip = reconcile.getByText(new RegExp(`^Checklist\\s*${GOLD_SECTION}\\s*2 cards`));
    await expect(goldChip).toBeVisible();
    const chipTag = goldChip.getByText("Checklist", { exact: true });
    await expect(chipTag).toBeVisible();
    // A drawn tag: wider than the 1 px box a visually hidden one keeps.
    expect((await chipTag.boundingBox())?.width ?? 0).toBeGreaterThan(1);
    // A column row: the count beside it, read as its description; its tag is visually hidden and
    // still begins its accessible name (the column heading says "Checklist" for sighted users).
    for (const section of [SPOTLIGHT_SECTION, SHIMMER_SECTION]) {
      const row = reconcile.getByRole("button", { name: `Checklist ${section}`, exact: true });
      await expect(row).toBeVisible();
      await expect(row).toHaveAccessibleDescription(/^2 cards(\s|$)/);
      const rowTag = row.getByText("Checklist", { exact: true });
      await expect(rowTag).toHaveCount(1);
      // R2: the hidden tag is measured, paired with the chip's drawn one above.
      expect((await rowTag.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    }

    // BSC's autographs and the refractor, made their own sets from BSC's Pending list. The Base check
    // (NEO-325) is on, but in the wizard its reads queue behind the background Fetch's (it reads "0 of
    // N" with no waiting line), so these clicks come before it has judged either set: nothing is set
    // aside yet, and both are still listed.
    await reconcile.getByRole("textbox", { name: "Filter BSC items", exact: true }).fill(AUTOS);
    for (const name of [AUTOS, REFRACTOR]) {
      const own = reconcile.getByRole("button", { name: `Make its own set: ${name}`, exact: true });
      await own.click();
      await expect(own).toHaveCount(0);
      await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toHaveValue(name);
    }

    // ══ 4. FILE AS: each unsaved Ready set reads "File as: Parallel" ══
    await expect(reconcile.getByText("File as: Parallel", { exact: true })).toHaveCount(3);
    const change = (name: string) => reconcile.getByRole("button", { name: `Change where ${name} is filed`, exact: true });
    const fileAs = (name: string) => reconcile.getByRole("radiogroup", { name: `File as, ${name}`, exact: true });
    for (const name of [GOLD, AUTOS, REFRACTOR]) await expect(change(name)).toBeVisible();
    // Change is described by the answer it folds (read when focus comes back to it).
    await expect(change(AUTOS)).toHaveAccessibleDescription("File as: Parallel");

    await change(AUTOS).click();
    const autosChoices = fileAs(AUTOS);
    await expect(autosChoices).toBeVisible();
    await expect(autosChoices.getByRole("radio")).toHaveCount(2);
    await expect(autosChoices.getByRole("radio", { name: `Parallel, ${AUTOS}`, exact: true })).toHaveAttribute("aria-checked", "true");
    const asInsert = autosChoices.getByRole("radio", { name: `New insert, ${AUTOS}`, exact: true });
    await expect(asInsert).toHaveAttribute("aria-checked", "false");
    // Focus moves into the list on open (the checked radio is the one Tab stop).
    await expect(autosChoices.getByRole("radio", { name: `Parallel, ${AUTOS}`, exact: true })).toBeFocused();
    await expectAccessible(page, { label: "Set Up wizard: Reconcile parallels, File as unfolded" });
    await asInsert.click();
    await expect(autosChoices).toHaveCount(0);
    await expect(change(AUTOS)).toBeFocused();
    await expect(change(AUTOS)).toHaveAccessibleDescription("File as: New insert");

    // The refractor by keyboard: Enter opens, an arrow moves, Enter chooses and folds.
    await change(REFRACTOR).focus();
    await page.keyboard.press("Enter");
    const refractorChoices = fileAs(REFRACTOR);
    await expect(refractorChoices.getByRole("radio", { name: `Parallel, ${REFRACTOR}`, exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(refractorChoices.getByRole("radio", { name: `New insert, ${REFRACTOR}`, exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Enter");
    await expect(refractorChoices).toHaveCount(0);
    await expect(change(REFRACTOR)).toBeFocused();
    await expect(change(REFRACTOR)).toHaveAccessibleDescription("File as: New insert");

    await expect(reconcile.getByText("File as: New insert", { exact: true })).toHaveCount(2);
    await expect(reconcile.getByText("File as: Parallel", { exact: true })).toHaveCount(1);
    await expectAccessible(page, { label: "Set Up wizard: Reconcile parallels, two sets filed as new inserts" });

    const saveParallels = setUpFooter(page).getByRole("button", { name: "Save 3 sets", exact: true });
    await expect(saveParallels).not.toHaveAttribute("aria-disabled", "true");
    await saveParallels.click();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);

    // ══ 5. RECONCILE INSERTS AGAIN: the filed sets are Inserts, and a save keeps their link ══
    await goToStep("Group Parallels", "Reconcile inserts");
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    const inserts = page.getByRole("group", { name: "Reconcile Inserts", exact: true });
    await expect(inserts.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expandReady(inserts);
    for (const name of [AUTOS, REFRACTOR]) {
      await expect(inserts.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toHaveValue(name);
    }
    // ══ 5a. THE COLUMN TAG in Reconcile inserts (Jason, 2026-12-04, as 3a): a BSC row's "BSC" tag is
    // visually hidden (the column heading says BSC) and still begins its name. Its count is the same
    // path as 3a and 5b (ReconcileStep -> VariantForm -> the row's description), keyed on this step's
    // Insert type, but no BSC insert's line is in by now: the background Fetch asks up to 3 lines at a time
    // (the Base, then ~225 Inserts by name), and in the measured run this one, its first Insert line,
    // landed only after the whole spec had reached this step and failed here. So no count is asserted
    // on this step; 5b proves a BSC count.
    const insertsFilter = inserts.getByRole("textbox", { name: "Filter BSC items", exact: true });
    await insertsFilter.fill(FIRST_INSERT);
    const firstInsert = inserts.getByRole("button", { name: `BSC ${FIRST_INSERT}`, exact: true });
    await expect(firstInsert).toBeVisible();
    const bscTag = firstInsert.getByText("BSC", { exact: true });
    await expect(bscTag).toHaveCount(1);
    // R2: measured, as 3a's hidden "Checklist" tag (a drawn one is wider than 1 px).
    expect((await bscTag.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    await insertsFilter.clear();
    // Inserts offer no "File as" (the control is the Parallels step's).
    await expect(inserts.getByRole("button", { name: /^Change where .* is filed$/ })).toHaveCount(0);
    const saveInserts = setUpFooter(page).getByRole("button", { name: "Save 2 sets", exact: true });
    await expect(saveInserts).not.toHaveAttribute("aria-disabled", "true");
    await saveInserts.click();
    // The save's Next stops on Reconcile parallels: its checklist still has BASE CARDS pending (the
    // Base was mapped from BSC when the wizard opened, not from the checklist; NEO-724: a Reconcile
    // step is checked only with 0 pending). The rail goes on to Group Parallels.
    const parallelsAgain = page.getByRole("group", { name: "Reconcile Parallels", exact: true });
    await expect(parallelsAgain.getByRole("heading", { name: "Reconcile Parallels", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=parallels(&|$)/);
    // The Inserts store kept both links: no "No longer listed on BSC" notice held the step (the BSC
    // insert list never returns these ids; they are BSC parallels). Paired with the heading above.
    await expect(page.getByText(/^No longer listed on BSC/)).toHaveCount(0);
    // The filed sets are not offered as parallels again (they are BSC-linked Inserts now).
    await parallelsAgain.getByRole("textbox", { name: "Filter BSC items", exact: true }).fill(AUTOS);
    await expect(parallelsAgain.getByRole("button", { name: `Make its own set: ${REFRACTOR}`, exact: true })).toHaveCount(0);

    // ══ 5b. A BSC SET'S CARD COUNT, and Move all, in the wizard (Jason, 2026-12-04, as 3a and 10a) ══
    // The count is read from the set's Fetch lines (statusForSet). In the wizard the Base check (NEO-325)
    // asks BSC for the filtered sets' cards through those same lines and keeps them (NEO-681): the
    // Orange Refractor's line was asked when step 3 typed this filter (measured: kept 12.6 s into the
    // run, during step 3). On this second visit the check reads that kept line, so its verdict lands:
    // the Orange Refractor, the one pending set this filter leaves, fails it (another set's cards) and
    // is set aside. R5 / BSC rule 1: a "Waiting on BuySportsCards" line, if one shows, is credited.
    const setAsideAgain = parallelsAgain.getByRole("button", { name: "1 that don't match the Base, BSC", exact: true });
    await expectAfterMarketplace(page, setAsideAgain, { platform: "BuySportsCards", what: "the wizard's Base check of the Orange Refractor" });
    await expect(setAsideAgain).toHaveAttribute("aria-expanded", "false");
    await setAsideAgain.click();
    await expect(setAsideAgain).toHaveAttribute("aria-expanded", "true");
    // Opened in the wizard too, the group offers Move all (presence only: 10a uses it, in the Set Builder).
    await expect(
      parallelsAgain.getByRole("button", { name: /^Move all (\d+ )?to Inserts, BSC sets?$/ }),
    ).toBeVisible();
    await expect(parallelsAgain.getByRole("button", { name: `Make its own set: ${ORANGE}`, exact: true })).toBeVisible();
    // Its row (named "BSC <set> , doesn't match the Base") is described by the check's reason, then its
    // count: BSC's 76 cards (the recording's), from the kept line. The reason quotes the check's own
    // figure as "76 cards," (a comma follows), so only the count matches "76 cards" then a space or the
    // end. The standard 7 s: the line is already kept, so the count is a re-render (BSC rule 2).
    const orangeRow = parallelsAgain.getByRole("button", { name: new RegExp(`^BSC ${escapeRe(ORANGE)}\\s*(,|$)`) });
    await expect(orangeRow).toHaveAccessibleDescription(/(^|\s)76 cards(\s|$)/);
    await goToStep("Reconcile parallels", "Group Parallels");
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);

    // ══ 6. GROUP PARALLELS: the refractor under the autographs ══
    // No suggestion (NEO-854): the refractor's name is the autographs' name plus a colour, but the step
    // knows neither card count (both are read from Fetch lines near the end of a ~300-line background
    // Fetch), and the wizard suggests only equal, known counts. So it is grouped the way an admin does:
    // pick the refractor, then press the autographs' box. Both rows settled at the top level is the
    // positive half of the negatives.
    const group = page.getByRole("group", { name: "Group Parallels", exact: true });
    const topLevel = group.getByRole("region", { name: "Inserts", exact: true });
    const autosBox = group.getByRole("group", { name: `Parallels of "${AUTOS}"`, exact: true });
    for (const name of [AUTOS, REFRACTOR]) {
      const row = topLevel.getByRole("group", { name, exact: true });
      await expect(row.getByRole("checkbox", { name: `Select ${name}`, exact: true })).toBeVisible();
      await expect(row.getByText(/^\d[\d,]* cards?$/)).toHaveCount(0);
    }
    // The rows show only once the counts have been read and any suggestions made: there are none.
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await expect(group.getByText("Suggested", { exact: true })).toHaveCount(0);
    await expect(group.getByRole("button", { name: /^Accept all suggestions/ })).toHaveCount(0);
    await topLevel.getByRole("button", { name: REFRACTOR, exact: true }).click();
    await autosBox.getByText(`Parallels of "${AUTOS}"`, { exact: true }).click();
    await expect(autosBox.getByRole("checkbox", { name: `Select ${REFRACTOR}`, exact: true })).toBeVisible();
    await expect(autosBox.getByText("Suggested", { exact: true })).toHaveCount(0);
    const saveGroup = setUpFooter(page).getByRole("button", { name: /^Save 1 change$/ });
    await expect(saveGroup).not.toHaveAttribute("aria-disabled", "true");
    await saveGroup.click();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    // Back reopens Group Parallels: the refractor is the autographs' parallel now, saved.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(autosBox.getByRole("checkbox", { name: `Select ${REFRACTOR}`, exact: true })).toBeVisible();
    await expect(autosBox.getByText("Suggested", { exact: true })).toHaveCount(0);
    await expect(group.getByRole("button", { name: /^Accept all suggestions/ })).toHaveCount(0);

    // ══ 7. THE SET BUILDER: under Insert, and its fetch reads BSC's parallel filter ══
    await drillToSet(page, env, TARGET);
    await columnOption(page, "Variant Types", "Parallel").click();
    await expect(columnOption(page, "Parallels", GOLD)).toBeVisible();
    await columnSearch(page, "Parallels").fill(AUTOS);
    await expect(columnOption(page, "Parallels", AUTOS)).toHaveCount(0);
    await page.goBack();
    await columnOption(page, "Variant Types", "Insert").click();
    await expect(columnOption(page, "Inserts", AUTOS)).toBeVisible();
    await expect(columnOption(page, "Inserts", REFRACTOR)).toHaveCount(0);
    await columnOption(page, "Inserts", AUTOS).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    const facts = await usePublishersChecklist(page, CHECKLISTS.toppsUpdate2026ChromeAutographs1991);
    await syncChecklistButton(page).click();
    await settleChecklistFetch(page, env, { facts, what: `${AUTOS}'s fetch` });
    const saved = savedLine(page, facts.rows);
    // Every card is an autograph whose format nobody has said yet (pink), so the Tidy Up walk opens
    // after the save; it is left with "Save for later", which writes nothing.
    expect(await settleWalkAfterCommit(page, saved, { opens: true })).toBe(true);
    await saveForLater(page);
    // BSC answered under its parallel filter: all 76 cards came back from BSC and paired with the
    // checklist's rows. A dropped link or an insert filter answers none, and the line would say the
    // checklist alone was in play.
    await expect(saved).toContainText(
      /^Saved 76 cards\. BSC and your checklist agreed on every one, so Match Cards sat this one out\./,
    );
    await expect(page.getByRole("heading", { name: "Cards (76)", exact: true })).toBeVisible();
    // Any one saved card wears its BSC source: BSC's own name for the set.
    await expect(page.getByTitle(`BSC source: ${AUTOS}`, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(`Attributes for ${AUTOS} (Insert)`, { exact: true })).toBeVisible();

    // ══ 8. THE SET BUILDER'S OWN RECONCILE: a Pending set filed as a new insert ══
    // The Parallels sync reads BSC and the checklist (Spotlight and Shimmer are still pending), so
    // the Reconcile dialog opens, and every unsaved Ready set offers where it is filed.
    const syncParallels = page.getByRole("button", { name: "Sync Parallels", exact: true });
    const modal = page.getByRole("dialog", { name: "Reconcile Parallels", exact: true });
    const openParallelsReconcile = async (what: string) => {
      await drillToSet(page, env, TARGET);
      await columnOption(page, "Variant Types", "Parallel").click();
      await syncParallels.click();
      // R5 / BSC rule 1: the Parallels column's "Waiting on BuySportsCards" line covers the read.
      await expectAfterMarketplace(page, modal, { platform: "BuySportsCards", what });
    };
    const modalChange = (name: string) => modal.getByRole("button", { name: `Change where ${name} is filed`, exact: true });
    const modalFileAs = (name: string) => modal.getByRole("radiogroup", { name: `File as, ${name}`, exact: true });
    // The dialog's Ready list is always open (the wizard's folds; `expandReady` is the wizard's).

    await openParallelsReconcile("the Set Builder's Parallels sync");
    await modal
      .getByRole("button", { name: `Make its own set from checklist section: ${SPOTLIGHT_SECTION}`, exact: true })
      .click();
    await modal.getByRole("textbox", { name: "Filter BSC items", exact: true }).fill(OVERSIZED);
    await modal.getByRole("button", { name: `Make its own set: ${OVERSIZED}`, exact: true }).click();
    await expect(modal.getByRole("textbox", { name: `NeonBinder set name for ${SPOTLIGHT}`, exact: true })).toHaveValue(SPOTLIGHT);
    await expect(modal.getByRole("textbox", { name: `NeonBinder set name for ${OVERSIZED}`, exact: true })).toHaveValue(OVERSIZED);
    await modalChange(SPOTLIGHT).click();
    const spotlightChoices = modalFileAs(SPOTLIGHT);
    // Every insert under the set's Insert type holds a BSC link, so none is offered to join.
    await expect(spotlightChoices.getByRole("radio")).toHaveCount(2);
    await expect(spotlightChoices.getByRole("radio", { name: `Parallel, ${SPOTLIGHT}`, exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(spotlightChoices.getByRole("radio", { name: `Add to insert ${AUTOS}, ${SPOTLIGHT}`, exact: true })).toHaveCount(0);
    await expectAccessible(page, { within: modal, label: "Set Builder Reconcile Parallels, File as unfolded" });
    await spotlightChoices.getByRole("radio", { name: `New insert, ${SPOTLIGHT}`, exact: true }).click();
    await expect(spotlightChoices).toHaveCount(0);
    await expect(modalChange(SPOTLIGHT)).toBeFocused();
    await expect(modalChange(SPOTLIGHT)).toHaveAccessibleDescription("File as: New insert");
    await expect(modal.getByText("File as: New insert", { exact: true })).toHaveCount(1);
    await expect(modal.getByText("File as: Parallel", { exact: true })).toHaveCount(1);
    // Gold (saved by the wizard) is the third Ready set.
    await modal.getByRole("button", { name: "Save 3 sets", exact: true }).click();
    await expect(modal).toBeHidden();
    // Spotlight is an Insert now, with no BSC link; the Oversized is a Parallel, linked to BSC.
    await expect(columnOption(page, "Parallels", OVERSIZED)).toBeVisible();
    await columnSearch(page, "Parallels").fill(SPOTLIGHT);
    await expect(columnOption(page, "Parallels", SPOTLIGHT)).toHaveCount(0);
    await page.goBack();
    await columnOption(page, "Variant Types", "Insert").click();
    await expect(columnOption(page, "Inserts", SPOTLIGHT)).toBeVisible();

    // ══ 9. MAKE INSERT OF… a saved BSC-linked parallel: only an insert can hold its BSC link ══
    await drillToSet(page, env, TARGET);
    await columnOption(page, "Variant Types", "Parallel").click();
    await columnOption(page, "Parallels", OVERSIZED).click();
    await expect(page.getByText(`Attributes for ${OVERSIZED}`)).toBeVisible();
    await openAttributesPanel(page);
    await expect(page.getByLabel(`${OVERSIZED} is attached as a BSC variant`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Make insert of…", exact: true }).click();
    const makeInsert = page.getByRole("dialog", { name: `Make “${OVERSIZED}” an insert`, exact: true });
    await expect(makeInsert).toBeVisible();
    // Its BSC link keeps it in its own set: the one set, settled.
    await expect(makeInsert.getByText("Insert of: Topps Update", { exact: true })).toBeVisible();
    // Why the other choices are out, said on screen: one sentence about the moving set, under the list
    // and carried as its description; the old shared reason is gone (R2: paired with the sentence).
    const keepsBsc = `“${OVERSIZED}” keeps its BSC link: it moves as its own insert, or joins an insert with no BSC link.`;
    const where = makeInsert.getByRole("radiogroup", { name: "Where it goes", exact: true });
    await expect(makeInsert.getByText(keepsBsc, { exact: true })).toBeVisible();
    await expect(where).toHaveAccessibleDescription(keepsBsc);
    await expect(makeInsert.getByText(/Keeps its BSC link, so it can only be an insert|Already has a BSC link/)).toHaveCount(0);
    const newInsert = where.getByRole("radio", { name: `New insert: ${OVERSIZED}`, exact: true });
    await expect(newInsert).toHaveAttribute("aria-checked", "true");
    // Each greyed row says its own reason on a line under it, tied to it as its description.
    const named = where.getByRole("radio", { name: "Parallel of a new insert…", exact: true });
    await expect(named).toHaveAttribute("aria-disabled", "true");
    await expect(named).toHaveAccessibleDescription("Would make it a parallel");
    await expect(where.getByRole("radio", { name: "New insert named…", exact: true })).toHaveCount(0);
    const addToAutos = where.getByRole("radio", { name: `Add to ${AUTOS}`, exact: true });
    await expect(addToAutos).toHaveAttribute("aria-disabled", "true");
    await expect(addToAutos).toHaveAccessibleDescription("Already linked to BSC");
    await expect(where.getByText("Already linked to BSC", { exact: true })).toBeVisible();
    await expect(where.getByText("Would make it a parallel", { exact: true })).toBeVisible();
    // The visible lines replace the "unavailable" tag and the tooltip (R2: paired with the lines above).
    await expect(makeInsert.getByText("unavailable", { exact: true })).toHaveCount(0);
    await expect(makeInsert.getByTitle(/^(Already linked to BSC|Would make it a parallel)$/)).toHaveCount(0);
    // An insert with no BSC link is open to it, but only as the insert itself: no parallel under it.
    await where.getByRole("radio", { name: `Add to ${SPOTLIGHT}`, exact: true }).click();
    await expect(makeInsert.getByText(`Where it goes: ${SPOTLIGHT}`, { exact: true })).toBeVisible();
    const under = makeInsert.getByRole("radiogroup", { name: `Under ${SPOTLIGHT} as`, exact: true });
    await expect(under.getByRole("radio", { name: "The insert itself", exact: true })).toHaveAttribute("aria-checked", "true");
    const newParallel = under.getByRole("radio", { name: "New parallel", exact: true });
    await expect(newParallel).toHaveAttribute("aria-disabled", "true");
    // Spotlight has no parallel yet, so "New parallel" is the one row that would make it a parallel:
    // it keeps its own line (two or more such rows would share one sentence under the list instead).
    await expect(newParallel).toHaveAccessibleDescription("Would make it a parallel");
    await expect(under.getByText("Would make it a parallel", { exact: true })).toBeVisible();
    // The sentence moves under the last list: said once, and that list's description now, with no
    // "said once" second sentence (R2: absence paired with the exact description and the row's line).
    await expect(makeInsert.getByText(keepsBsc, { exact: true })).toHaveCount(1);
    await expect(under).toHaveAccessibleDescription(keepsBsc);
    await expect(makeInsert.getByText("Unavailable ones would make it a parallel.")).toHaveCount(0);
    await expect(makeInsert.getByText("unavailable", { exact: true })).toHaveCount(0);
    await expect(makeInsert.getByRole("button", { name: `Add it to ${SPOTLIGHT}`, exact: true })).toBeVisible();
    await expectAccessible(page, { within: makeInsert, label: "Make insert of a BSC-linked parallel, an insert with no BSC link chosen" });
    // New insert it is.
    await makeInsert.getByRole("button", { name: "Change where it goes", exact: true }).click();
    await newInsert.click();
    await expect(newInsert).toHaveAttribute("aria-checked", "true");
    await expect(makeInsert.getByRole("radio", { name: "The insert itself", exact: true })).toHaveCount(0);
    await makeInsert.getByRole("button", { name: "Make it an insert", exact: true }).click();
    await expect(makeInsert).toBeHidden();
    await expect(
      page.getByText(`“${OVERSIZED}” now lives at Topps Update › Insert › ${OVERSIZED}.`, { exact: true }).first(),
    ).toBeVisible();
    // It sits under Insert now, its BSC link with it, and its fetch reads BSC's parallel filter.
    await expect(page.getByText(`Attributes for ${OVERSIZED} (Insert)`, { exact: true })).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const oversizedFacts = await usePublishersChecklist(page, CHECKLISTS.toppsUpdate2026Oversized1991);
    await syncChecklistButton(page).click();
    await settleChecklistFetch(page, env, { facts: oversizedFacts, what: `${OVERSIZED}'s fetch` });
    const oversizedSaved = savedLine(page, oversizedFacts.rows);
    if (await settleWalkAfterCommit(page, oversizedSaved)) await saveForLater(page);
    // All 16 came back from BSC under its parallel filter and paired with the checklist's rows.
    await expect(oversizedSaved).toContainText(
      /^Saved 16 cards\. BSC and your checklist agreed on every one, so Match Cards sat this one out\./,
    );
    await expect(page.getByRole("heading", { name: "Cards (16)", exact: true })).toBeVisible();
    await expect(page.getByTitle(`BSC source: ${OVERSIZED}`, { exact: true }).first()).toBeVisible();

    // ══ 10. FILE INTO AN EXISTING INSERT: only one with no BSC link is offered ══
    await openParallelsReconcile("the Set Builder's second Parallels sync");
    const bscFilter = modal.getByRole("textbox", { name: "Filter BSC items", exact: true });
    await bscFilter.fill("1991 Topps Baseball 35th Anniversary");

    // ══ 10a. MOVE ALL TO INSERTS (Jason, 2026-12-04: "add a "Move all to Inserts" button ... only
    // visible when you expand the "N don't match base" link. It only moves the ones left under "don't
    // match base". If the user clicked "make a set" on one then it would no longer be effected by the
    // move all button") ══
    // The Base check (NEO-325) asks about the filtered sets first. The six this filter leaves (the
    // Orange Refractor and the five Chrome refractors) all fail it (another set's cards), so the six
    // are set aside, folded. R5 / BSC rule 1: the dialog's "Waiting on BuySportsCards" line covers its
    // reads. The rest of the column is still being checked; nothing below waits on it.
    const setAside = (n: number) => modal.getByRole("button", { name: `${n} that don't match the Base, BSC`, exact: true });
    await expectAfterMarketplace(page, setAside(6), { platform: "BuySportsCards", what: "the Base check of the filtered sets" });
    // The Oversized is an Insert now: the Parallels sync does not offer it again.
    await expect(modal.getByRole("button", { name: `Make its own set: ${OVERSIZED}`, exact: true })).toHaveCount(0);
    // "Move all to Inserts", or "Move all N to Inserts" once the check has set aside sets this filter
    // hides (both are the product's words; which one depends on how far the column's check has got).
    const moveAll = modal.getByRole("button", { name: /^Move all (\d+ )?to Inserts, BSC sets?$/ });
    await expect(setAside(6)).toHaveAttribute("aria-expanded", "false");
    // Folded, no Move all (R2: paired with the folded toggle above).
    await expect(moveAll).toHaveCount(0);
    await setAside(6).click();
    await expect(setAside(6)).toHaveAttribute("aria-expanded", "true");
    await expect(moveAll).toBeVisible();
    await expect(moveAll).toHaveText(/^Move all (6 )?to Inserts$/);
    // The Orange Refractor is made its own set from inside the group: Move all leaves it alone.
    const ownOrange = modal.getByRole("button", { name: `Make its own set: ${ORANGE}`, exact: true });
    await ownOrange.click();
    await expect(ownOrange).toHaveCount(0);
    await expect(setAside(5)).toHaveAttribute("aria-expanded", "true");
    await expect(moveAll).toHaveText(/^Move all (5 )?to Inserts$/);
    for (const name of CHROME_REFRACTORS) {
      await expect(modal.getByRole("button", { name: `Make its own set: ${name}`, exact: true })).toBeVisible();
    }
    await expectAccessible(page, { within: modal, label: "Set Builder Reconcile Parallels, don't-match group open with Move all" });
    await moveAll.click();
    // Said once to a screen reader (the button went with the emptied group); the next key clears it.
    await expect(modal.getByRole("status").filter({ hasText: /moved to Inserts$/ })).toHaveText("5 sets moved to Inserts");
    await expect(modal.getByRole("button", { name: /that don't match the Base, BSC$/ })).toHaveCount(0);
    // Each of the five is its own Ready set, filed as a new insert.
    for (const name of CHROME_REFRACTORS) {
      await expect(modal.getByRole("textbox", { name: `NeonBinder set name for ${name}`, exact: true })).toHaveValue(name);
      await expect(modalChange(name)).toHaveAccessibleDescription("File as: New insert");
    }
    await expect(modal.getByText("File as: New insert", { exact: true })).toHaveCount(5);
    // The one made its own set first is still a parallel: Move all did not reach it.
    await expect(modalChange(ORANGE)).toHaveAccessibleDescription("File as: Parallel");
    const orangeTitle = modal.getByRole("textbox", { name: `NeonBinder set name for ${ORANGE}`, exact: true });
    await expect(orangeTitle).toHaveValue(ORANGE);
    await expect(orangeTitle).toBeEditable();
    await modalChange(ORANGE).click();
    const orangeChoices = modalFileAs(ORANGE);
    await expect(orangeChoices.getByRole("radio")).toHaveCount(3);
    const toSpotlight = orangeChoices.getByRole("radio", { name: `Add to insert ${SPOTLIGHT}, ${ORANGE}`, exact: true });
    await expect(toSpotlight).toHaveAttribute("aria-checked", "false");
    // Its visible words lead its name (WCAG 2.5.3): it says it joins the insert.
    await expect(toSpotlight).toHaveText(`Add to insert ${SPOTLIGHT}`);
    // The inserts holding a BSC link are not offered.
    for (const held of [AUTOS, OVERSIZED]) {
      await expect(orangeChoices.getByRole("radio", { name: `Add to insert ${held}, ${ORANGE}`, exact: true })).toHaveCount(0);
    }
    await expectAccessible(page, { within: modal, label: "Set Builder Reconcile Parallels, File as with an insert to join" });
    await toSpotlight.click();
    await expect(orangeChoices).toHaveCount(0);
    // The folded line says it joins the insert; it never reads as a rename to the insert's title.
    await expect(modal.getByText(`File as: part of insert ${SPOTLIGHT}`, { exact: true })).toBeVisible();
    await expect(modal.getByText(`File as: ${SPOTLIGHT}`, { exact: true })).toHaveCount(0);
    await expect(modalChange(ORANGE)).toHaveAccessibleDescription(`File as: part of insert ${SPOTLIGHT}`);
    // Joined, the set saves under the insert's title: the name field shows it, read-only.
    await expect(orangeTitle).toHaveValue(SPOTLIGHT);
    await expect(orangeTitle).not.toBeEditable();
    // Gold, the Orange Refractor and the five moved sets.
    await modal.getByRole("button", { name: "Save 7 sets", exact: true }).click();
    await expect(modal).toBeHidden();
    // It landed in Spotlight: no Orange Refractor row anywhere, and Spotlight carries its BSC link.
    // The five moved sets are not Parallels either.
    await columnSearch(page, "Parallels").fill("1991 Topps Baseball 35th Anniversary");
    await expect(columnOption(page, "Parallels", ORANGE)).toHaveCount(0);
    for (const name of CHROME_REFRACTORS) await expect(columnOption(page, "Parallels", name)).toHaveCount(0);
    await columnSearch(page, "Parallels").clear();
    await expect(columnOption(page, "Parallels", GOLD)).toBeVisible();
    await page.goBack();
    await columnOption(page, "Variant Types", "Insert").click();
    await expect(columnOption(page, "Inserts", SPOTLIGHT)).toBeVisible();
    // Move all filed each of the five as its own insert.
    for (const name of CHROME_REFRACTORS) await expect(columnOption(page, "Inserts", name)).toBeVisible();
    await columnSearch(page, "Inserts").fill(ORANGE);
    await expect(columnOption(page, "Inserts", ORANGE)).toHaveCount(0);
    await columnSearch(page, "Inserts").fill(SPOTLIGHT);
    await columnOption(page, "Inserts", SPOTLIGHT).click();
    await expect(page.getByText(`Attributes for ${SPOTLIGHT} (Insert)`, { exact: true })).toBeVisible();
    await openAttributesPanel(page);
    await expect(page.getByLabel(`${ORANGE} is attached as a BSC variant`, { exact: true })).toBeVisible();

    // ══ 11. A BSC NAME WITH A DOUBLED APOSTROPHE IS SAVED CLEAN (NEO-1109; see the header) ══
    // The insert joins the set from the Inserts column's own Reconcile, one set of BSC's pending list.
    // Drilled again: with Spotlight picked, the Inserts column is folded onto it.
    await drillToSet(page, env, TARGET);
    await columnOption(page, "Variant Types", "Insert").click();
    await expect(columnOption(page, "Inserts", SPOTLIGHT)).toBeVisible();
    await page.getByRole("button", { name: "Sync Inserts", exact: true }).click();
    const insertsModal = page.getByRole("dialog", { name: "Reconcile Inserts", exact: true });
    await expectAfterMarketplace(page, insertsModal, { platform: "BuySportsCards", what: "the Set Builder's Inserts sync" });
    await insertsModal.getByRole("textbox", { name: "Filter BSC items", exact: true }).fill(STITCHES);
    await insertsModal.getByRole("button", { name: `Make its own set: ${STITCHES}`, exact: true }).click();
    await expect(insertsModal.getByRole("textbox", { name: `NeonBinder set name for ${STITCHES}`, exact: true })).toHaveValue(STITCHES);
    await insertsModal.getByRole("button", { name: /^Save \d+ sets$/ }).click();
    await expect(insertsModal).toBeHidden();
    await columnSearch(page, "Inserts").fill(STITCHES);
    await columnOption(page, "Inserts", STITCHES).click();
    await expect(page.getByText(`Attributes for ${STITCHES} (Insert)`, { exact: true })).toBeVisible();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();

    const stitchesCsv = ["number,player,team", ...STITCHES_CARDS.map((c) => `${c.number},${c.name},No Team`)].join("\n");
    expect(stitchesCsv, "the checklist holds no apostrophe, so an apostrophe can only be BSC's").not.toMatch(/['\u2018\u2019]/);
    await usePastedChecklist(page, `${stitchesCsv}\n`, STITCHES_CARDS.length);
    await syncChecklistButton(page).click();
    // Every card is BSC's own by name and number, so Match Cards sits out and the fetch saves by itself.
    const stitchesSaved = savedLine(page, STITCHES_CARDS.length);
    await expectAfterMarketplace(page, stitchesSaved, { platform: "BuySportsCards", what: `${STITCHES}'s fetch` });
    await expect(stitchesSaved).toContainText(
      /^Saved 60 cards\. BSC and your checklist agreed on every one, so Match Cards sat this one out\./,
    );
    await expect(matchCardsDialog(page)).toHaveCount(0);
    // Whether the walk opens turns on the catalogue's players (a namesake, a rookie), not on this.
    if (await settleWalkAfterCommit(page, stitchesSaved)) await saveForLater(page);
    await expect(page.getByRole("heading", { name: "Cards (60)", exact: true })).toBeVisible();
    await page.getByRole("searchbox", { name: "Search cards" }).fill("AS-RO");
    await expect(
      page.getByRole("button", { name: "Edit card AS-RO, Riley O'Brien", exact: true }),
      "BSC's Riley O''Brien is listed with one apostrophe",
    ).toBeVisible();
    await expect(page.getByText("''"), "no doubled apostrophe on the list").toHaveCount(0);
    await expectAccessible(page, { label: "All-Star Stitches checklist, a BSC name cleaned as it arrived" });
    const drawer = await openCardDrawer(page, "AS-RO");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue("Riley O'Brien");
    await expect(cardTitle(drawer)).toHaveValue(/ Riley O'Brien( |$)/);
    await closeCardDrawer(drawer);
  },
);
