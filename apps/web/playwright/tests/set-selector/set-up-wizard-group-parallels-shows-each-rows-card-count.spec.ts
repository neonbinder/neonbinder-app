// NEO-724 (R1; Jason, 2026-12-03: "yes lets include card count"): on the Set Up wizard's Group
// Parallels step each insert row whose card count the wizard knows shows it as plain text after
// its name ("2 cards", "1 card"), outside the row's name button, so the row's "Select <name>" box
// and "<name>" button keep their names; a row whose count is not known shows none; the Set
// Builder's own Group Parallels popup shows no counts at all.
//
// R2:
// - Positive: the two inserts made from the pasted checklist's sections read "2 cards" and "1 card"
//   on their own rows (exact text, scoped to the row's group, so "1 card" is never a substring of
//   another count), and each row's checkbox and name button are still named for the insert alone.
// - Negative, paired on the same screen: the hand-made insert (no checklist section, no
//   marketplace id: no count) holds no count text, and the Inserts pane holds exactly the two
//   counts. A host that drew "0 cards" or a placeholder fails the count.
// - Popup: the Set Builder's Group Parallels on the same set lists the same rows (their checkboxes)
//   and no count text anywhere in the dialog.
// - The step is in the URL: browser Back from Group Parallels reopens Reconcile inserts, Forward
//   returns with the counts still drawn.
// - On the way, Reconcile inserts is checked only with nothing pending (NEO-724, Jason 2026-12-03:
//   "Checked only when 0 pending"). Positive: Map Base, reached by Next, links its lone pre-pick and
//   Next STOPS on Reconcile inserts although the type already has a row (the hand-made insert),
//   because the checklist's GLOW STARS and NEON NIGHTS are still pending there; the shell's sr-only
//   status says "Base set linked. Moved on to Reconcile inserts." (it passed nothing). Then, with
//   both sections made into sets (0 pending), the same Next from Map Base goes PAST Reconcile
//   inserts to Group Parallels and says "Skipped Reconcile inserts, already done."
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sgc`): ONE hand-made set per attempt, `sgc<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet, R9). Under its `Insert` type one
// hand-made insert, `sgchand<token>`; then a `Base` type. No marketplace id anywhere beneath it, so
// nothing is fetched and every wait is the 7 s budget (R5). The checklist is pasted in the wizard
// and KEPT: `BASE CARDS` (#1), `GLOW STARS` (#GS-1, #GS-2) and `NEON NIGHTS` (#NN-1), players
// minted from the attempt token in a sport with no lookup, no team. Reconcile inserts makes the two
// insert sections their own sets ("Glow Stars", "Neon Nights"). Nothing is built and nothing is
// deleted: the set, its rows, its checklist and its run are this attempt's alone, read by no other
// spec. Re-runnable without a re-seed.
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
const SECTIONS = [
  { section: "GLOW STARS", name: "Glow Stars", numbers: ["GS-1", "GS-2"], count: "2 cards" },
  { section: "NEON NIGHTS", name: "Neon Nights", numbers: ["NN-1"], count: "1 card" },
] as const;

