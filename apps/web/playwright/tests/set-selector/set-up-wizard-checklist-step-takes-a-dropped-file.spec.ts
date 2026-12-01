// NEO-707 (R1): on the Set Up wizard's Checklist step, the Official checklist panel takes a checklist
// file dropped on it, by the same door as "Upload checklist". With no checklist yet the hint reads
// "Drop or upload …"; a dropped file the reader refuses is said in the panel's alert, and a dropped
// CSV opens the "Checklist preview" of that file, whose Save makes it the set's checklist (Next
// unlocks). Once the set has its checklist the hint no longer offers the drop.
//
// R2: the drop is Playwright's own external file drop (`locator.drop`: dragenter, dragover, drop
// with a DataTransfer carrying the file), dispatched on the panel's own "Drop or upload …" hint: the
// drop target is the panel's content frame, not the region element (the preview dialog is its
// sibling), and the hint's events bubble to it. `drop` throws when nothing on the way cancels the
// dragover, so a panel that stopped taking drops fails at the drop itself. Each outcome is proved by what
// the reader says: the refusal by the alert's exact words (with the preview absent beside it), the
// accepted file by the preview naming that file and counting its section and cards, the save by the
// held Next coming free and the panel's ready hint. The transient "Reading <name>…" line is not
// asserted: a two-line text file is read in a moment and the line is cleared as the preview opens,
// so waiting on it would race the product (R10); the preview naming the dropped file is the proof
// the file was read. Browser Back from the Fetch step reopens Checklist with the checklist kept.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sud`): ONE hand-made set per attempt, `sud<token>`, under
// the REAL `Baseball` › 2024 › `Topps`, with ONE variant type titled `Base` made by hand. No
// marketplace id anywhere beneath it. The dropped CSV (one section, BASE CARDS, two rows) is saved
// as the set's checklist; nothing is built, so no card is made and no player is linked. The set, its
// Base, its checklist and its run (opening the wizard begins one) stand, per attempt, read by no
// other spec. Re-runnable without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSelection,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

/** The panel's hint with no checklist yet (the drop is offered), and once the set has one. */
const DROP_HINT = "Drop or upload .xlsx, .pdf, .csv, .tsv or .txt. One file covers the whole set.";
const READY_HINT = ".xlsx, .pdf, .csv, .tsv or .txt. One file covers the whole set.";

/** A PNG's signature: not a workbook, PDF or text file, so the reader refuses it by its bytes and name. */
const REFUSED = {
  name: "checklist-photo.png",
  mimeType: "image/png",
  buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
};

const CHECKLIST = {
  name: "set-up-drop-checklist.csv",
  mimeType: "text/csv",
  buffer: Buffer.from("card set,number,player\nBASE CARDS,1,Gunnar Henderson\nBASE CARDS,2,Colt Keith\n"),
};

test(
  "Set Up wizard — the Checklist step's Official checklist panel takes a dropped file: a refused file is said in its alert, a dropped CSV opens its preview and saves as the set's checklist (NEO-707)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SET = `sud${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: a fresh hand-made set with one type titled Base (R9) ══
    await drillToCustom(page, target);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // The door is on the set's own row, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    await page.getByRole("link", { name: "Set up this set", exact: true }).click();

    // ══ CHECKLIST STEP, NONE YET: the panel offers the drop, and Next is held ══
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    const panel = setChecklistPanel(page);
    // The hint is where the file is dropped: inside the panel's drop frame, and it says the drop.
    const dropHint = panel.getByText(DROP_HINT, { exact: true });
    await expect(dropHint).toBeVisible();
    await expect(setUpNext(page)).toHaveAttribute("aria-disabled", "true");
    const preview = page.getByRole("dialog", { name: "Checklist preview" });

    // ══ A DROPPED FILE THE READER REFUSES: said in the panel's alert, no preview ══
    await dropHint.drop({ files: REFUSED });
    await expect(panel.getByRole("alert")).toHaveText(
      `${REFUSED.name} isn’t a checklist file we can read. Choose a .xlsx, .pdf, .csv, .tsv or .txt file.`,
    );
    await expect(preview).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard: Checklist, a dropped file refused" });

    // ══ A DROPPED CSV: the preview of that file, as Upload checklist opens it ══
    await dropHint.drop({ files: CHECKLIST });
    await expect(preview).toBeVisible();
    await expect(
      preview.getByText(`${CHECKLIST.name}. Nothing in the set changes until a sync uses it.`, { exact: true }),
    ).toBeVisible();
    await expect(preview.getByText("1 section", { exact: true })).toBeVisible();
    await expect(preview.getByText("2 cards", { exact: true })).toBeVisible();
    const sections = preview.getByRole("table", { name: "Sections the checklist will save" });
    await expect(
      sections.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "BASE CARDS", exact: true }) }),
    ).toContainText("1 to 2");
    await expectAccessible(page, { within: preview, label: "Checklist preview of a dropped CSV" });

    // ══ SAVE: the dropped file is the set's checklist, so Next comes free ══
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 1 section, 2 cards.").first()).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
    // The panel now holds a checklist: the hint no longer offers the drop, and the refusal is gone.
    await expect(panel.getByText(READY_HINT, { exact: true })).toBeVisible();
    await expect(dropHint).toHaveCount(0);
    await expect(panel.getByRole("alert")).toHaveCount(0);

    // ══ BACK: the step is in the URL; Back from Fetch reopens Checklist with the checklist kept ══
    await setUpNext(page).click();
    await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
    await page.goBack();
    await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
    await expect(panel.getByText(READY_HINT, { exact: true })).toBeVisible();
    await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
  },
);
