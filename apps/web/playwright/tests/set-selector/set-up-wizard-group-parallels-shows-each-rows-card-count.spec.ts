// The Group Parallels step knows each insert's card count, shows it, and suggests by it.
//
// NEO-724 (R1; Jason, 2026-12-03: "yes lets include card count"): on the Set Up wizard's Group
// Parallels step each insert row whose card count the wizard knows shows it as plain text after
// its name ("2 cards", "1 card"), outside the row's name button, so the row's "Select <name>" box
// and "<name>" button keep their names; a row whose count is not known shows none; the Set
// Builder's own Group Parallels popup shows no counts at all.
// NEO-854 ("Require equal checklist card counts before automatic grouping"): the wizard suggests a
// parallel only when its name is the parent's name plus more words AND both counts are known and
// equal. The popup drops a suggestion only when both counts are known and differ; a missing count
// still suggests by name. A save checks an automatic grouping's counts again on the server.
//
// R2:
// - Counts, positive: every insert made from a pasted section reads its own count on its own row
//   (exact text, scoped to the row's group, so "1 card" is never a substring of another count), and
//   each row's checkbox and name button are still named for the insert alone.
// - Counts, negative, paired on the same screen: the two hand-made inserts (no checklist section, no
//   marketplace id: no count) hold no count text, and the Inserts pane holds exactly the counts of
//   the rows in it. A host that drew "0 cards" or a placeholder fails the count.
// - The wizard suggests exactly one parallel ("Accept all suggestions (1)"): Stadium Credentials
//   Autographs Black Foil (2) in the box for Stadium Credentials Autographs (2), badged Suggested.
//   Left at the top level, each for its own reason: Angry Runs Autographs (1 against Angry Runs' 2)
//   and Stadium Credentials Autographs (2 against 3), known counts that differ; the hand-made pair,
//   names that match with no counts; Glow Stars (2, as many as the signed subset), equal counts with
//   no name match (equal counts alone never establish a parallel).
// - The popup, on the same set before anything is grouped: the hand-made pair IS suggested (its
//   counts are missing, not different; it is also the proof that its names do match, so the wizard's
//   silence is the count rule's) and so is Black Foil; Angry Runs Autographs and Stadium Credentials
//   Autographs are not, and no count text shows anywhere in the dialog.
// - A count that changes under a suggestion: with Black Foil suggested in this tab, a second tab
//   adds the NEON NIGHTS section to it (Reconcile inserts, 2 cards become 4; that tab's own Group
//   Parallels reads "4 cards" and suggests nothing). Save in the first tab groups nothing: the step
//   stays open, a status says "1 insert stayed separate: its card count doesn't match.", and after a
//   reload both inserts are still at the top level. Deterministic: the wizard reads a row's linked
//   sections once per checklist and list of rows, and the second tab changes neither, so the first
//   tab still offers the suggestion when it saves.
// - A suggestion that still qualifies saves: the second tab takes NEON NIGHTS off Black Foil again
//   (2 and 2), the first tab reloads and the suggestion is back; "Save 1 change" moves the wizard on
//   to Attributes, and Back shows Black Foil under the signed subset with no Suggested badge.
// - The step is in the URL: browser Back from Group Parallels reopens Reconcile inserts, Forward
//   returns with the counts still drawn; the popup's tab returns to the step by its address.
// - On the way, Reconcile inserts is checked only with nothing pending (NEO-724, Jason 2026-12-03:
//   "Checked only when 0 pending"). Positive: Map Base, reached by Next, links its lone pre-pick and
//   Next STOPS on Reconcile inserts although the type already has rows (the hand-made inserts),
//   because the checklist's insert sections are still pending there; the shell's sr-only
//   status says "Base set linked. Moved on to Reconcile inserts." (it passed nothing). Then, with
//   every one of them made its own set (0 pending), the same Next from Map Base goes PAST Reconcile
//   inserts to Group Parallels and says "Skipped Reconcile inserts, already done."
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sgc`): ONE hand-made set per attempt, `sgc<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet, R9). Under its `Insert` type two
// hand-made inserts, `sgchand<token>` and `sgchand<token> Gold`; then a `Base` type. No marketplace id
// anywhere beneath it, so nothing is fetched and every wait is the 7 s budget (R5). The checklist is
// pasted in the wizard and KEPT: `BASE CARDS` (#1) and the seven insert sections of SECTIONS below,
// players minted from the attempt token in a sport with no lookup, no team. Reconcile inserts makes
// each insert section its own set; the second tab links NEON NIGHTS to Black Foil and unlinks it again.
// At the end Black Foil is saved as a parallel of Stadium Credentials Autographs. Nothing is built or
// deleted: the set, its rows, its checklist and its run are this attempt's alone, read by no other spec.
// Re-runnable without a re-seed.
//
// Desktop and mobile: the same step, rows and names at both widths.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCustomEntry,
  columnOption,
  columnSelection,
  customSport,
  drillToCustom,
  drillToCustomSet,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { expandReady, setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

/** Any card count a row can show ("1 card", "24 cards", "1,200 cards"), as its own text. */
const ANY_COUNT = /^\d[\d,]* cards?$/;
const SIGNED = "Stadium Credentials Autographs";
const FOIL = `${SIGNED} Black Foil`;
/** The pasted insert sections, as the inserts Reconcile makes of them and their card counts. */
const SECTIONS = [
  { section: "GLOW STARS", name: "Glow Stars", prefix: "GS", cards: 2 },
  { section: "ANGRY RUNS", name: "Angry Runs", prefix: "AR", cards: 2 },
  { section: "ANGRY RUNS AUTOGRAPHS", name: "Angry Runs Autographs", prefix: "ARA", cards: 1 },
  { section: "STADIUM CREDENTIALS", name: "Stadium Credentials", prefix: "SC", cards: 3 },
  { section: "STADIUM CREDENTIALS AUTOGRAPHS", name: SIGNED, prefix: "SCA", cards: 2 },
  { section: "STADIUM CREDENTIALS AUTOGRAPHS BLACK FOIL", name: FOIL, prefix: "SCB", cards: 2 },
  { section: "NEON NIGHTS", name: "Neon Nights", prefix: "NN", cards: 2 },
] as const;
/** What a row says: "1 card", "2 cards". */
const countText = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;
/** Every section's insert except Black Foil, which the wizard suggests under the signed subset. */
const TOP_LEVEL = SECTIONS.filter((s) => s.name !== FOIL);
const STAYED_SEPARATE = "1 insert stayed separate: its card count doesn't match.";

test(
  "Set Up wizard Group Parallels — each insert row shows its known card count and a parallel is suggested only when the counts are equal; the Set Builder popup shows no counts and drops only known mismatches (NEO-724, NEO-854)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `sgc${T}`;
    const HAND = `sgchand${T}`;
    // Its name extends the other's: a name match whose counts nobody knows.
    const HAND_GOLD = `${HAND} Gold`;
    const custom = { sport: customSport(env), year: "2026", manufacturer: "Topps", set: SET } as const;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: two hand-made inserts, then the Base (R9) ══
    await drillToCustomSet(page, env, { set: SET, variantType: "Insert" });
    for (const name of [HAND, HAND_GOLD]) await addCustomEntry(page, "Inserts", name, { confirm: "required" });
    await drillToCustom(page, custom);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // Back to the set row itself: the door is on the set, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await page.getByRole("link", { name: "Set up this set", exact: true }).click();

    // ══ CHECKLIST: the base and seven insert sections, pasted ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    const checklist = [
      "BASE CARDS",
      `1 Ada Sgcbase${T}`,
      ...SECTIONS.flatMap((s) => [
        s.section,
        ...["Bo", "Co", "Do"].slice(0, s.cards).map((first, i) => `${s.prefix}-${i + 1} ${first} Sgc${s.prefix.toLowerCase()}${T}`),
      ]),
      "",
    ].join("\n");
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview.getByRole("textbox", { name: "Paste the set's checklist" }).fill(checklist);
    await expect(preview.getByText(`${SECTIONS.length + 1} sections`, { exact: true })).toBeVisible();
    await expect(preview.getByText(`${SECTIONS.reduce((sum, s) => sum + s.cards, 1)} cards`, { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ FETCH: nothing to ask (no marketplace id) ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ MAP BASE saves its lone pre-pick, and Next STOPS on Reconcile inserts: the type has rows
    // (the hand-made inserts) but seven checklist sections are pending there, so it is not checked
    // (NEO-724, Jason 2026-12-03: "Checked only when 0 pending"). Next reads the pending count before
    // it moves (one query round trip), so the destination is awaited by auto-waiting locators. ══
    const reconcile = page.getByRole("group", { name: "Reconcile Inserts", exact: true });
    await expect(reconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    const skipNote = page.getByRole("status").filter({ hasText: /^Skipped|^Base set linked/ });
    await expect(skipNote).toHaveText("Base set linked. Moved on to Reconcile inserts.");

    // ══ RECONCILE INSERTS: the pending insert sections become their own sets ══
    for (const s of SECTIONS) {
      await reconcile
        .getByRole("button", { name: `Make its own set from checklist section: ${s.section}`, exact: true })
        .click();
    }
    await expandReady(reconcile);
    for (const s of SECTIONS) {
      await expect(reconcile.getByRole("textbox", { name: `NeonBinder set name for ${s.name}`, exact: true })).toBeVisible();
    }
    const save = setUpFooter(page).getByRole("button", { name: /^Save \d+ sets$/ });
    await expect(save).not.toHaveAttribute("aria-disabled", "true");
    await save.click();

    // ══ GROUP PARALLELS: the counts ══
    const inserts = page.getByRole("region", { name: "Inserts", exact: true });
    const row = (name: string) => inserts.getByRole("group", { name, exact: true });
    await expect(row(SECTIONS[0].name)).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    for (const s of TOP_LEVEL) {
      await expect(row(s.name).getByText(countText(s.cards), { exact: true })).toBeVisible();
      // The count sits outside the name button: the row's two controls keep the insert's name alone.
      await expect(row(s.name).getByRole("checkbox", { name: `Select ${s.name}`, exact: true })).toBeVisible();
      await expect(row(s.name).getByRole("button", { name: s.name, exact: true })).toBeVisible();
    }
    // A row whose count is not known shows none (paired with its box), and the pane holds the known counts only.
    for (const name of [HAND, HAND_GOLD]) {
      await expect(row(name).getByRole("checkbox", { name: `Select ${name}`, exact: true })).toBeVisible();
      await expect(row(name).getByText(ANY_COUNT)).toHaveCount(0);
    }
    await expect(inserts.getByText(ANY_COUNT)).toHaveCount(TOP_LEVEL.length);

    // ══ THE SUGGESTION: one name match with equal counts. The rows asserted at the top level above are
    // the other half: Angry Runs Autographs and Stadium Credentials Autographs (counts that differ), the
    // hand-made pair (counts nobody knows) and Glow Stars (an equal count, an unrelated name). ══
    const group = page.getByRole("group", { name: "Group Parallels", exact: true });
    const signedBox = group.getByRole("group", { name: `Parallels of "${SIGNED}"`, exact: true });
    const foilInSignedBox = signedBox.getByRole("group", { name: FOIL, exact: true });
    const acceptAll = group.getByRole("button", { name: /^Accept all suggestions/ });
    const expectOnlyFoilSuggested = async () => {
      await expect(foilInSignedBox.getByText("Suggested", { exact: true })).toBeVisible();
      await expect(foilInSignedBox.getByText("2 cards", { exact: true })).toBeVisible();
      await expect(acceptAll).toHaveAccessibleName("Accept all suggestions (1)");
      await expect(group.getByText("Suggested", { exact: true })).toHaveCount(1);
      await expect(row(FOIL)).toHaveCount(0);
    };
    await expectOnlyFoilSuggested();
    await expectAccessible(page, { label: "Set Up wizard: Group Parallels, rows with card counts and one suggestion" });

    // The step is in the URL: Back reopens Reconcile inserts, Forward returns with the counts.
    await page.goBack();
    await expect(reconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await page.goForward();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(row(SECTIONS[0].name).getByText(countText(SECTIONS[0].cards), { exact: true })).toBeVisible();

    // ══ NOTHING PENDING NOW: the same Next from Map Base goes past Reconcile inserts ══
    // Footer Back twice (Back never saves or moves on by itself; the pending suggestion makes the first
    // one ask, and discarding it saves nothing), then Map Base's own Next with its pick unchanged:
    // Reconcile inserts has rows and 0 pending, so it is checked and Next skips it (and the skipped
    // Reconcile parallels: no Parallel type) to Group Parallels.
    const discard = page
      .getByRole("dialog", { name: "Discard 1 pending move?", exact: true })
      .getByRole("button", { name: "Discard 1 pending move", exact: true });
    await setUpFooter(page).getByRole("button", { name: "Back", exact: true }).click();
    await discard.click();
    await expect(reconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await setUpFooter(page).getByRole("button", { name: "Back", exact: true }).click();
    const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await expect(mapBase.getByRole("option", { name: "Checklist base section: BASE CARDS" })).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();
    await expect(row(SECTIONS[0].name).getByText(countText(SECTIONS[0].cards), { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(skipNote).toHaveText("Skipped Reconcile inserts, already done.");
    await expectOnlyFoilSuggested();
    const groupStepUrl = page.url();

    // ══ THE SET BUILDER'S POPUP: the same rows, no counts; only a known mismatch is dropped ══
    await drillToCustom(page, { ...custom, variantType: "Insert" });
    const popup = page.getByRole("dialog", { name: "Group Parallels" });
    await page.getByRole("button", { name: "Group Parallels" }).click();
    await expect(popup.getByText(/Drag inserts under a parent/)).toBeVisible();
    for (const name of [HAND, HAND_GOLD, ...SECTIONS.map((s) => s.name)]) {
      await expect(popup.getByRole("checkbox", { name: `Select ${name}`, exact: true })).toBeVisible();
    }
    const popupInserts = popup.getByRole("region", { name: "Inserts", exact: true });
    for (const [parent, child] of [[HAND, HAND_GOLD], [SIGNED, FOIL]]) {
      const suggested = popup
        .getByRole("group", { name: `Parallels of "${parent}"`, exact: true })
        .getByRole("group", { name: child, exact: true });
      await expect(suggested.getByText("Suggested", { exact: true })).toBeVisible();
    }
    await expect(popup.getByRole("button", { name: "Accept all suggestions (2)", exact: true })).toBeVisible();
    await expect(popup.getByText("Suggested", { exact: true })).toHaveCount(2);
    for (const s of TOP_LEVEL) {
      await expect(popupInserts.getByRole("group", { name: s.name, exact: true })).toBeVisible();
    }
    await expect(popup.getByText(ANY_COUNT)).toHaveCount(0);
    await expectAccessible(page, { within: popup, label: "Set Builder Group Parallels popup, suggestions without counts" });
    // Cancel asks before it drops pending suggestions; nothing has been saved.
    await popup.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Discard 2 pending moves", exact: true }).click();
    await expect(popup).toBeHidden();

    // ══ A COUNT THAT CHANGES UNDER A SUGGESTION: the save checks it again ══
    await page.goto(groupStepUrl);
    await expect(row(SECTIONS[0].name)).toBeVisible({ timeout: LAUNCH_GATE });
    await expectOnlyFoilSuggested();

    // A second tab, on Reconcile inserts: NEON NIGHTS is picked back out and added to Black Foil (2 + 2).
    // Four, not three: three would equal Stadium Credentials, whose name Black Foil also extends.
    const other = await page.context().newPage();
    const insertsStepUrl = new URL(groupStepUrl);
    insertsStepUrl.searchParams.set("step", "inserts");
    await other.goto(insertsStepUrl.toString());
    const otherReconcile = other.getByRole("group", { name: "Reconcile Inserts", exact: true });
    // A cold load of the app in a new tab: the launch gate (R4).
    await expect(otherReconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible({
      timeout: LAUNCH_GATE,
    });
    await expandReady(otherReconcile);
    await otherReconcile
      .getByRole("button", { name: "Remove checklist section NEON NIGHTS from Neon Nights", exact: true })
      .click();
    await otherReconcile.getByRole("button", { name: "Checklist NEON NIGHTS", exact: true }).click();
    await otherReconcile.getByRole("button", { name: `Add NEON NIGHTS to this set, ${FOIL}`, exact: true }).click();
    await expect(
      otherReconcile.getByRole("button", { name: `Remove checklist section NEON NIGHTS from ${FOIL}`, exact: true }),
    ).toBeVisible();
    const otherSave = setUpFooter(other).getByRole("button", { name: /^Save \d+ sets$/ });
    await expect(otherSave).not.toHaveAttribute("aria-disabled", "true");
    await otherSave.click();
    // Saved, its Next lands on Group Parallels: Black Foil's four cards equal no one's.
    await expect(other).toHaveURL(/[?&]step=group(&|$)/);
    const otherInserts = other.getByRole("region", { name: "Inserts", exact: true });
    await expect(
      otherInserts.getByRole("group", { name: FOIL, exact: true }).getByText("4 cards", { exact: true }),
    ).toBeVisible();
    await expect(other.getByRole("button", { name: /^Accept all suggestions/ })).toHaveCount(0);

    // The first tab still holds the suggestion it made; its save leaves the pair separate and says so.
    await expectOnlyFoilSuggested();
    const saveGrouping = setUpFooter(page).getByRole("button", { name: "Save 1 change", exact: true });
    await expect(saveGrouping).not.toHaveAttribute("aria-disabled", "true");
    await saveGrouping.click();
    await expect(page.getByRole("status").filter({ hasText: "stayed separate" })).toHaveText(STAYED_SEPARATE);
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(row(SIGNED)).toBeVisible();
    await expect(row(FOIL)).toBeVisible();
    await expect(acceptAll).toHaveCount(0);

    // Read afresh from the server: both are still inserts of their own.
    await page.reload();
    await expect(row(FOIL).getByText("4 cards", { exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(row(SIGNED).getByText("2 cards", { exact: true })).toBeVisible();
    await expect(signedBox.getByRole("group", { name: FOIL, exact: true })).toHaveCount(0);
    await expect(acceptAll).toHaveCount(0);

    // ══ THE COUNTS AGREE AGAIN: the suggestion comes back, and this time the save keeps it ══
    // The second tab goes Back to Reconcile inserts (nothing pending, so it asks nothing) and takes
    // NEON NIGHTS off Black Foil: 2 and 2.
    await setUpFooter(other).getByRole("button", { name: "Back", exact: true }).click();
    await expect(otherReconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expandReady(otherReconcile);
    const foilNights = otherReconcile.getByRole("button", {
      name: `Remove checklist section NEON NIGHTS from ${FOIL}`,
      exact: true,
    });
    await foilNights.click();
    await expect(foilNights).toHaveCount(0);
    await expect(otherSave).not.toHaveAttribute("aria-disabled", "true");
    await otherSave.click();
    await expect(other).toHaveURL(/[?&]step=group(&|$)/);
    await expect(other.getByRole("button", { name: "Accept all suggestions (1)", exact: true })).toBeVisible();
    await other.close();

    await page.reload();
    await expect(row(SIGNED)).toBeVisible({ timeout: LAUNCH_GATE });
    await expectOnlyFoilSuggested();
    await expect(saveGrouping).not.toHaveAttribute("aria-disabled", "true");
    await saveGrouping.click();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    // Back reopens Group Parallels: Black Foil is the signed subset's parallel, saved, no longer a suggestion.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(foilInSignedBox.getByRole("checkbox", { name: `Select ${FOIL}`, exact: true })).toBeVisible();
    await expect(row(FOIL)).toHaveCount(0);
    await expect(group.getByText("Suggested", { exact: true })).toHaveCount(0);
    await expect(acceptAll).toHaveCount(0);
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
  },
);