test(
  "Set Up wizard Group Parallels — each insert row shows its known card count after its name, a row with none shows nothing, and the Set Builder popup shows no counts (NEO-724)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `sgc${T}`;
    const HAND = `sgchand${T}`;
    const custom = { sport: customSport(env), year: "2026", manufacturer: "Topps", set: SET } as const;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: one hand-made insert, then the Base (R9) ══
    await drillToCustomSet(page, env, { set: SET, variantType: "Insert" });
    await addCustomEntry(page, "Inserts", HAND, { confirm: "required" });
    await drillToCustom(page, custom);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // Back to the set row itself: the door is on the set, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await page.getByRole("link", { name: "Set up this set", exact: true }).click();

    // ══ CHECKLIST: three sections, pasted ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    const checklist = [
      "BASE CARDS",
      `1 Ada Sgcbase${T}`,
      ...SECTIONS.flatMap((s) => [
        s.section,
        ...s.numbers.map((n, i) => `${n} ${"BC"[i]}o Sgc${s.section.split(" ")[0].toLowerCase()}${T}`),
      ]),
      "",
    ].join("\n");
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview.getByRole("textbox", { name: "Paste the set's checklist" }).fill(checklist);
    await expect(preview.getByText("3 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("4 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ FETCH: nothing to ask (no marketplace id) ══
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();

    // ══ MAP BASE saves its lone pre-pick, and Next STOPS on Reconcile inserts: the type has a row
    // (the hand-made insert) but two checklist sections are pending there, so it is not checked
    // (NEO-724, Jason 2026-12-03: "Checked only when 0 pending"). Next reads the pending count before
    // it moves (one query round trip), so the destination is awaited by auto-waiting locators. ══
    const reconcile = page.getByRole("group", { name: "Reconcile Inserts", exact: true });
    await expect(reconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    const skipNote = page.getByRole("status").filter({ hasText: /^Skipped|^Base set linked/ });
    await expect(skipNote).toHaveText("Base set linked. Moved on to Reconcile inserts.");

    // ══ RECONCILE INSERTS: the two pending insert sections become their own sets ══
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
    for (const s of SECTIONS) {
      await expect(row(s.name).getByText(s.count, { exact: true })).toBeVisible();
      // The count sits outside the name button: the row's two controls keep the insert's name alone.
      await expect(row(s.name).getByRole("checkbox", { name: `Select ${s.name}`, exact: true })).toBeVisible();
      await expect(row(s.name).getByRole("button", { name: s.name, exact: true })).toBeVisible();
    }
    // A row whose count is not known shows none (paired with its box), and the pane holds the two counts only.
    await expect(row(HAND).getByRole("checkbox", { name: `Select ${HAND}`, exact: true })).toBeVisible();
    await expect(row(HAND).getByText(ANY_COUNT)).toHaveCount(0);
    await expect(inserts.getByText(ANY_COUNT)).toHaveText(SECTIONS.map((s) => s.count));
    await expectAccessible(page, { label: "Set Up wizard: Group Parallels, rows with card counts" });

    // The step is in the URL: Back reopens Reconcile inserts, Forward returns with the counts.
    await page.goBack();
    await expect(reconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await page.goForward();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(row(SECTIONS[0].name).getByText(SECTIONS[0].count, { exact: true })).toBeVisible();

    // ══ NOTHING PENDING NOW: the same Next from Map Base goes past Reconcile inserts ══
    // Footer Back twice (Back never saves or moves on by itself), then Map Base's own Next with its
    // pick unchanged: Reconcile inserts has rows and 0 pending, so it is checked and Next skips it
    // (and the skipped Reconcile parallels: no Parallel type) to Group Parallels.
    await setUpFooter(page).getByRole("button", { name: "Back", exact: true }).click();
    await expect(reconcile.getByRole("heading", { name: "Reconcile Inserts", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
    await setUpFooter(page).getByRole("button", { name: "Back", exact: true }).click();
    const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await expect(mapBase.getByRole("option", { name: "Checklist base section: BASE CARDS" })).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    await setUpNext(page).click();
    await expect(row(SECTIONS[0].name).getByText(SECTIONS[0].count, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(skipNote).toHaveText("Skipped Reconcile inserts, already done.");

    // ══ THE SET BUILDER'S POPUP: the same rows, no counts ══
    await drillToCustom(page, { ...custom, variantType: "Insert" });
    const grouping = page.getByRole("dialog", { name: "Group Parallels" });
    await page.getByRole("button", { name: "Group Parallels" }).click();
    await expect(grouping.getByText(/Drag inserts under a parent/)).toBeVisible();
    for (const name of [HAND, ...SECTIONS.map((s) => s.name)]) {
      await expect(grouping.getByRole("checkbox", { name: `Select ${name}`, exact: true })).toBeVisible();
    }
    await expect(grouping.getByText(ANY_COUNT)).toHaveCount(0);
    await grouping.getByRole("button", { name: "Cancel" }).click();
    await expect(grouping).toBeHidden();
  },
);
