// NEO-791 (R1): the Set Up wizard takes a set with no Base and builds it from the types it has. Jason:
// "yes the wizard should accept them". A brand-new set whose variant types are an Insert type and a
// Parallel type, with no Base, gets the "Set up this set" door; the wizard's rail marks Map Base "Not
// in this set"; the Build step asks "Which parallel do the others copy from?" (NEO-673's pick, the
// same list the Set Builder shows) with nothing chosen, and holds Build it until it is answered ("Pick
// a parallel to copy from first."). "Copy from Silver" starts the build: the ledger lists Silver first
// (built from its own checklist section) and then Gold and Blue, each "Waiting on Silver" while
// Silver's cards wait on Tidy Up (a pink source card holds its copies, NEO-661).
//
// R2: the door by its exact name on the set's own row; the rail by the step link's accessible name
// ("Map Base, skipped") and its visible reason; the pick by the radiogroup's name, its radios in the
// type's own order with none checked, and "Copy from…" held; Build it by its aria-disabled state and
// the footer's reason line, with no ledger yet (paired with the picker on screen); the start by the
// ledger's rows in order, Silver (built, Tidy Up) then Gold and Blue waiting on Silver, and the picker
// gone. The ledger's indent (Silver flush, its copies indented) is padding only, so the order and the
// "Waiting on Silver" text are what is asserted. Browser Back from Build reopens Attributes.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `snb`): ONE hand-made set per attempt, `snb<token>`, under the
// worker's hand-made sport (`E2E Test Sport <worker>` › 2026 › `Topps`, drillToCustomSet, R9), with an
// empty `Insert` type and a `Parallel` type holding Gold and Blue made by hand: no marketplace id
// anywhere beneath it, so Fetch asks no marketplace (no BSC recording is needed). The checklist is
// pasted in the wizard: one section, `SILVER`, two cards naming minted players (`Rookie Snbp<token>`,
// `Rookie Snbq<token>`) with NO team, so both cards are pink. Reconcile parallels makes the section its
// own parallel, `Silver`, which the Build step's pick makes the source. The build commits Silver's two
// cards (pending names, no player created: the walk is never opened); Gold and Blue stay waiting. The
// set, its rows, the pick, the cards and the run stand (per attempt, read by no other spec).
// Re-runnable without a re-seed.
//
// AN EMPTY BASE COUNTS AS NO BASE (NEO-1138), on a second set, `sne<token>`: a Base type with no card
// and nothing to fill it, beside a Parallel type with Gold, Blue, Red and Green. While no parallel
// holds a card the Base is still the one to copy from: Build it is free, asks nothing, and ends "Base:
// Built 0 cards" with the four parallels failed on "Base has no cards yet". Gold then gets a card by hand in
// the Set Builder (on no team, so nothing holds its copies). Back through "Continue set up", the Build
// step asks the same question beside the failed rows, each Try again described by it; "Copy from
// Gold" parks focus on the step's heading and says "Copying from Gold", and Gold's Try again reads it
// built with the card it has; Blue's own Try again then builds Blue with Gold's card, leaving Red and
// Green failed.
//
// RETRY ALL (NEO-1115), on those rows: offered beside the ledger's headline once two rows have failed;
// held while the pick is owed, described by the visible "Pick a parallel to copy from first."; free
// after it. One press says "Trying 2 rows again.", builds Red and Green with Gold's card (the
// Set Builder then lists it in each of the three copies), and takes the button away with focus on the
// headline. Same sport, year and brand as the first set, all by hand, no marketplace id; nothing is
// deleted.
//
// Planted breaks: `convex/baseForParallels.ts` counting every Base reds where the question should come
// back; `convex/setUp.ts` `takeUpChosenSources` skipping the picked row reds at Gold's "Built 1 card".
// Retry all's: not held while the pick is owed (BuildStep.tsx; "toBeDisabled"), its focus hand-off gone
// (BuildStep.tsx; "toBeFocused"), only the first failed row put back (setUp.ts; the last copy's "Built 1 card").
//
// Every wait is 7 s (R5): nothing here reaches a marketplace.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCustomEntry,
  columnOption,
  customSport,
  drillToCustom,
  drillToCustomSet,
  setBuilderReady,
} from "../../support/set-builder";
import { addCardViaForm } from "../../support/cards";
import { setChecklistPanel } from "../../support/published-checklist";
import {
  buildResults,
  expandReady,
  setUpFooter,
  setUpNext,
  setUpStepHeading,
  tidyUpRowButton,
} from "../../support/set-up-wizard";

