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
// BaseParallelsBuildSection: PICK_SOURCE_QUESTION; BuildStep: PICK_PARALLEL_FIRST_TEXT.
const QUESTION = "Which parallel do the others copy from?";
const PICK_FIRST = "Pick a parallel to copy from first.";

test(
  "Set Up wizard builds a set with no Base: Map Base is not in this set, Build asks which parallel the others copy from, and the build starts from the pick (NEO-791)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `snb${T}`;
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
  },
);
