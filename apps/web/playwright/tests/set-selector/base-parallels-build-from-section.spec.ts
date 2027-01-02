// Origin: .maestro/flows/set-selector/base-parallels-build-from-section.yaml (Maestro suite retired in NEO-341; see git history)
// Sole writer of the 2024 Topps Chrome base set's parallels build.
//
// NEO-752 — A COLLECTED PARALLEL ONLY GETS ITS NEW CARDS. Jason, 2026-12-07:
// "If there are any listings associated with a card then we should not do a
// full rebuild, rather we should query all marketplaces and see if there are
// any additional new cards to add and only add those." The fixture is the
// parallel this spec has just rebuilt: the worker's own account marks one of
// its cards Have through the real /collection. The section then names that
// parallel as one that only gets new cards (and nothing is blocked), the replace
// confirm leaves it out of its count, and a second run, stopped after that
// parallel, checks it instead of rebuilding it: "No new cards", and the
// parallel's card total is what it was. There is nothing for it to add because
// of NEO-917: the first run already kept the marketplace's own cards. The copy
// is removed through the card drawer before the spec ends (R7, self-cleaning; a
// `finally` so a red body still lets go of it), and with it gone the parallel's
// own row offers "Rebuild from Base" again in place of "Check for new cards".
//
// NEO-917 — A BUILD KEEPS THE MARKETPLACE'S OWN CARDS. A card the parallel's
// marketplace lists and no Base card claims is added as a card of the parallel.
// The first run's line says how many (", N added that Base doesn't have"), the
// line opens onto them under "Added (N)", and the line's leading count is the
// parallel's total, copies and added cards together (NEO-1107). Which parallel is built first is the seed's order, so N is
// read off the line; a parallel whose marketplace lists only Base's cards says
// nothing and shows no Added list. 2026 Bowman's Chrome, which always has two,
// pins the exact case (inventory-bsc-listing-2026-bowman-chrome-prefix).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSearch,
  drillToSet,
  followParallelBuild,
  parallelBuildEndHeading,
  pick,
  setBuilderReady,
} from "../../support/set-builder";
import {
  TOPPS_CHROME_2024,
  confirmRemoved,
  countOf,
  drillToCollectorChecklist,
  ordinaryBaseRows,
  shortNameOf,
  type CollectorSet,
} from "../../support/collection";

/** NEO-752 — the section's summary sentence naming the one collected parallel. */
const addOnlySentence = (parallel: string) => `${parallel} is in a collection, so it only gets new cards.`;
/** Any form of that sentence (named or counted, one or many), for its absence. */
const ANY_ADD_ONLY_SENTENCE = / (is|are) in a collection, so (it|they) only gets? new cards\./;