/** Made by hand under the Parallel type, in this order; the checklist's section adds Silver after them. */
const BY_HAND = ["Gold", "Blue"] as const;
const SOURCE = "Silver";
const SECTION = "SILVER";
/** NEO-1138: the parallel of the empty-Base set that holds a list, and its one card. */
const EMPTY_BASE_PARALLELS = [...BY_HAND, "Red", "Green"] as const;
/** The source, the copy built by its own Try again, and the two Retry all builds. */
const [PICKED, COPY, ...RETRIED] = EMPTY_BASE_PARALLELS;
const CARD = { number: "1", name: "Patch" } as const;
// BaseParallelsBuildSection: PICK_SOURCE_QUESTION; BuildStep: PICK_PARALLEL_FIRST_TEXT.
const QUESTION = "Which parallel do the others copy from?";
const PICK_FIRST = "Pick a parallel to copy from first.";

test(
  "Set Up wizard builds a set with no Base: Map Base is not in this set, Build asks which parallel the others copy from, and the build starts from the pick; an empty Base beside a built parallel asks the same, and Retry all builds the failed copies once it is answered (NEO-791, NEO-1138, NEO-1115)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `snb${T}`;
    const EMPTY_BASE_SET = `sne${T}`;
    const PLAYERS = [`Rookie Snbp${T}`, `Rookie Snbq${T}`];
    const footer = setUpFooter(page);
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    const railStep = (label: string) => rail.getByRole("link", { name: new RegExp(`^${label}\\s*,`) });
    const openRail = async (step: string) => {
      if (!isMobile) return;
      const disclosure = page.getByRole("button", { name: new RegExp(`^${step} · \\d of 8$`) });
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: an empty Insert type, then a Parallel type with Gold and Blue; no Base (R9) ══
    await drillToCustomSet(page, env, { set: SET, variantType: "Insert" });
    await drillToCustomSet(page, env, { set: SET, variantType: "Parallel" });
    for (const name of BY_HAND) {
      await addCustomEntry(page, "Parallels", name, { confirm: "required" });
      await expect(columnOption(page, "Parallels", name)).toBeVisible();
    }
    // The door is on the set's own row.
    await drillToCustom(page, { sport: customSport(env), year: "2026", manufacturer: "Topps", set: SET });
    await expect(columnOption(page, "Variant Types", "Parallel")).toBeVisible();
    await expect(columnOption(page, "Variant Types", "Base")).toHaveCount(0);
    const door = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(door).toBeVisible();
    await door.click();

    // ══ CHECKLIST: one section, Silver's two cards (no team: pink) ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill(`${SECTION}\n1 ${PLAYERS[0]}\n2 ${PLAYERS[1]}\n`);
    await expect(preview.getByText("2 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await setUpNext(page).click();

    // ══ FETCH: nothing to ask; the rail says Map Base is not in this set ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await openRail("Fetch from marketplaces");
    await expect(railStep("Map Base")).toHaveAccessibleName(/^Map Base\s*, skipped/);
    await expect(railStep("Map Base")).toContainText("Not in this set");
    // The set's own types are still steps (paired with the skip above, R2).
    await expect(railStep("Reconcile parallels")).toHaveAccessibleName(/^Reconcile parallels\s*, not done$/);
    await expectAccessible(page, { label: "Set Up wizard on a set with no Base: Map Base not in this set" });

    // ══ RECONCILE PARALLELS (by the rail): the section becomes its own parallel, Silver ══
    await railStep("Reconcile parallels").click();
    await expect(setUpStepHeading(page, "Reconcile Parallels")).toBeVisible();
    await page.getByRole("button", { name: `Make its own set from checklist section: ${SECTION}`, exact: true }).click();
    await expandReady(page);
    await expect(page.getByRole("textbox", { name: `NeonBinder set name for ${SOURCE}`, exact: true })).toBeVisible();
    await setUpNext(page, "Save 1 set").click();

    // ══ GROUP PARALLELS, then ATTRIBUTES, unchanged; Map Base never opens ══
    await expect(page.getByRole("heading", { name: "Group Parallels" }).first()).toBeVisible();
    await expect(setUpStepHeading(page, "Map Base")).toHaveCount(0);
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await setUpNext(page, "Build it").click();

    // ══ BUILD: the pick is owed, so nothing starts and Build it is held ══
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    const picker = page.getByRole("radiogroup", { name: QUESTION });
    await expect(picker).toBeVisible();
    // The type's own parallels, in its order, none chosen.
    await expect(picker.getByRole("radio")).toHaveText([...BY_HAND, SOURCE]);
    await expect(picker.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy from…", exact: true })).toBeDisabled();
    await expect(setUpNext(page, "Build it")).toHaveAttribute("aria-disabled", "true");
    await expect(footer.getByText(PICK_FIRST, { exact: true })).toBeVisible();
    // Nothing started: no ledger (paired with the picker above, R2).
    await expect(buildResults(page)).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up Build step asking which parallel the others copy from" });

    // ══ THE PICK: Copy from Silver, and the build starts from it ══
    await picker.getByRole("radio", { name: SOURCE, exact: true }).click();
    await expect(picker.getByRole("radio", { name: SOURCE, exact: true })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: `Copy from ${SOURCE}`, exact: true, disabled: false }).click();
    // Silver first, built from its own checklist section and waiting on Tidy Up (its cards are pink);
    // then the two built from it, held until Silver is tidy.
    await expect(tidyUpRowButton(page, SOURCE)).toBeVisible();
    await expect(buildResults(page).getByRole("listitem")).toHaveText([
      new RegExp(`^${SOURCE}: Built · `),
      ...BY_HAND.map((name) => new RegExp(`^${name}: Waiting on ${SOURCE}$`)),
    ]);
    await expect(picker).toHaveCount(0);
    await expect(footer.getByText(PICK_FIRST, { exact: true })).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up Build step building a set with no Base from its picked parallel" });

    // The step is in the URL: Back reopens Attributes.
    await page.goBack();
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);

    // ══ A SET WHOSE BASE IS EMPTY (NEO-1138): built once, its parallels have nothing to copy ══
    await page.goto("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible();
    await drillToCustomSet(page, env, { set: EMPTY_BASE_SET, variantType: "Parallel" });
    for (const name of EMPTY_BASE_PARALLELS) {
      await addCustomEntry(page, "Parallels", name, { confirm: "required" });
      await expect(columnOption(page, "Parallels", name)).toBeVisible();
    }
    const emptyBaseSet = { sport: customSport(env), year: "2026", manufacturer: "Topps", set: EMPTY_BASE_SET };
    await drillToCustom(page, emptyBaseSet);
    await addCustomEntry(page, "Variant Types", "Base", { confirm: "required" });
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await expect(door).toBeVisible();
    await door.click();
    // Set Up opens on its first step not done; nothing is needed on the way, so Build is opened by the rail.
    const openBuild = async () => {
      await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
      await openRail("Checklist");
      await railStep("Build").click();
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
    };
    await openBuild();
    // While no parallel holds a card the Base still counts, so nothing is asked (the picker's own precondition).
    await setUpFooter(page).getByRole("button", { name: "Build it", exact: true, disabled: false }).click();
    const row = (name: string) => buildResults(page).getByRole("listitem").filter({ hasText: new RegExp(`^${name}: `) });
    await expect(row("Base")).toHaveText("Base: Built 0 cards");
    for (const name of EMPTY_BASE_PARALLELS) await expect(row(name)).toHaveText(/Didn't finish\. .*Base has no cards yet/);
    await expect(picker).toHaveCount(0);
    // Two or more failed rows and no pick owed: Retry all is offered, free, beside the headline.
    const ledger = page.getByRole("region", { name: /^Buil(ding|t) \d of 5\b/ });
    const headline = ledger.getByRole("paragraph").filter({ hasText: /^Buil(ding|t) \d of 5\b/ });
    const retryAll = ledger.getByRole("button", { name: "Retry all", exact: true });
    await expect(headline).toHaveText("Building 1 of 5 · 4 need you");
    await expect(retryAll).toBeEnabled();

    // One parallel gets its list: a card added to Gold by hand, on no team, so nothing holds its copies.
    await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();
    await expect(setBuilderReady(page)).toBeVisible();
    await drillToCustom(page, { ...emptyBaseSet, variantType: "Parallel", variant: PICKED });
    await addCardViaForm(page, {
      cardNumber: CARD.number,
      playerName: CARD.name,
      beforeSubmit: async () => {
        await page.getByRole("button", { name: "No Team for the new card", exact: true, pressed: false }).click();
        await expect(page.getByRole("button", { name: "No Team for the new card", exact: true, pressed: true })).toBeVisible();
      },
    });

    // ══ BACK IN SET UP: the empty Base no longer counts, so Build asks which parallel to copy from ══
    await drillToCustom(page, emptyBaseSet);
    await page.getByRole("link", { name: "Continue set up", exact: true }).click();
    await openBuild();
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("radio")).toHaveText([...EMPTY_BASE_PARALLELS]);
    await expect(picker.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy from…", exact: true })).toBeDisabled();
    // The failed rows are still listed, and Try again says what it is waiting for.
    const tryAgain = (name: string) => page.getByRole("button", { name: `Try again for ${name}`, exact: true });
    for (const name of EMPTY_BASE_PARALLELS) {
      await expect(row(name)).toHaveText(/Didn't finish/);
      await expect(tryAgain(name)).toHaveAccessibleDescription(QUESTION);
    }
    // Retry all is held until the pick is made, and says so beside itself.
    await expect(retryAll).toBeDisabled();
    await expect(retryAll).toHaveAccessibleDescription(PICK_FIRST);
    await expect(ledger.getByText(PICK_FIRST, { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Set Up Build step: an empty Base, the pick above the failed rows" });

    // ══ THE PICK: the picked row's Try again reads it built, and its copies are still failed ══
    await picker.getByRole("radio", { name: PICKED, exact: true }).click();
    await page.getByRole("button", { name: `Copy from ${PICKED}`, exact: true, disabled: false }).click();
    await expect(page.getByRole("status").filter({ hasText: `Copying from ${PICKED}` })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Build", exact: true, level: 2 })).toBeFocused();
    await expect(picker).toHaveCount(0);
    await tryAgain(PICKED).click();
    await expect(row(PICKED)).toHaveText(`${PICKED}: Built 1 card`);
    for (const name of [COPY, ...RETRIED]) await expect(row(name)).toHaveText(/Didn't finish/);
    await expect(headline).toHaveText("Building 2 of 5 · 3 need you");

    // ══ ONE COPY'S OWN TRY AGAIN builds it from the pick, and no other row ══
    await tryAgain(COPY).click();
    await expect(row(COPY)).toHaveText(`${COPY}: Built 1 card`);
    for (const name of RETRIED) await expect(row(name)).toHaveText(/Didn't finish/);
    await expect(headline).toHaveText("Building 3 of 5 · 2 need you");

    // ══ RETRY ALL (NEO-1115): free once the pick is made; one press builds the two still failed ══
    await expect(ledger.getByText(PICK_FIRST, { exact: true })).toHaveCount(0);
    await expect(retryAll).toBeEnabled();
    await expect(retryAll).toHaveAccessibleDescription("");
    await expectAccessible(page, { label: "Set Up Build step: Retry all beside two failed rows" });
    await retryAll.click();
    await expect(page.getByRole("status").filter({ hasText: /^Trying 2 rows again\.$/ })).toBeVisible();
    // The press took the failed rows, and so the button, away: focus is on the headline, not lost.
    await expect(retryAll).toHaveCount(0);
    await expect(headline).toBeFocused();
    // R5: each copy is one built row, its own 7 s.
    for (const name of RETRIED) await expect(row(name)).toHaveText(`${name}: Built 1 card`);
    for (const name of [PICKED, COPY]) await expect(row(name)).toHaveText(`${name}: Built 1 card`);
    await expect(headline).toHaveText("Built 5 of 5");
    await expectAccessible(page, { label: "Set Up Build step: an empty Base, the copies built from the picked parallel" });

    // Each copy holds the picked parallel's card, in the Set Builder.
    await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();
    await expect(setBuilderReady(page)).toBeVisible();
    for (const name of [COPY, ...RETRIED]) {
      await drillToCustom(page, { ...emptyBaseSet, variantType: "Parallel", variant: name });
      await expect(page.getByRole("button", { name: `Edit card ${CARD.number}, ${CARD.name}`, exact: true })).toBeVisible();
    }
  },
);
