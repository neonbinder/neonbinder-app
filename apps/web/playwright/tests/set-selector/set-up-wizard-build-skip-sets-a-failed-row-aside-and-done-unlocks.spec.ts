// NEO-681 (R1; Jason, 2026-11-28: "a pink 'Skip' button next to Try Again that would let us click
// down and close out and that variant just doesn't get built"): on the Set Up wizard's Build step a
// row that did not finish offers a pink Skip right after Try again; Skip sets the row aside (it reads
// "Skipped", with no button), the headline counts it ("· N skipped") and stops counting it as needing
// you, focus moves to the next row that needs you (else the ledger's headline), Done unlocks once
// every row is built or skipped, and the skip is stored (a reload still reads it).
//
// R2: the failed rows are proved by their whole line (name, "Didn't finish." and the build's own
// refusal, then "Try again" and "Skip" in that order) and their two named buttons; a built row has
// no Skip (the page holds exactly as many Skips as failed rows, and each built row has no button at
// all). Pink is read as painted (`neon-pink-text`, dark mode, the suite's pin), Try again beside it
// is not pink. Each Skip is proved by the row's line, its buttons gone (paired with that positive),
// the headline's own words and where focus lands. Done is held while a row fails and usable after.
// A reload re-reads the jobs from the server. Done opens the Set Builder on the set (its URL, not
// Sets to Build: the wizard was opened from the Set Builder's door, NEO-872); Back returns to the
// Build step (the step is in the URL), still skipped.
//
// HOW A ROW FAILS, with no product hook (the failing build is real): the insert `skshost<T>` is
// made by hand under `Insert` with NO checklist section and no marketplace id, so its own build
// commits nothing and reads "Built 0 cards" (production's empty-commit branch). Its two
// sub-variants (moved under it with Group Parallels) are parallels built FROM it, and a parallel
// build refuses a source with no cards ("<host> has no cards yet — save its checklist first",
// `blockedSourceHasNoCards`), which the ledger shows as a failed row. NOT COVERED HERE: a skip
// that carries a queued parallel with it. That needs a CHECKLIST job to fail, which on a set with
// no marketplace id has no path (only a marketplace side failing gets there); the demo
// (/demo/set-up?step=build, "Pitch Perfect") is where that half is seen.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sks`): ONE hand-made set per attempt, `sks<token>`, under the
// REAL `Baseball` › 2024 › `Topps` (its one Base card links a catalogue player, so the Base builds
// clean and the Base row is Built, not waiting on Tidy Up). Under `Insert`: `skshost<T>`, with
// `sksgold<T>` and `sksred<T>` moved under it; then a `Base` type. No marketplace id anywhere
// beneath it, so nothing is fetched and every wait is the 7 s budget (R5). The checklist is pasted
// (one section, BASE CARDS: `1` Gunnar Henderson, No Team; the seed holds the name once, read only).
// The one card is DELETED at the end so no catalogue player keeps a card here; the set, its rows,
// its checklist and its run stand (per attempt, read by no other spec). Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCustomEntry,
  columnOption,
  columnSelection,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { buildResults, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

/** `neon-pink-text` in dark mode (app/theme.css), the ink of an outline pink NeonButton at rest. */
const PINK_INK = "rgb(255, 64, 163)";
const CARD = { number: "1", player: "Gunnar Henderson" } as const;

test(
  "Set Up wizard Build — a failed row's pink Skip, beside Try again, sets it aside: it reads Skipped, the headline counts it, focus moves on, Done unlocks, and a reload keeps it (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `sks${T}`;
    const HOST = `skshost${T}`;
    const GOLD = `sksgold${T}`;
    const RED = `sksred${T}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const refusal = `Blocked — ${HOST} has no cards yet — save its checklist first`;

    const results = buildResults(page);
    const row = (name: string) => results.getByRole("listitem").filter({ hasText: new RegExp(`^${name}: `) });
    const tryAgain = (name: string) => results.getByRole("button", { name: `Try again for ${name}`, exact: true });
    const skip = (name: string) => results.getByRole("button", { name: `Skip ${name}`, exact: true });
    const anySkip = results.getByRole("button", { name: /^Skip / });
    // The ledger's headline: the paragraph that names the region (its sr-only live copy is a status).
    const ledger = page.getByRole("region", { name: /^Buil(t|ding) \d+ of \d+/ });
    const headline = (words: string) => ledger.getByRole("paragraph").filter({ hasText: new RegExp(`^${words}$`) });
    const done = setUpNext(page, "Done");

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: an Insert host with no checklist and two sub-variants, then the Base (R9) ══
    await drillToCustom(page, { ...target, variantType: "Insert" });
    for (const name of [HOST, GOLD, RED]) {
      await addCustomEntry(page, "Inserts", name, { confirm: "required" });
    }
    const grouping = page.getByRole("dialog", { name: "Group Parallels" });
    await page.getByRole("button", { name: "Group Parallels" }).click();
    await expect(grouping.getByText(/Drag inserts under a parent/)).toBeVisible();
    await grouping.getByRole("checkbox", { name: `Select ${GOLD}` }).click();
    await grouping.getByRole("checkbox", { name: `Select ${RED}` }).click();
    await expect(grouping.getByText("2 selected", { exact: true })).toBeVisible();
    await grouping.getByText(`Parallels of "${HOST}"`).click();
    await expect(grouping.getByText("2 promotions, 0 demotions")).toBeVisible();
    await grouping.getByRole("button", { name: "Save 2 changes" }).click();
    await expect(grouping).toBeHidden();

    await drillToCustom(page, target);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // Back to the set row itself: the door is on the set, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await page.getByRole("link", { name: "Set up this set", exact: true }).click();

    // ══ THE WIZARD TO BUILD: a one-card Base checklist, every other step unchanged ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill(`BASE CARDS\n${CARD.number} ${CARD.player} - No Team\n`);
    await expect(preview.getByText("1 card", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    const press = async (name = "Next") => {
      await expect(setUpNext(page, name), `"${name}" is usable`).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page, name).click();
    };
    await press();
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await press();
    // NEO-724: Map Base, reached by Next, saves its one pre-pick (BASE CARDS) itself and goes on, and
    // Next goes past every step the rail shows checked: Reconcile inserts is (the Insert type holds the
    // host), Reconcile parallels is skipped (no Parallel type), so it lands on Group Parallels, where
    // there is nothing to change (the inserts are hand-made).
    await expect(page).toHaveURL(/[?&]step=group(&|$)/);
    await expect(page.getByRole("heading", { name: "Group Parallels" }).first()).toBeVisible();
    await press();
    await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
    await press("Build it");

    // ══ BUILD: the Base and the host build; both sub-variants fail on the empty host ══
    // The rows build in turn (one checklist job at a time, a parallel after its source), so each is
    // awaited as its own step (R5: 7 s each).
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    await expect(row("Base")).toHaveText("Base: Built 1 card");
    await expect(row(HOST)).toHaveText(`${HOST}: Built 0 cards`);
    await expect(row(GOLD)).toHaveText(new RegExp(`^${GOLD}: Didn't finish\\. ${refusal}\\s*Try again\\s*Skip$`));
    await expect(row(RED)).toHaveText(new RegExp(`^${RED}: Didn't finish\\. ${refusal}\\s*Try again\\s*Skip$`));
    // Skip only on a failed row: two Skips for two failed rows; the built rows have no button.
    await expect(anySkip).toHaveCount(2);
    await expect(row("Base").getByRole("button")).toHaveCount(0);
    await expect(row(HOST).getByRole("button")).toHaveCount(0);
    await expect(tryAgain(GOLD)).toBeVisible();
    // Pink, beside a Try again that is not.
    await expect(skip(GOLD)).toHaveCSS("color", PINK_INK);
    await expect(tryAgain(GOLD)).not.toHaveCSS("color", PINK_INK);
    await expect(headline("Building 2 of 4 · 2 need you")).toBeVisible();
    await expect(done).toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { within: ledger, label: "Set Up Build: two failed rows, each with Skip" });

    // ══ SKIP ONE: it reads Skipped, the headline counts it, focus goes to the other failed row ══
    await skip(GOLD).click();
    await expect(row(GOLD)).toHaveText(`${GOLD}: Skipped`);
    await expect(row(GOLD).getByRole("button")).toHaveCount(0);
    await expect(headline("Building 2 of 4 · 1 need you · 1 skipped")).toBeVisible();
    await expect(tryAgain(RED)).toBeFocused();
    await expect(row(RED)).toHaveText(new RegExp(`^${RED}: Didn't finish\\. ${refusal}\\s*Try again\\s*Skip$`));
    await expect(done).toHaveAttribute("aria-disabled", "true");

    // ══ SKIP THE LAST: every row built or skipped, focus on the headline, Done unlocks ══
    await skip(RED).click();
    await expect(row(RED)).toHaveText(`${RED}: Skipped`);
    await expect(anySkip).toHaveCount(0);
    await expect(headline("Built 2 of 4 · 2 skipped")).toBeFocused();
    await expect(done).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { within: ledger, label: "Set Up Build: finished, two rows skipped" });

    // ══ STORED: a reload re-reads the jobs, still skipped ══
    await page.reload();
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    await expect(row(GOLD)).toHaveText(`${GOLD}: Skipped`);
    await expect(row(RED)).toHaveText(`${RED}: Skipped`);
    await expect(row("Base")).toHaveText("Base: Built 1 card");
    await expect(headline("Built 2 of 4 · 2 skipped")).toBeVisible();
    await expect(anySkip).toHaveCount(0);
    await done.click();

    // ══ DONE opens the Set Builder; Back returns to the Build step, still skipped ══
    // NEO-872: the wizard was opened from the Set Builder's own door (no `from=sets-to-build`), so Done
    // goes to the Set Builder on the set's drill path, never to Sets to Build.
    await expect(page).toHaveURL(/\/catalog\/set-builder\?(.*&)?set=[^&]+/);
    await expect(setBuilderReady(page)).toBeVisible();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await page.goBack();
    await expect(setUpStepHeading(page, "Build")).toBeVisible();
    await expect(row(GOLD)).toHaveText(`${GOLD}: Skipped`);
    await page.goForward();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();

    // Tidy: the card names a catalogue player, so it goes (the set and its run stand). Production's
    // Set Builder offers Map Base on a Base no marketplace links; Cancel writes nothing.
    await columnOption(page, "Variant Types", "Base").click();
    const picker = page.getByRole("dialog", { name: "Select Base Set" });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(picker).toBeHidden();
    await expect(editCardButton(page, CARD.number)).toBeVisible();
    await deleteCardButton(page, CARD.number).click();
    await confirmDeleteCardButton(page, CARD.number).click();
    await expect(editCardButton(page, CARD.number)).toHaveCount(0);
  },
);