test(
  "2024 Topps Chrome Parallel — Build the base set's parallels from Base, stop after one, the copy's title names its parallel, and a collector's copy makes that parallel's run check for new cards, never rebuild (NEO-321, NEO-752, NEO-917)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    // Live, SportLots contributes 41 parallels; paused, only BSC's count is known to be non-zero.
    const total = env.SL_PAUSED ? "[0-9]+" : "41";

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    await drillToSet(page, env);
    await pick(page, "Variant Types", "Parallel", { search: false });

    const section = page.getByRole("region", { name: "Parallels of Base" });
    const build = section.getByRole("button", { name: new RegExp(`^Build ${total} parallels from Base$`) });
    await expect(section).toBeVisible();
    await expect(build).toBeVisible();
    // Nothing is blocked yet, and no parallel holds a collector's card: the
    // seed's parallels are all rebuilt by a run (NEO-752).
    await expect(section.getByText(/ — blocked: /)).toHaveCount(0);
    await expect(section.getByText(ANY_ADD_ONLY_SENTENCE)).toHaveCount(0);
    await expectAccessible(page, { label: "Parallel column with the Build from Base section" });
    const parallels = await countOf(build, /^Build ([0-9]+) parallels from Base$/);
    await build.click();

    // Parallels that already hold cards ask before they are replaced.
    await expect(
      page.getByText(new RegExp(`Replace the cards on [1-9][0-9]* of ${parallels} parallels with fresh copies of Base.s\\?`)),
    ).toBeVisible();
    await expectAccessible(page, { label: "Replace cards confirmation" });
    await page.getByRole("button", { name: "Replace and build" }).click();

    await page.getByRole("button", { name: "Stop after this one" }).click();
    // The press is said at once, before the parallel in flight returns (R5: 7 s).
    await expect(page.getByRole("button", { name: "Stopping after this one…" })).toBeVisible();
    // Building a parallel fetches its checklist from BSC (the fake, NEO-552) before writing
    // it, under the "Waiting on BuySportsCards" line. NEO-577 (Jason, 2026-12-08): the run is
    // followed tick by tick, each its own 7 s plus BSC's seconds (GUIDE R5), to its end.
    await followParallelBuild(page, "Base", { what: "the parallel build stopping after one" });
    // The longest name in the set, on a card numbered to 199 (BSC prints the run,
    // NEO-1107): its title has to leave the team out (NEO-1099), so Card titles
    // opens on that one card. The other 299 fit.
    const titles = page.getByRole("dialog", { name: "Card titles" });
    await expect(titles).toBeVisible();
    await expect(titles.getByText("1 title", { exact: true })).toBeVisible();
    await expect(titles.getByRole("textbox", { name: "Title for #65 Christian Encarnacion-Strand", exact: true })).toHaveValue(
      /^2024 Topps Chrome .+ Christian Encarnacion-Strand #65 \/199 RC$/,
    );
    await expect(titles.getByText("Cincinnati Reds", { exact: true })).toBeVisible();
    await expectAccessible(page, { label: "Card titles after the Base parallels build" });
    await titles.getByRole("button", { name: "Not now", exact: true }).click();
    await expect(titles).toBeHidden();

    await expect(page.getByRole("heading", { name: `Base parallels — stopped after 1 of ${parallels}` })).toBeVisible();
    await expectAccessible(page, { label: "Base parallels build stopped after one" });

    // The ledger names the one parallel that was built.
    const built = page.getByText(/^.+ — (Built|Rebuilt) [1-9][0-9]* cards?(, .+)?$/).first();
    await expect(built).toBeVisible();
    // "Not now" wrote nothing: the line and the ticker still name the one title.
    await expect(built).toContainText(/, 1 title needs a fix/);
    await expect(page.getByRole("button", { name: "Fix 1 card title", exact: true })).toBeVisible();
    const builtLine = (await built.textContent()) ?? "";
    const parallel = builtLine.split(" — ")[0].trim();
    expect(parallel.length).toBeGreaterThan(0);
    // NEO-1107: what the parallel now holds, the added cards included.
    const builtCards = Number(/ — (?:Built|Rebuilt) ([0-9]+) cards?/.exec(builtLine)?.[1]);
    // NEO-917: the marketplace cards no Base card claims, which this build kept.
    const kept = Number(/, ([0-9]+) added that Base doesn't have/.exec(builtLine)?.[1] ?? 0);
    test.info().annotations.push({ type: "built line", description: builtLine });
    // "N on BSC that Base doesn't have" is now only for a card the build could not place.
    // With BSC the only side (SportLots paused) there is no rival side, so every one is placed.
    if (env.SL_PAUSED) await expect(built).not.toContainText(/[0-9]+ on (BSC|SportLots) that Base doesn't have/);
    // The line is the disclosure of which cards it left off and which it added.
    const which = section.getByRole("button", { name: builtLine, exact: true });
    await expect(which).toHaveAttribute("aria-expanded", "false");
    await which.click();
    await expect(which).toHaveAttribute("aria-expanded", "true");
    const line = section.getByRole("listitem").filter({ has: page.getByRole("button", { name: builtLine, exact: true }) });
    if (kept > 0) {
      await expect(line.getByText(`Added (${kept})`, { exact: true })).toBeVisible();
    } else {
      await expect(line.getByText(/^(Left off|Without a|Matched more than one) .+ \([0-9]+\)$/).first()).toBeVisible();
      await expect(line.getByText(/^Added \(/)).toHaveCount(0);
    }
    await expectAccessible(page, { label: "Base parallels build, the built line opened onto its cards" });

    // NEO-496 (Jason): a finished run's ledger belongs to the row that started it, and the set
    // builder retires it once the operator picks another row. A sibling parallel's pick takes it
    // away, and Back to the Parallel type does not bring it back. Each absence is read on a page
    // that has just shown its own positive (R2).
    const ledger = page.getByRole("heading", { name: /^Base parallels — / });
    const sibling = "Gold Wave Refractors";
    expect(parallel, "the sibling picked below is another parallel than the one built").not.toBe(sibling);
    await columnSearch(page, "Parallels").fill(sibling);
    await columnOption(page, "Parallels", sibling).click();
    await expect(page.getByRole("heading", { name: `Attributes for ${sibling}` })).toBeVisible();
    await expect(ledger).toBeHidden();
    await page.goBack();
    await expect(section.getByRole("button", { name: `Build ${parallels} parallels from Base` })).toBeVisible();
    await expect(ledger).toBeHidden();

    // Reopen that parallel; its copy's title names it.
    await drillToSet(page, env);
    await pick(page, "Variant Types", "Parallel", { search: false });
    await columnSearch(page, "Parallels").fill(parallel);
    await columnOption(page, "Parallels", parallel).click();
    await expect(page.getByRole("heading", { name: `Attributes for ${parallel}` })).toBeVisible();
    await expectAccessible(page, { label: "Built parallel with its attributes and cards" });
    // NEO-752: what the parallel holds before a collector's copy makes it add-only.
    const cardsHeading = page.getByRole("heading", { level: 2, name: /^Cards \([0-9]+\)$/ });
    await expect(cardsHeading).toBeVisible();
    const totalBefore = Number(/\(([0-9]+)\)/.exec((await cardsHeading.textContent()) ?? "")?.[1]);
    expect(totalBefore, `"${parallel}" holds the ${builtCards} cards its line says, the ${kept} Base doesn't have among them`).toBe(
      builtCards,
    );

    await page.getByRole("button", { name: /^Edit card .+/ }).last().click();
    await expect(page.getByRole("textbox", { name: "Card title" })).toHaveValue(new RegExp(escapeRegExp(parallel)));

    // --- NEO-752: a collector's copy makes a run check for new cards, never rebuild ---
    const target: CollectorSet = { ...TOPPS_CHROME_2024, checklist: { type: "Parallel", name: parallel } };
    /** The copy this spec put in the collection, until it is removed again. */
    let held: string | undefined;
    let bodyFailed = true;
    try {
      // The worker's own account marks the parallel's first ordinary card Have.
      // The list reads a parallel's earliest cards (up to 200), and the build
      // copies Base in its own order, so the first row is one the list reads.
      await page.goto("/collection?tab=checklists");
      await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
      const checklist = await drillToCollectorChecklist(page, target);
      const { short } = await shortNameOf(ordinaryBaseRows(checklist).first());
      // All is a view (NEO-374): Have files into a picked binder.
      await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
      await checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false }).click();
      // The toggle flips optimistically; the notice is the server's answer, and
      // only a stored copy makes the parallel add-only.
      await expect(page.getByRole("status").filter({ hasText: `Added ${short} to Main` })).toBeVisible();
      held = short;

      // The list says so before any run: the summary names the one parallel
      // that only gets new cards, and nothing is blocked (before NEO-752 the
      // copy blocked the parallel outright).
      await drillToSet(page, env);
      await pick(page, "Variant Types", "Parallel", { search: false });
      await expect(section).toBeVisible();
      const summary = section.getByText(
        new RegExp(
          `^${parallels} parallels: [0-9]+ empty, ([0-9]+) with cards\\.(?: .+ without one\\.)? ${escapeRegExp(addOnlySentence(parallel))} The rest get the cards listed for them, matched to Base\\.`,
        ),
      );
      await expect(summary).toBeVisible();
      await expect(section.getByText(/ — blocked: /)).toHaveCount(0);
      const withCards = Number(/ ([0-9]+) with cards\./.exec((await summary.textContent()) ?? "")?.[1]);
      expect(withCards, "the collected parallel holds cards, so it is one of those with cards").toBeGreaterThan(0);
      // The button still names every parallel; the run sends the collected one too.
      const buildAll = section.getByRole("button", { name: `Build ${parallels} parallels from Base` });
      await expect(buildAll).toBeVisible();
      await expectAccessible(page, { label: "Parallels of Base with one parallel holding a collector's copy" });

      // A run would replace every parallel with cards but the collected one.
      await buildAll.click();
      await expect(
        page.getByText(
          new RegExp(`^Replace the cards on ${withCards - 1} of ${parallels} parallels with fresh copies of Base.s\\?$`),
        ),
      ).toBeVisible();
      await page.getByRole("button", { name: "Replace and build" }).click();
      // The first run's "stopped after 1" heading must be gone before this run is followed, or
      // followParallelBuild would take it for this run's end.
      await expect(parallelBuildEndHeading(page, "Base")).toBeHidden();

      // The collected parallel is first in the run's order (the first run built
      // it first), so stopping after the one in flight stops after it.
      await page.getByRole("button", { name: "Stop after this one" }).click();
      await expect(page.getByRole("button", { name: "Stopping after this one…" })).toBeVisible();
      // The same BSC round trip as the first run (the fake, NEO-552): the
      // parallel's checklist is fetched before anything is added, followed tick
      // by tick, each its own 7 s plus BSC's seconds (GUIDE R5, NEO-722).
      await followParallelBuild(page, "Base", { what: "the add-only run stopping after the collected parallel" });
      await expect(page.getByRole("heading", { name: `Base parallels — stopped after 1 of ${parallels}` })).toBeVisible();

      // THE FEATURE: the run asked the marketplaces and rebuilt nothing. It also
      // added nothing: the first run kept every card the marketplace lists (NEO-917),
      // so a card added here would be a second copy of one the parallel holds.
      // The ledger's own list item (a live region repeats lines for a screen reader).
      const ledgerLines = section.getByRole("listitem");
      await expect(ledgerLines.getByText(`${parallel} — No new cards`, { exact: true })).toBeVisible();
      // Nothing was rebuilt: no line for this parallel says Built or Rebuilt.
      await expect(ledgerLines.getByText(new RegExp(`^${escapeRegExp(parallel)} — (Built|Rebuilt) `))).toHaveCount(0);
      await expectAccessible(page, { label: "Base parallels run, the collected parallel checked for new cards" });

      // The parallel's cards were kept: its total is what it was, never down.
      await columnSearch(page, "Parallels").fill(parallel);
      await columnOption(page, "Parallels", parallel).click();
      await expect(page.getByRole("heading", { name: `Attributes for ${parallel}` })).toBeVisible();
      await expect(page.getByRole("heading", { level: 2, name: `Cards (${totalBefore})`, exact: true })).toBeVisible();
      bodyFailed = false;
    } finally {
      // Let go of the copy so the next run rebuilds the parallel from Base.
      if (held) {
        let removed = false;
        try {
          await page.goto("/collection?tab=checklists");
          const checklist = await drillToCollectorChecklist(page, target);
          await checklist.getByRole("button", { name: `Details for ${held}`, exact: true }).click();
          const drawer = page.getByRole("dialog", { name: new RegExp(escapeRegExp(held)) });
          const yourCopies = drawer.getByRole("region", { name: `Your copies of ${held}` });
          await yourCopies.getByRole("button", { name: `Remove ${held}, Raw, Excellent`, exact: true }).click();
          // The list empties optimistically; "Removed ..." is the server's answer.
          await confirmRemoved(drawer, `Removed ${held}, Raw, Excellent`);
          await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
          removed = true;

          // With no collector's copy left the parallel is rebuilt again: its
          // row offers "Rebuild from Base" (enabled: while the row is still
          // asking whether the parallel is collected the button is busy and
          // already reads "Rebuild from Base") and no longer "Check for new
          // cards". After the removal, so a red here still let go of the copy.
          await drillToSet(page, env);
          await pick(page, "Variant Types", "Parallel", { search: false });
          await columnSearch(page, "Parallels").fill(parallel);
          await columnOption(page, "Parallels", parallel).click();
          await expect(page.getByRole("heading", { name: `Attributes for ${parallel}` })).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Rebuild from Base", exact: true, disabled: false }),
          ).toBeVisible();
          await expect(page.getByRole("button", { name: "Check for new cards", exact: true })).toHaveCount(0);
        } catch (error) {
          // A red body keeps its own error as the one the report shows.
          if (!bodyFailed) throw error;
          test.info().annotations.push({
            type: "cleanup",
            description: removed
              ? `copy of ${held} removed, but its parallel's row was not checked back to Rebuild: ${String(error)}`
              : `copy of ${held} not removed: ${String(error)}`,
          });
        }
      }
    }
  },
);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
