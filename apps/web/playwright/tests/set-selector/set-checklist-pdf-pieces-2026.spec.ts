// NEO-1131: a SET's official checklist reads the "Card Type" + "Variation" columns layout.
// The committed file (fixtures/checklists/2026-pieces-of-the-past-historical-premium.pdf, the
// publisher's own 2026 Pieces of the Past Historical Premium checklist) prints one line per card:
// its card type, then up to nine columns all headed "Variation". Each card type is a section and
// each of its variations a parallel section, with the "/n" off the name.
//
// The walk:
//   1. Upload on the SET: the preview shows 104 sections, 5,780 cards (13 card types and their 91
//      variations; 640 cards printed), nothing skipped, and no "/n" in any section's name. The
//      same column is Red /100 on a Base card and Black /50 on a relic: "Base Red" and "Single
//      Relic Black" each hold their own card type's numbers. Save.
//   2. Remove the checklist.
// The print runs themselves are not on this screen: card-type-variation-layout.test.ts pins each
// section's, and set-checklist-foil-colour-pro-set-metal proves a row's run reaches its variant.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `ppa`): ONE hand-made set per attempt, `ppa<token>`, under
// `E2E Test Sport <w>` › 2026 › Topps (drillToCustom, up to the set). No marketplace id, and
// nothing is synced: no card, player or team is written. The checklist is removed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { customSport, drillToCustom, openAttributesPanel, setBuilderReady } from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";

const FILE = "2026-pieces-of-the-past-historical-premium.pdf";
const PDF = new URL(`../../fixtures/checklists/${FILE}`, import.meta.url).pathname;

test(
  "Set checklist — a PDF with a Card Type column and many Variation columns reads as Base, its inserts and each one's parallels (NEO-1131)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const set = `ppa${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport: customSport(env), year: "2026", manufacturer: "Topps", set });

    // ══ 1. UPLOAD ON THE SET ══
    await openAttributesPanel(page);
    const panel = setChecklistPanel(page);
    await expect(panel).toBeVisible();
    // R2 precondition: a fresh per-attempt set holds no checklist yet.
    await expect(panel.getByText(/^Got the official checklist\?/)).toBeVisible();
    await panel.getByLabel("Upload checklist").setInputFiles(PDF);

    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(preview).toBeVisible();
    await expect(preview.getByText("104 sections", { exact: true })).toBeVisible();
    await expect(preview.getByText("5,780 cards", { exact: true })).toBeVisible();
    const sections = preview.getByRole("table", { name: "Sections the checklist will save" });
    for (const [name, cards, numbers] of [
      ["Base", "300", "1 to 300"],
      ["Base Red", "300", "1 to 300"],
      ["Single Relic", "100", "301 to 400"],
      ["Single Relic Black", "100", "301 to 400"],
    ] as const) {
      const row = sections.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
      await expect(row.getByRole("cell")).toHaveText([cards, numbers]);
    }
    await expect(sections.getByRole("rowheader")).toHaveCount(104);
    // The "/100" of "Red /100" is the print run, never part of the parallel's name.
    await expect(sections.getByRole("rowheader", { name: /\/\s*\d/ })).toHaveCount(0);
    // Every printed line was read, the names stacked over several lines included.
    await expect(preview.getByRole("heading", { level: 3, name: "Skipped lines (0)", exact: true })).toBeVisible();
    await expect(preview.getByText("None. Every line made it.", { exact: true })).toBeVisible();
    await expectAccessible(page, { within: preview, label: "Checklist preview of a Card Type and Variation PDF" });

    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 104 sections, 5,780 cards.")).toBeVisible();
    await expect(panel.getByText(FILE, { exact: true })).toBeVisible();

    // ══ 2. REMOVE ══
    await panel.getByRole("button", { name: "Remove checklist" }).click();
    const removeConfirm = page.getByRole("dialog", { name: "Remove this set's checklist?" });
    await expect(removeConfirm).toBeVisible();
    await removeConfirm.getByRole("button", { name: "Yes, remove it" }).click();
    await expect(removeConfirm).toBeHidden();
    await expect(page.getByText("Checklist removed.")).toBeVisible();
    await expect(panel.getByText(/^Got the official checklist\?/)).toBeVisible();
  },
);
