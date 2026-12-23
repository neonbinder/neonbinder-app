// R1, NEO-941: an LLM client signed in with an admin's own API key takes a brand-new set through
// every Set Up stage over NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`), from a
// checklist it pastes as text to Build, and each stage shows in the screen it replaces. In order:
//   1. Checklist: `set_checklist_preview` reads the pasted text and writes nothing;
//      `set_checklist_import` saves it, stamped `agentText`; a second import is refused as data
//      (`ok: false`, a sentence), as is a link (text only), and `set_setup` reads
//      `checklistSourceKind: "agentText"`.
//   2. Fetch: `set_fetch`, polled through `set_setup` until the ask it started settles.
//   3. Map Base: `set_base_options` offers the checklist's BASE CARDS preselected; `set_base_map`
//      with exactly its preselected picks links it (the options then read it linked).
//   4. Reconcile Inserts and Reconcile Parallels: `set_reconcile_options` (the dialog as it opens,
//      the checklist sections Pending), `set_reconcile_preview` (what a save would store, nothing
//      refused), `set_reconcile_save`: STARS and STARS GOLD become the inserts `Stars` and `Stars
//      Gold`, BASE CARDS RED the Base parallel `Base Cards Red`.
//   5. Group Parallels: `set_group_options` suggests Stars Gold under Stars (equal counts);
//      `set_group_save` with `acceptSuggested` groups it.
//   6. Attributes: `set_attributes`, then `set_attributes_save` sets Stars' autograph format On Card,
//      which carries down to Stars Gold.
//   7. Build: `set_build`, polled one row at a time until every row is built.
// Then the screens: the Checklist step names the saved checklist; Map Base has BASE CARDS ticked;
// Reconcile inserts and parallels hold the stored sets; Group Parallels shows Stars Gold inside
// Stars; the Attributes grid's autograph cells read On Card; the Build step's ledger and the Set
// Builder show the built cards. Back steps through the wizard's views (navigation lives in the URL).
//
// R2: every stage is read before it is written (the preview writes nothing; the Base reads
// unlinked; the sections read Pending; no row is grouped; no autograph format; no build row), so a
// tool that answers ok and writes nothing goes red at the read after it.
//
// NO MARKETPLACE IDS, ON PURPOSE (R7a): nothing beneath the set carries a marketplace id, so every
// stage reads the stored checklist alone, the fetch driver settles on our own work, and every row
// builds from the checklist (7 s per call and per row, R5). Map Base and Reconcile on marketplace
// candidates are unit-tested in convex/setUpBase.test.ts and convex/setUpReconcile.test.ts; the
// `set_fetch`/`set_build` marketplace side by NEO-940's spec and its unit tests.
//
// DESKTOP ONLY (project-scope.mjs): the endpoint has no screen of its own; the screens read here
// (the wizard's steps, the Set Builder, API Keys) are checked on the phone by their own specs.
//
// SECRET (GUIDE hard rule 7): the key is revealed once inside `createApiKey`, which blanks the page
// on any failure there; screenshots and traces are off for this file (a local trace records the
// request headers, and every call carries the key). The key lives in memory only, expires in a day,
// and is revoked in the body, or in the finally when the body failed after making it.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `mst`): ONE hand-made set per attempt, `mst<token>`, under
// the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players, as `msu`'s do), with an
// empty `Insert` type, an empty `Parallel` type and then a `Base` type made by hand, no marketplace
// id anywhere beneath it. The checklist is pasted over the MCP and KEPT: `BASE CARDS` and `BASE
// CARDS RED` (#1 Gunnar Henderson, #2 Colt Keith), `STARS` and `STARS GOLD` (#SC-1 Gunnar Henderson,
// #SC-2 Colt Keith), each `No Team` (a claim, so no card is asked anything and every row builds
// clean; the seed holds each name once, read only). `set_build` COMMITS the eight cards, which are
// DELETED at the end so no catalogue player keeps a card here. The set, its rows, their attributes,
// its checklist and its finished run stand (per attempt, read by no other spec). Re-runnable
// without a re-seed.
import type { APIRequestContext } from "@playwright/test";
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { setChecklistPanel } from "../../support/published-checklist";
import { columnOption, columnSelection, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { buildResults, expandReady, setUpStepHeading } from "../../support/set-up-wizard";

test.use({ screenshot: "off", trace: "off" });

type Card = { number: string; player: string };
const BASE: Card[] = [
  { number: "1", player: "Gunnar Henderson" },
  { number: "2", player: "Colt Keith" },
];
const STARS: Card[] = [
  { number: "SC-1", player: "Gunnar Henderson" },
  { number: "SC-2", player: "Colt Keith" },
];
/** Each checklist section, the NB row it becomes, and its cards. */
const SECTIONS = {
  base: { section: "BASE CARDS", row: "Base", cards: BASE },
  red: { section: "BASE CARDS RED", row: "Base Cards Red", cards: BASE },
  stars: { section: "STARS", row: "Stars", cards: STARS },
  gold: { section: "STARS GOLD", row: "Stars Gold", cards: STARS },
} as const;
const ORDER = [SECTIONS.base, SECTIONS.red, SECTIONS.stars, SECTIONS.gold];
const CARD_TOTAL = ORDER.reduce((n, s) => n + s.cards.length, 0);
const GRID = "Attributes by insert and parallel";

type Counts = { queued: number; building: number; parked: number; failed: number; built: number; skipped: number };
type Driver = { listsState: string; asks: number; settledAsk: number; askAgain: boolean; retrying: boolean };
type Setup = {
  eligible: boolean;
  checklistStored: boolean;
  checklistSourceKind?: string;
  hasRun: boolean;
  fetch: { driver: Driver };
  jobs: { counts: Counts; open: unknown[] };
};
type Section = { sectionKey: string; name: string; linked: boolean; preselected: boolean };
type BaseOptions = {
  ok: boolean;
  mapped: boolean;
  sportlots: unknown[];
  bsc: unknown[];
  checklist: { sections: Section[] } | null;
  preselected: { sportlots: string | null; bsc: string | null; sectionKeys: string[] };
};
type Item = { handle: string; name: string };
type ReconcileOptions = {
  ok: boolean;
  kind: string;
  dialog?: { sets: Array<{ title: string; saved: boolean }>; pending: { checklist: Item[]; bsc: Item[]; sportlots: Item[] } };
};
type GroupInsert = { rowId: string; name: string; cardCount?: number; parallels: Array<{ name: string }>; suggestedParentRowId?: string };
type AttrRow = { rowId: string; name: string } & Json;

const NONE: Counts = { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 };
const line = (c: Card) => `${c.number} ${c.player} - No Team`;
const CHECKLIST_TEXT = [...ORDER.flatMap((s) => [s.section, ...s.cards.map(line)]), ""].join("\n");

test(
  "MCP — an admin's API key takes a set from pasted checklist text through Map Base, Reconcile, Group Parallels and Attributes to Build, and each stage shows in its screen (NEO-941)",
  { tag: ["@admin"] },
  async ({ page, signIn, env, playwright }) => {
    const SET = `mst${env.ATTEMPT_TOKEN}`;
    const FILE = `mst${env.ATTEMPT_TOKEN} checklist`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const keyName = `mst${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    let api: APIRequestContext | undefined;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: empty Insert and Parallel types, then the Base (R9), no marketplace id ══
      await drillToCustom(page, { ...target, variantType: "Insert" });
      await drillToCustom(page, { ...target, variantType: "Parallel" });
      await drillToCustom(page, target);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      await page.goBack();
      await expect(columnOption(page, "Variant Types", "Parallel")).toBeVisible();
      // The set is brand new: its row offers Set Up. The wizard is NOT opened here (opening it begins
      // the run and asks the lists; that is set_fetch's to do), so its steps are read by their
      // address at the end, as a rail link or a refresh reaches them.
      await expect(page.getByRole("link", { name: "Set up this set", exact: true })).toBeVisible();
      const stepUrl = (step: string) => `/catalog/set-builder/set-up?${new URLSearchParams({ set: setId!, step })}`;

      // ══ 2. THE KEY: no tab has Set Up open while the client works ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;
      api = await playwright.request.newContext({ baseURL: await mcpSiteUrl(page) });
      const client = mcpClient(api, key);
      await client.initialize();
      expect(await client.toolNames()).toEqual(
        expect.arrayContaining([
          "set_checklist_preview",
          "set_checklist_import",
          "set_base_options",
          "set_base_map",
          "set_reconcile_options",
          "set_reconcile_preview",
          "set_reconcile_save",
          "set_group_options",
          "set_group_save",
          "set_attributes",
          "set_attributes_save",
          "set_fetch",
          "set_build",
        ]),
      );
      const setupNow = async (): Promise<Setup> => {
        const { setup } = (await client.call("set_setup", { setId })) as { setup: Setup | null };
        expect(setup, "set_setup knows the set").not.toBeNull();
        return setup!;
      };
      const poll = { timeout: MCP_BUDGET, intervals: [250] };
      /** R5: no marketplace id, so a lap of the fetch driver is our own work, 7 s. */
      const fetchSettles = async (asks: number) =>
        expect
          .poll(async () => (await setupNow()).fetch.driver, poll)
          .toEqual({ listsState: "done", asks, settledAsk: asks, askAgain: false, retrying: false });

      // ══ 3. CHECKLIST: preview writes nothing, import saves it stamped agentText, a second is refused ══
      const empty = await setupNow();
      expect(empty.checklistStored, "no checklist before the import").toBe(false);
      expect(empty).not.toHaveProperty("checklistSourceKind");
      expect(CHECKLIST_TEXT.length, "the text is under the tool's 50,000-character cap").toBeLessThan(50_000);
      const preview = (await client.call("set_checklist_preview", { setId, text: CHECKLIST_TEXT, fileName: FILE })) as {
        ok: boolean;
        alreadyHasChecklist: boolean;
        preview: { fileName: string; sourceKind: string; sectionCount: number; cardCount: number; canSave: boolean; sections: Array<{ name: string; cards: number }> };
      };
      expect(preview).toMatchObject({
        ok: true,
        alreadyHasChecklist: false,
        preview: { fileName: FILE, sourceKind: "agentText", sectionCount: 4, cardCount: CARD_TOTAL, canSave: true },
      });
      expect(preview.preview.sections.map((s) => [s.name, s.cards])).toEqual(ORDER.map((s) => [s.section, s.cards.length]));
      expect((await setupNow()).checklistStored, "the preview wrote nothing").toBe(false);

      // Text only: a link is refused as data before anything is fetched, and nothing is stored.
      expect(await client.call("set_checklist_import", { setId, url: "https://www.topps.com/pages/checklists" })).toEqual({
        ok: false,
        message: expect.stringMatching(/Paste the checklist's text instead\./),
      });
      expect((await setupNow()).checklistStored, "the refused link stored nothing").toBe(false);
      const imported = await client.call("set_checklist_import", { setId, text: CHECKLIST_TEXT, fileName: FILE });
      expect(imported).toMatchObject({ ok: true, fileName: FILE, sourceKind: "agentText", sectionCount: 4, rowCount: CARD_TOTAL });
      const again = (await client.call("set_checklist_import", { setId, text: CHECKLIST_TEXT })) as { ok: boolean; message: string };
      expect(again).toEqual({ ok: false, message: expect.stringMatching(/already has a checklist/) });
      const stored = await setupNow();
      expect(stored).toMatchObject({ checklistStored: true, checklistSourceKind: "agentText", jobs: { counts: NONE } });

      // ══ 4. FETCH: the set's first ask, started by set_fetch, settles ══
      // Nothing has asked yet: the wizard was never opened, so no run exists and no ask has answered
      // (R2: a no-op set_fetch leaves settledAsk at -1).
      expect(stored).toMatchObject({ hasRun: false, fetch: { driver: { asks: 0, settledAsk: -1 } } });
      expect(await client.call("set_fetch", { setId })).toEqual({ requested: true });
      const asks = 0;
      await fetchSettles(asks);
      expect(await setupNow(), "set_fetch began the run").toMatchObject({ hasRun: true });

      // ══ 5. MAP BASE: the preselected picks, exactly ══
      const baseOptions = async () => {
        const o = (await client.call("set_base_options", { setId })) as BaseOptions;
        expect(o.ok, JSON.stringify(o)).toBe(true);
        return o;
      };
      const before = await baseOptions();
      const baseSection = before.checklist?.sections.find((s) => s.name === SECTIONS.base.section);
      expect(baseSection, "Map Base offers BASE CARDS").toMatchObject({ linked: false, preselected: true });
      expect(before.preselected).toEqual({ sportlots: null, bsc: null, sectionKeys: [baseSection!.sectionKey] });
      const mapped = await client.call("set_base_map", { setId, sectionKeys: before.preselected.sectionKeys });
      // A Base linked only to checklist sections is not "mapped" (no marketplace holds it), and the
      // save asks the lists again for the Base's lines, as the step's Next does.
      expect(mapped).toEqual({ ok: true, wrote: true, mapped: false, fetchStarted: true });
      await fetchSettles(asks + 1);
      const after = await baseOptions();
      expect(after.checklist?.sections.find((s) => s.name === SECTIONS.base.section)).toMatchObject({ linked: true });

      // ══ 6. RECONCILE: inserts, then parallels — options, preview, save ══
      const reconcile = async (which: "inserts" | "parallels", made: Array<{ section: string; row: string }>) => {
        const opened = (await client.call("set_reconcile_options", { setId, which })) as ReconcileOptions;
        expect(opened, `${which} opens the dialog on the checklist's sections`).toMatchObject({ ok: true, kind: "open" });
        const pending = opened.dialog!.pending.checklist;
        expect(pending.map((i) => i.name).sort()).toEqual(made.map((m) => m.section).sort());
        expect(opened.dialog!.sets, `no ${which} saved yet`).toEqual([]);
        const actions = [{ type: "PROMOTE_SOLO_MANY", source: "checklist", handles: pending.map((i) => i.handle) }];
        const dry = (await client.call("set_reconcile_preview", { setId, which, actions })) as {
          ok: boolean;
          dryRun: boolean;
          wrote: boolean;
          sets: Array<{ name: string; saved: boolean; links: { checklist: number } }>;
          refusals: unknown[];
        };
        expect(dry).toMatchObject({ ok: true, dryRun: true, wrote: false, refusals: [] });
        expect(dry.sets.map((s) => [s.name, s.saved, s.links.checklist]).sort()).toEqual(
          made.map((m) => [m.row, false, 1]).sort(),
        );
        const still = (await client.call("set_reconcile_options", { setId, which })) as ReconcileOptions;
        expect(still.dialog?.sets, "the preview stored nothing").toEqual([]);
        const saved = await client.call("set_reconcile_save", { setId, which, actions });
        expect(saved).toMatchObject({ ok: true, dryRun: false, wrote: true, unfinished: false });
        const reread = (await client.call("set_reconcile_options", { setId, which })) as ReconcileOptions;
        expect(reread.dialog?.pending.checklist ?? [], `nothing of ${which} is Pending now`).toEqual([]);
      };
      await reconcile("inserts", [SECTIONS.stars, SECTIONS.gold]);
      await reconcile("parallels", [SECTIONS.red]);

      // ══ 7. GROUP PARALLELS: the suggestion, accepted ══
      const groupOptions = async () => {
        const g = (await client.call("set_group_options", { setId })) as { ok: boolean; inserts: GroupInsert[] };
        expect(g.ok, JSON.stringify(g)).toBe(true);
        return g.inserts;
      };
      const ungrouped = await groupOptions();
      const starsRow = ungrouped.find((i) => i.name === SECTIONS.stars.row);
      expect(starsRow, "Stars is an insert").toMatchObject({ cardCount: 2, parallels: [] });
      expect(ungrouped.find((i) => i.name === SECTIONS.gold.row), "Stars Gold is suggested under Stars").toMatchObject({
        cardCount: 2,
        suggestedParentRowId: starsRow!.rowId,
      });
      const grouped = await client.call("set_group_save", { setId, acceptSuggested: true });
      expect(grouped).toMatchObject({ ok: true, promoted: 1 });
      const regrouped = await groupOptions();
      expect(regrouped.map((i) => i.name), "Stars Gold left the top level").toEqual([SECTIONS.stars.row]);
      expect(regrouped[0].parallels.map((p) => p.name)).toEqual([SECTIONS.gold.row]);

      // ══ 8. ATTRIBUTES: Stars' autograph format, carried down to Stars Gold ══
      const grid = async () => {
        const a = (await client.call("set_attributes", { setId })) as { ok: boolean; rows: AttrRow[]; autographFormats: string[]; nextCursor: string | null };
        expect(a.ok, JSON.stringify(a).slice(0, 500)).toBe(true);
        return a;
      };
      const unset = await grid();
      expect(unset.autographFormats).toContain("On Card");
      const rowOf = (rows: AttrRow[], name: string) => {
        const r = rows.find((x) => x.name === name);
        expect(r, `the grid has ${name}`).toBeTruthy();
        return r!;
      };
      expect(rowOf(unset.rows, SECTIONS.stars.row).autographFormat ?? "", "no format yet").toBe("");
      const saveFormat = await client.call("set_attributes_save", {
        setId,
        changes: [{ rowId: rowOf(unset.rows, SECTIONS.stars.row).rowId, field: "autographFormat", value: "On Card" }],
      });
      expect(saveFormat).toMatchObject({ ok: true, applied: 1, results: [{ index: 0, ok: true }] });
      const set = await grid();
      expect(rowOf(set.rows, SECTIONS.stars.row).autographFormat).toBe("On Card");
      expect(rowOf(set.rows, SECTIONS.gold.row).autographFormat, "carried down to the parallel").toBe("On Card");

      // ══ 9. BUILD: every row, one at a time ══
      const started = (await client.call("set_build", { setId })) as { built: boolean; created: number };
      expect(started).toMatchObject({ built: true, created: ORDER.length, hasMore: false });
      const counts = async () => (await setupNow()).jobs.counts;
      // R5: the server builds the rows one at a time, so each row is its own 7 s step (NEO-940's
      // measure: about 3 s a checklist row with no marketplace id); a failed row stops the poll.
      for (let k = 1; k <= ORDER.length; k++) {
        await expect
          .poll(async () => { const c = await counts(); return c.built >= k || c.failed > 0 || c.parked > 0; }, poll)
          .toBe(true);
      }
      await expect.poll(counts, poll).toEqual({ ...NONE, built: ORDER.length });

      // ══ 10. THE SCREENS, each stage where the wizard shows it ══
      const rail = page.getByRole("navigation", { name: "Set up steps" });
      const railStep = (label: string, state: "done" | "not done") =>
        rail.getByRole("link", { name: new RegExp(`^${label}\\s*, ${state}$`) });

      await page.goto(stepUrl("checklist"));
      await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
      const panel = setChecklistPanel(page);
      await expect(panel.getByText(FILE, { exact: true })).toBeVisible();
      await expect(panel.getByText(/^4 sections, 8 cards\. Saved /)).toBeVisible();
      await expect(railStep("Checklist", "done")).toBeVisible();

      await railStep("Map Base", "not done").click();
      const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
      await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
      await expect(mapBase.getByRole("option", { name: `Checklist base section: ${SECTIONS.base.section}` })).toHaveAttribute(
        "aria-selected",
        "true",
      );

      /** A Reconcile step holds `stored` as saved sets, each linked to its checklist section, nothing Pending. */
      const reconcileScreen = async (label: string, heading: string, stored: Array<{ section: string; row: string }>) => {
        await railStep(label, "done").click();
        const step = page.getByRole("group", { name: heading, exact: true });
        await expect(step.getByRole("heading", { name: heading, exact: true, level: 2 })).toBeVisible();
        await expect(step.getByRole("heading", { name: `Ready (${stored.length})`, level: 3 })).toBeVisible();
        await expandReady(step);
        for (const { section, row } of stored) {
          await expect(step.getByRole("textbox", { name: `NeonBinder set name for ${row}`, exact: true })).toHaveValue(row);
          await expect(
            step.getByRole("button", { name: `Remove checklist section ${section} from ${row}`, exact: true }),
          ).toBeVisible();
        }
        await expect(step.getByRole("heading", { name: "Pending (0)", level: 3 })).toBeVisible();
      };
      // Stars Gold left the inserts' Ready list when Group Parallels put it under Stars.
      await reconcileScreen("Reconcile inserts", "Reconcile Inserts", [SECTIONS.stars]);
      await expect(page.getByRole("textbox", { name: `NeonBinder set name for ${SECTIONS.gold.row}`, exact: true })).toHaveCount(0);
      await reconcileScreen("Reconcile parallels", "Reconcile Parallels", [SECTIONS.red]);

      await rail.getByRole("link", { name: /^Group Parallels\s*, / }).click();
      const groupStep = page.getByRole("group", { name: "Group Parallels", exact: true });
      await expect(groupStep.getByRole("heading", { name: "Group Parallels", exact: true, level: 2 })).toBeVisible();
      const topLevel = groupStep.getByRole("region", { name: "Inserts", exact: true }).getByRole("group", { name: "Top-level inserts" });
      const starsBox = groupStep
        .getByRole("region", { name: "Parallels by insert", exact: true })
        .getByRole("group", { name: `Parallels of "${SECTIONS.stars.row}"`, exact: true });
      const goldInStars = starsBox.getByRole("group", { name: SECTIONS.gold.row, exact: true });
      await expect(goldInStars.getByRole("checkbox", { name: `Select ${SECTIONS.gold.row}`, exact: true })).toBeVisible();
      await expect(goldInStars.getByText("2 cards", { exact: true })).toBeVisible();
      await expect(topLevel.getByRole("group", { name: SECTIONS.stars.row, exact: true })).toBeVisible();
      await expect(topLevel.getByRole("group", { name: SECTIONS.gold.row, exact: true })).toHaveCount(0);
      await expect(groupStep.getByText("Suggested", { exact: true })).toHaveCount(0);

      await rail.getByRole("link", { name: /^Attributes\s*, / }).click();
      await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
      const attrGrid = page.getByRole("group", { name: GRID });
      const format = (row: string) =>
        attrGrid
          .getByRole("radiogroup", { name: `Autograph format for ${row}`, exact: true })
          .getByRole("radio", { name: `Autograph format On Card for ${row}`, exact: true });
      await expect(format(SECTIONS.stars.row)).toHaveAttribute("aria-checked", "true");
      await attrGrid.getByRole("button", { name: "Show all parallels", exact: true }).click();
      await expect(format(SECTIONS.gold.row)).toHaveAttribute("aria-checked", "true");
      await expect(format("Base")).toHaveAttribute("aria-checked", "false");

      await railStep("Build", "done").click();
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
      const ledger = buildResults(page);
      for (const s of ORDER) {
        await expect(ledger.getByRole("listitem").filter({ hasText: new RegExp(`^${s.row}: `) })).toHaveText(
          `${s.row}: Built ${s.cards.length} cards`,
        );
      }
      await expect(page.getByText(`Built ${ORDER.length} of ${ORDER.length}`, { exact: true }).first()).toBeVisible();

      // Navigation lives in the URL: Back returns to Attributes, then to Group Parallels.
      await page.goBack();
      await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
      await page.goBack();
      await expect(goldInStars).toBeVisible();

      // ══ 11. THE KEY GOES ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;

      // ══ 12. THE SET BUILDER: the built cards, then TIDY (they name catalogue players) ══
      const tidy = async (cards: Card[]) => {
        for (const card of cards) {
          await expect(editCardButton(page, card.number)).toBeVisible();
          await deleteCardButton(page, card.number).click();
          await confirmDeleteCardButton(page, card.number).click();
          await expect(editCardButton(page, card.number)).toHaveCount(0);
        }
      };
      await drillToCustom(page, { ...target, variantType: "Insert", variant: SECTIONS.stars.row });
      await columnOption(page, "Parallels", SECTIONS.gold.row).click();
      await tidy(SECTIONS.gold.cards);
      await drillToCustom(page, { ...target, variantType: "Insert", variant: SECTIONS.stars.row });
      await tidy(SECTIONS.stars.cards);
      await drillToCustom(page, { ...target, variantType: "Parallel", variant: SECTIONS.red.row });
      await tidy(SECTIONS.red.cards);
      // Production's Set Builder offers Map Base on a Base no marketplace links: Cancel writes nothing.
      await drillToCustom(page, target);
      await columnOption(page, "Variant Types", "Base").click();
      const picker = page.getByRole("dialog", { name: "Select Base Set" });
      await expect(picker).toBeVisible();
      await picker.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(picker).toBeHidden();
      await tidy(SECTIONS.base.cards);
    } finally {
      await api?.dispose();
      if (keyLive) {
        await page.goto("/profile/api-keys").catch(() => {});
        await revokeApiKey(page, keyName).catch(() => {});
      }
    }
  },
);

