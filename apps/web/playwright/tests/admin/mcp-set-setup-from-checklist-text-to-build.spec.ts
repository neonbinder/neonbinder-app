// R1, NEO-941: an LLM client signed in with an admin's own API key takes a brand-new set through
// every Set Up stage over NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`), from a
// checklist it pastes as text to Build, and each stage shows in the screen it replaces. In order:
//   0. NEO-997, the variant type the set lacks: `set_variant_type_add` adds `Parallels` (the set has
//      Insert and Base alone, read on screen before), the Set Builder's Variant Types column lists it,
//      and a second call for the type is refused with its sentence and adds no second one.
//   1. Checklist: `set_checklist_preview` reads the pasted text and writes nothing; a link is
//      refused as data (`ok: false`, a sentence: text only); `set_checklist_import` saves it in two
//      pieces of whole sections, stamped `agentText`: a `next` piece with no upload open is refused;
//      `first` (the Base's two sections) leaves an open upload `set_setup` counts
//      (`checklistUpload`) and no stored checklist; a headless piece's preview says it cannot be
//      saved; after a `next` piece, `first` resent starts over (piece one's counts again); a
//      headless piece and the first piece resent as `next` are refused and change nothing; the `last` piece's
//      preview reports what was `received`, and its import finishes the checklist with the whole
//      text's totals, which `set_setup` then reads (`checklistSectionCount`, `checklistCardCount`,
//      `checklistSourceKind: "agentText"`). A second import, whole or a `next` piece, is refused.
//   2. Fetch: `set_fetch`, polled through `set_setup` until the ask it started settles.
//   3. Map Base: `set_base_options` offers the checklist's BASE CARDS preselected; `set_base_map`
//      with exactly its preselected picks links it (the options then read it linked).
//   4. Reconcile Inserts and Reconcile Parallels: `set_reconcile_options` (the dialog as it opens,
//      the checklist's lists already kept, none saved: it is the only source, NEO-1108),
//      `set_reconcile_preview` with no actions (what a save would store, nothing
//      refused), `set_reconcile_save`: STARS and STARS GOLD become the inserts `Stars` and `Stars
//      Gold`, BASE CARDS RED the Base parallel `Base Cards Red`.
//   5. Group Parallels: `set_group_options` suggests Stars Gold and Stars Red under Stars (equal
//      counts) and nothing for Icons (1 card); `set_group_save` accepts the suggestions, places Icons
//      under Stars by hand (`placements`) and drops Stars Red's suggestion (`parentRowId: null`), so
//      Stars holds Gold and Icons and Stars Red stays a top-level insert.
//   6. Attributes: `set_attributes`, then one `set_attributes_save` of five changes, each answered on
//      its own in `results`: the whole set's Set name in titles, Stars' autograph format On Card
//      (carried down to its parallels), Stars' Relic trait, the whole set's team (found with
//      `team_search`), its leagues (NEO-1057: born with the sport's own, Major League Baseball,
//      replaced by NCAA, found with `league_list`), and a bad Relic value, refused with its sentence while the rest apply.
//   7. Build: `set_build`, polled one row at a time until every row is built.
// Then the screens: the Checklist step names the saved checklist; Map Base has BASE CARDS ticked;
// Reconcile inserts and parallels hold the stored sets; Group Parallels shows Stars Gold inside
// Stars with Icons, Stars Red at the top level; the Attributes grid shows the set name in titles,
// the Relic trait and the autograph cells On Card; the set's Attributes panel has NCAA alone under
// League; the Build step's ledger and the Set
// Builder show the built cards. Back steps through the wizard's views (navigation lives in the URL).
//
// R2: every stage is read before it is written (the preview writes nothing; the Base reads
// unlinked; the lists read kept but unsaved; no row is grouped; no autograph format; no build row), so a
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
// empty `Insert` type and then a `Base` type made by hand and a `Parallels` type added over the MCP, no marketplace
// id anywhere beneath it. The checklist is pasted over the MCP and KEPT: `BASE CARDS` and `BASE
// CARDS RED` (#1 Gunnar Henderson, #2 Colt Keith), `STARS`, `STARS GOLD` and `STARS RED` (#SC-1
// Gunnar Henderson, #SC-2 Colt Keith) and `ICONS` (#IC-1 Gunnar Henderson), each `No Team` (a claim, so no card is asked anything and every row builds
// clean; the seed holds each name once, read only). `set_build` COMMITS twelve cards (Icons gets two, below), which are
// DELETED at the end so no catalogue player keeps a card here. The whole set's team is the reference
// catalogue's Baltimore Orioles and its league the catalogue's NCAA (read, never written). The set, its rows, their attributes,
// its checklist and its finished run stand (per attempt, read by no other spec). Re-runnable
// without a re-seed.
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { setChecklistPanel } from "../../support/published-checklist";
import { columnOption, columnSelection, drillToCustom, openAttributesPanel, selectOrCreate, setBuilderReady } from "../../support/set-builder";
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
const ICONS: Card[] = [{ number: "IC-1", player: "Gunnar Henderson" }];
/** Each checklist section, the NB row it becomes, and its cards. */
const SECTIONS = {
  base: { section: "BASE CARDS", row: "Base", cards: BASE },
  red: { section: "BASE CARDS RED", row: "Base Cards Red", cards: BASE },
  stars: { section: "STARS", row: "Stars", cards: STARS },
  gold: { section: "STARS GOLD", row: "Stars Gold", cards: STARS },
  starsRed: { section: "STARS RED", row: "Stars Red", cards: STARS },
  // A parallel of an insert is built from its source: Icons, placed under Stars by hand, gets a copy
  // of each of Stars' two cards. Its own section's #IC-1 Gunnar Henderson pairs by name with #SC-1,
  // so that copy keeps the parallel's own number (IC-1); #SC-2 Colt Keith has no line and keeps SC-2.
  icons: { section: "ICONS", row: "Icons", cards: ICONS, built: [ICONS[0], STARS[1]] },
} as const;
const ORDER = [SECTIONS.base, SECTIONS.red, SECTIONS.stars, SECTIONS.gold, SECTIONS.starsRed, SECTIONS.icons];
const CARD_TOTAL = ORDER.reduce((n, s) => n + s.cards.length, 0);
/** The cards a row's build makes. */
const builtOf = (s: (typeof ORDER)[number]): readonly Card[] => ("built" in s ? s.built : s.cards);
const GRID = "Attributes by insert and parallel";
/** The whole set's team: the reference catalogue's, read only. */
const TEAM = "Baltimore Orioles";
/** The league a Baseball set is born with, and the one the client gives it: the catalogue's, read only. */
const BORN_LEAGUE = "Major League Baseball";
const LEAGUE = "NCAA";
/** The Parallel type's title as `set_variant_type_add` makes it. */
const PARALLELS = "Parallels";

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
  dialog?: { sets: Array<{ title: string; saved: boolean; links: { checklist: Item[] } }>; pending: { checklist: Item[]; bsc: Item[]; sportlots: Item[] } };
};
type GroupInsert = { rowId: string; name: string; cardCount?: number; parallels: Array<{ name: string }>; suggestedParentRowId?: string };
type AttrRow = {
  rowId: string;
  name: string;
  role: string;
  shortName: string;
  autographFormat?: string;
  features: Record<string, string>;
  teams?: { teams: Array<{ teamId: string; name: string }>; noTeam: boolean };
  leagues?: Array<{ leagueId: string; name: string }>;
};

const NONE: Counts = { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 };
const line = (c: Card) => `${c.number} ${c.player} - No Team`;
const pieceText = (sections: readonly (typeof ORDER)[number][]) =>
  [...sections.flatMap((s) => [s.section, ...s.cards.map(line)]), ""].join("\n");
const CHECKLIST_TEXT = pieceText(ORDER);
/** The checklist sent in two pieces of whole sections (variant types): the Base's, then the inserts'. */
const PIECE_ONE = [SECTIONS.base, SECTIONS.red];
const PIECE_TWO = [SECTIONS.stars, SECTIONS.gold, SECTIONS.starsRed, SECTIONS.icons];
const cardsOf = (sections: readonly (typeof ORDER)[number][]) => sections.reduce((n, s) => n + s.cards.length, 0);

test(
  "MCP — an admin's API key takes a set from pasted checklist text through Map Base, Reconcile, Group Parallels and Attributes to Build, and each stage shows in its screen (NEO-941)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const SET = `mst${env.ATTEMPT_TOKEN}`;
    const FILE = `mst${env.ATTEMPT_TOKEN} checklist`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const keyName = `mst${env.ATTEMPT_TOKEN}`;
    const SHORT_NAME = `msn${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: an empty Insert type, then the Base (R9), no marketplace id ══
      await drillToCustom(page, { ...target, variantType: "Insert" });
      await drillToCustom(page, target);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      await page.goBack();
      // R2: the two types made here and no Parallel type, which the client adds (stage 0).
      const variantTypes = page.getByRole("listbox", { name: "Variant Types" }).getByRole("option");
      await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
      await expect(columnOption(page, "Variant Types", "Insert")).toBeVisible();
      await expect(variantTypes).toHaveCount(2);
      const setUrl = page.url();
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
      const client = mcpClient(await mcpSiteUrl(page), key);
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
          "set_variant_type_add",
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

      // ══ 2b. THE MISSING VARIANT TYPE (NEO-997): added, seen in the column, refused the second time ══
      const addParallel = () => client.call("set_variant_type_add", { setId, type: "parallel" });
      expect(await addParallel()).toEqual({ ok: true, variantTypeId: expect.any(String) });
      await page.goto(setUrl);
      await expect(columnOption(page, "Variant Types", PARALLELS)).toBeVisible();
      await expect(variantTypes).toHaveCount(3);
      expect(await addParallel()).toEqual({ ok: false, message: "This set already has a Parallel type." });
      // The column is a live query: a second row would join it; read again on a fresh load.
      await page.goto(setUrl);
      await expect(columnOption(page, "Variant Types", PARALLELS)).toBeVisible();
      await expect(variantTypes).toHaveCount(3);
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();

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
        preview: { fileName: FILE, sourceKind: "agentText", sectionCount: ORDER.length, cardCount: CARD_TOTAL, canSave: true },
      });
      expect(preview.preview.sections.map((s) => [s.name, s.cards])).toEqual(ORDER.map((s) => [s.section, s.cards.length]));
      expect((await setupNow()).checklistStored, "the preview wrote nothing").toBe(false);

      // Text only: a link is refused as data before anything is fetched, and nothing is stored.
      expect(await client.call("set_checklist_import", { setId, url: "https://www.topps.com/pages/checklists" })).toEqual({
        ok: false,
        message: expect.stringMatching(/Paste the checklist's text instead\./),
      });
      expect((await setupNow()).checklistStored, "the refused link stored nothing").toBe(false);
      // In two pieces of whole sections (each over four lines, so its columns read as the whole
      // paste's do): the Base's two, then the inserts' four. Only `last` stores the checklist.
      const firstPiece = pieceText(PIECE_ONE);
      const lastPiece = pieceText(PIECE_TWO);
      // R2: a later piece with no upload open is refused, and nothing opens.
      expect(await client.call("set_checklist_import", { setId, text: lastPiece, fileName: FILE, piece: "next" }), "a piece before the first").toEqual({
        ok: false,
        message: expect.stringMatching(/No checklist upload of yours is open/),
      });
      expect(await setupNow(), "the refused piece opened no upload").not.toHaveProperty("checklistUpload");
      const pieceOne = await client.call("set_checklist_import", { setId, text: firstPiece, fileName: FILE, piece: "first" });
      expect(pieceOne).toMatchObject({
        ok: true,
        fileName: FILE,
        sourceKind: "agentText",
        sectionCount: PIECE_ONE.length,
        rowCount: cardsOf(PIECE_ONE),
        finished: false,
      });
      const open = await setupNow();
      expect(open, "an open piece upload is not a stored checklist").toMatchObject({
        checklistStored: false,
        checklistUpload: { sectionCount: PIECE_ONE.length, cardCount: cardsOf(PIECE_ONE) },
      });
      expect(open).not.toHaveProperty("checklistSourceKind");
      expect(open).not.toHaveProperty("checklistSectionCount");
      // A piece that starts partway through a section (the inserts' piece without its STARS heading).
      const headless = lastPiece.split("\n").slice(1).join("\n");
      // Its preview says it cannot be saved and why, beside what the earlier piece put there.
      const headlessPreview = (await client.call("set_checklist_preview", { setId, text: headless, fileName: FILE, piece: "last" })) as {
        ok: boolean;
        received?: { sectionCount: number; rowCount: number };
        preview: { canSave: boolean; problem?: string };
      };
      expect(headlessPreview, "the headless piece's preview").toMatchObject({
        ok: true,
        received: { sectionCount: PIECE_ONE.length, rowCount: cardsOf(PIECE_ONE) },
        preview: { canSave: false, problem: expect.stringMatching(/under no section heading/) },
      });
      // `first` again starts over: it retires the open upload and holds the resent piece alone. A
      // `next` piece lands first (the open upload grows past piece one), so "back to piece one"
      // fails if `first` appended or left the grown upload open (R2).
      const midPiece = [SECTIONS.stars, SECTIONS.gold];
      expect(
        await client.call("set_checklist_import", { setId, text: pieceText(midPiece), fileName: FILE, piece: "next" }),
        "a next piece adds to the open upload",
      ).toMatchObject({
        ok: true,
        sectionCount: PIECE_ONE.length + midPiece.length,
        rowCount: cardsOf(PIECE_ONE) + cardsOf(midPiece),
        finished: false,
      });
      expect(await setupNow(), "the open upload holds both pieces").toMatchObject({
        checklistStored: false,
        checklistUpload: { sectionCount: PIECE_ONE.length + midPiece.length, cardCount: cardsOf(PIECE_ONE) + cardsOf(midPiece) },
      });
      expect(
        await client.call("set_checklist_import", { setId, text: firstPiece, fileName: FILE, piece: "first" }),
        "piece one resent as first starts over",
      ).toMatchObject({ ok: true, sectionCount: PIECE_ONE.length, rowCount: cardsOf(PIECE_ONE), finished: false });
      /** Nothing a refused piece could have written: still the first piece alone, open. */
      const stillOnlyPieceOne = async (why: string) =>
        expect(await setupNow(), why).toMatchObject({
          checklistStored: false,
          checklistUpload: { sectionCount: PIECE_ONE.length, cardCount: cardsOf(PIECE_ONE) },
        });
      await stillOnlyPieceOne("first started over: piece one alone, not doubled, the grown upload retired");
      // The headless piece is refused before anything is written.
      expect(await client.call("set_checklist_import", { setId, text: headless, fileName: FILE, piece: "last" })).toEqual({
        ok: false,
        message: expect.stringMatching(new RegExp(`^${SECTIONS.stars.cards.length} card lines in this piece sit under no section heading`)),
      });
      await stillOnlyPieceOne("the headless piece wrote nothing");
      // A resent piece is refused, never doubled.
      expect(await client.call("set_checklist_import", { setId, text: firstPiece, fileName: FILE, piece: "next" })).toEqual({
        ok: false,
        message: expect.stringMatching(new RegExp(`^Section "${SECTIONS.base.section}" already arrived in an earlier piece\\.`)),
      });
      await stillOnlyPieceOne("the resent piece wrote nothing");
      const lastPreview = (await client.call("set_checklist_preview", { setId, text: lastPiece, fileName: FILE, piece: "last" })) as {
        ok: boolean;
        received?: { sectionCount: number; rowCount: number };
        preview: { sectionCount: number; cardCount: number; canSave: boolean; sections: Array<{ name: string; cards: number }> };
      };
      expect(lastPreview).toMatchObject({
        ok: true,
        alreadyHasChecklist: false,
        received: { sectionCount: PIECE_ONE.length, rowCount: cardsOf(PIECE_ONE) },
        preview: { sectionCount: PIECE_TWO.length, cardCount: cardsOf(PIECE_TWO), canSave: true },
      });
      expect(lastPreview.preview.sections.map((s) => [s.name, s.cards])).toEqual(PIECE_TWO.map((s) => [s.section, s.cards.length]));
      await stillOnlyPieceOne("the piece's preview wrote nothing");
      const pieceTwo = await client.call("set_checklist_import", { setId, text: lastPiece, fileName: FILE, piece: "last" });
      expect(pieceTwo, "the last piece's counts are the totals").toMatchObject({
        ok: true,
        fileName: FILE,
        sourceKind: "agentText",
        sectionCount: ORDER.length,
        rowCount: CARD_TOTAL,
        finished: true,
      });
      const again = (await client.call("set_checklist_import", { setId, text: CHECKLIST_TEXT })) as { ok: boolean; message: string };
      expect(again).toEqual({ ok: false, message: expect.stringMatching(/already has a checklist/) });
      expect(await client.call("set_checklist_import", { setId, text: lastPiece, fileName: FILE, piece: "next" }), "a piece after the last").toEqual({
        ok: false,
        message: expect.stringMatching(/already has a checklist/),
      });
      const stored = await setupNow();
      expect(stored, "the stored checklist holds the whole text's sections and cards").toMatchObject({
        checklistStored: true,
        checklistSourceKind: "agentText",
        checklistSectionCount: ORDER.length,
        checklistCardCount: CARD_TOTAL,
        jobs: { counts: NONE },
      });
      expect(stored, "no piece upload is open once the last is in").not.toHaveProperty("checklistUpload");

      // ══ 4. FETCH: the set's first ask, started by set_fetch, settles ══
      // Nothing has asked yet: the wizard was never opened, so no run exists and no ask has answered
      // (R2: a no-op set_fetch leaves settledAsk at -1), and the status says so (`asks: 0`).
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
        // The checklist is the only source with lists, so they open kept (NEO-1108): each a set of its
        // own, none saved yet, nothing Pending. The save then needs no actions.
        const setsOf = (o: ReconcileOptions) =>
          (o.dialog?.sets ?? []).map((s) => [s.title, s.saved, s.links.checklist.map((i) => i.name).join()]).sort();
        const lists = (saved: boolean) => made.map((m) => [m.row, saved, m.section]).sort();
        expect(setsOf(opened), `the ${which} lists open kept, none saved yet`).toEqual(lists(false));
        expect(opened.dialog!.pending, `nothing of ${which} is Pending`).toMatchObject({ checklist: [], bsc: [], sportlots: [] });
        const actions: Json[] = [];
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
        expect(setsOf(still), "the preview stored nothing").toEqual(lists(false));
        const saved = await client.call("set_reconcile_save", { setId, which, actions });
        expect(saved).toMatchObject({ ok: true, dryRun: false, wrote: true, unfinished: false });
        const reread = (await client.call("set_reconcile_options", { setId, which })) as ReconcileOptions;
        // The lists read kept before the save too, so `saved` is what proves the write (R2).
        expect(setsOf(reread), `the ${which} are saved, each linked to its section`).toEqual(lists(true));
        expect(reread.dialog!.pending.checklist, `nothing of ${which} is Pending now`).toEqual([]);
      };
      await reconcile("inserts", [SECTIONS.stars, SECTIONS.gold, SECTIONS.starsRed, SECTIONS.icons]);
      await reconcile("parallels", [SECTIONS.red]);

      // ══ 7. GROUP PARALLELS: the suggestions accepted, one insert placed by hand, one suggestion dropped ══
      const groupOptions = async () => {
        const g = (await client.call("set_group_options", { setId })) as { ok: boolean; inserts: GroupInsert[] };
        expect(g.ok, JSON.stringify(g)).toBe(true);
        return g.inserts;
      };
      const ungrouped = await groupOptions();
      const insertRow = (rows: GroupInsert[], name: string) => {
        const r = rows.find((i) => i.name === name);
        expect(r, `${name} is an insert`).toBeTruthy();
        return r!;
      };
      const starsRow = insertRow(ungrouped, SECTIONS.stars.row);
      expect(starsRow).toMatchObject({ cardCount: 2, parallels: [] });
      for (const s of [SECTIONS.gold, SECTIONS.starsRed]) {
        expect(insertRow(ungrouped, s.row), `${s.row} is suggested under Stars`).toMatchObject({
          cardCount: 2,
          suggestedParentRowId: starsRow.rowId,
        });
      }
      const iconsRow = insertRow(ungrouped, SECTIONS.icons.row);
      expect(iconsRow, "Icons' count fits no insert: no suggestion").toMatchObject({ cardCount: 1 });
      expect(iconsRow).not.toHaveProperty("suggestedParentRowId");
      const redRow = insertRow(ungrouped, SECTIONS.starsRed.row);
      const grouped = await client.call("set_group_save", {
        setId,
        acceptSuggested: true,
        placements: [
          { rowId: iconsRow.rowId, parentRowId: starsRow.rowId },
          { rowId: redRow.rowId, parentRowId: null },
        ],
      });
      expect(grouped, "Stars Gold (suggested) and Icons (by hand) move; Stars Red stays").toMatchObject({ ok: true, promoted: 2, skipped: [] });
      const regrouped = await groupOptions();
      expect(regrouped.map((i) => i.name).sort(), "Stars Gold and Icons left the top level").toEqual(
        [SECTIONS.stars.row, SECTIONS.starsRed.row].sort(),
      );
      expect(insertRow(regrouped, SECTIONS.stars.row).parallels.map((p) => p.name).sort()).toEqual(
        [SECTIONS.gold.row, SECTIONS.icons.row].sort(),
      );
      expect(insertRow(regrouped, SECTIONS.starsRed.row).parallels, "Stars Red holds nothing").toEqual([]);

      // ══ 8. ATTRIBUTES: six changes in one save, each answered on its own ══
      const grid = async () => {
        const a = (await client.call("set_attributes", { setId })) as { ok: boolean; rows: AttrRow[]; autographFormats: string[]; catalog: Array<{ key: string; kind: string }>; nextCursor: string | null };
        expect(a.ok, JSON.stringify(a).slice(0, 500)).toBe(true);
        return a;
      };
      const unset = await grid();
      expect(unset.autographFormats).toContain("On Card");
      expect(unset.catalog, "Relic is a yes/no attribute the grid sets").toContainEqual(expect.objectContaining({ key: "isRelic", kind: "yesNo" }));
      const rowOf = (rows: AttrRow[], name: string) => {
        const r = rows.find((x) => x.name === name);
        expect(r, `the grid has ${name}`).toBeTruthy();
        return r!;
      };
      const wholeSet = unset.rows.find((r) => r.role === "set");
      expect(wholeSet, "the grid's first row is the whole set").toBe(unset.rows[0]);
      const stars = rowOf(unset.rows, SECTIONS.stars.row);
      // R2: nothing set yet.
      expect(wholeSet).toMatchObject({ shortName: "", teams: { teams: [], noTeam: false } });
      expect(stars.autographFormat ?? "", "no format yet").toBe("");
      expect(stars.features).not.toHaveProperty("isRelic");
      const { teams: found } = (await client.call("team_search", { query: TEAM })) as { teams: Array<{ _id: string; name: string }> };
      expect(found.length, `team_search finds ${TEAM}`).toBeGreaterThan(0);
      const team = found[0];
      // NEO-1057: the set is born with its sport's league; `league_list` finds the one to give it.
      expect(wholeSet!.leagues?.map((l) => l.name), "the set's leagues before the save").toEqual([BORN_LEAGUE]);
      const { leagues } = (await client.call("league_list", {})) as { leagues: Array<{ _id: string; name: string; sportId: string }> };
      const sportId = leagues.find((l) => l._id === wholeSet!.leagues![0].leagueId)?.sportId;
      const league = leagues.find((l) => l.name === LEAGUE && l.sportId === sportId);
      expect(league, `league_list has Baseball's ${LEAGUE}`).toBeTruthy();
      const saved = await client.call("set_attributes_save", {
        setId,
        changes: [
          { rowId: wholeSet!.rowId, field: "shortName", value: SHORT_NAME },
          { rowId: stars.rowId, field: "autographFormat", value: "On Card" },
          { rowId: stars.rowId, field: "feature", key: "isRelic", value: "true" },
          { rowId: wholeSet!.rowId, field: "teams", teamIds: [team._id] },
          { rowId: stars.rowId, field: "feature", key: "isRelic", value: "yes" },
          { rowId: wholeSet!.rowId, field: "leagues", leagueIds: [league!._id] },
        ],
      });
      expect(saved).toEqual({
        ok: true,
        applied: 5,
        results: [
          { index: 0, ok: true },
          { index: 1, ok: true },
          { index: 2, ok: true },
          { index: 3, ok: true },
          { index: 4, ok: false, message: 'This is a yes/no switch: send "true", or "" to clear it.' },
          { index: 5, ok: true },
        ],
      });
      const set = await grid();
      const setRow = set.rows[0];
      expect(setRow).toMatchObject({ role: "set", shortName: SHORT_NAME, teams: { teams: [{ teamId: team._id }], noTeam: false } });
      expect(setRow.teams!.teams[0].name).toMatch(/Orioles/);
      expect(setRow.leagues, "the whole list is the one sent: NCAA in, the born league out").toEqual([
        { leagueId: league!._id, name: LEAGUE },
      ]);
      expect(rowOf(set.rows, SECTIONS.stars.row)).toMatchObject({ autographFormat: "On Card", features: { isRelic: "true" } });
      expect(rowOf(set.rows, SECTIONS.gold.row).autographFormat, "carried down to the parallel").toBe("On Card");
      expect(rowOf(set.rows, SECTIONS.icons.row).autographFormat, "carried down to the hand-placed parallel").toBe("On Card");

      // ══ 9. BUILD: every row, one at a time ══
      const started = (await client.call("set_build", { setId })) as { built: boolean; created: number };
      expect(started).toMatchObject({ built: true, created: ORDER.length, hasMore: false });
      const counts = async () => (await setupNow()).jobs.counts;
      // R5: the server builds the rows one at a time, so each row is its own 7 s step (NEO-940's
      // measure: about 3 s a checklist row with no marketplace id); a failed row stops the poll.
      for (let k = 1; k <= ORDER.length; k++) {
        // The poll reads the whole counts, so a red names where the build stood (row k of the total).
        await expect
          .poll(async () => { const c = await counts(); return c.built >= k || c.failed > 0 || c.parked > 0 ? "moved" : c; }, poll)
          .toBe("moved");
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
      await expect(panel.getByText(new RegExp(`^${ORDER.length} sections, ${CARD_TOTAL} cards\\. Saved `))).toBeVisible();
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
      // Stars Gold and Icons left the inserts' Ready list when Group Parallels put them under Stars.
      await reconcileScreen("Reconcile inserts", "Reconcile Inserts", [SECTIONS.stars, SECTIONS.starsRed]);
      for (const moved of [SECTIONS.gold, SECTIONS.icons]) {
        await expect(page.getByRole("textbox", { name: `NeonBinder set name for ${moved.row}`, exact: true })).toHaveCount(0);
      }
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
      const iconsInStars = starsBox.getByRole("group", { name: SECTIONS.icons.row, exact: true });
      await expect(iconsInStars.getByRole("checkbox", { name: `Select ${SECTIONS.icons.row}`, exact: true })).toBeVisible();
      await expect(iconsInStars.getByText("1 card", { exact: true })).toBeVisible();
      // Saved, so not suggested: their buttons read the bare name.
      await expect(goldInStars.getByRole("button", { name: SECTIONS.gold.row, exact: true })).toBeVisible();
      await expect(iconsInStars.getByRole("button", { name: SECTIONS.icons.row, exact: true })).toBeVisible();
      await expect(topLevel.getByRole("group", { name: SECTIONS.stars.row, exact: true })).toBeVisible();
      for (const moved of [SECTIONS.gold, SECTIONS.icons, SECTIONS.starsRed]) {
        await expect(topLevel.getByRole("group", { name: moved.row, exact: true })).toHaveCount(0);
      }
      // The dropped suggestion was the save's alone (nothing stores an answer, invariant 9): the
      // screen derives it again and offers Stars Red under Stars as "Suggested", unsaved, as the one
      // promotion its Save would make. Stars Red's own row is still top-level (set_group_options above).
      const redInStars = starsBox.getByRole("group", { name: SECTIONS.starsRed.row, exact: true });
      await expect(redInStars.getByRole("button", { name: `${SECTIONS.starsRed.row} Suggested`, exact: true })).toBeVisible();
      await expect(groupStep.getByText("1 promotion, 0 demotions", { exact: true })).toBeVisible();

      await rail.getByRole("link", { name: /^Attributes\s*, / }).click();
      await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
      const attrGrid = page.getByRole("group", { name: GRID });
      const format = (row: string) =>
        attrGrid
          .getByRole("radiogroup", { name: `Autograph format for ${row}`, exact: true })
          .getByRole("radio", { name: `Autograph format On Card for ${row}`, exact: true });
      await expect(format(SECTIONS.stars.row)).toHaveAttribute("aria-checked", "true");
      await expect(attrGrid.getByRole("textbox", { name: "Set name in titles for the whole set", exact: true })).toHaveValue(SHORT_NAME);
      await expect(attrGrid.getByRole("button", { name: `Relic for ${SECTIONS.stars.row}`, exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(attrGrid.getByRole("button", { name: "Relic for the whole set", exact: true })).toHaveAttribute("aria-pressed", "false");
      // The grid has no team column: the whole set's team is proven by the set_attributes read above.
      await attrGrid.getByRole("button", { name: "Show all parallels", exact: true }).click();
      await expect(format(SECTIONS.gold.row)).toHaveAttribute("aria-checked", "true");
      await expect(format("Base")).toHaveAttribute("aria-checked", "false");

      await railStep("Build", "done").click();
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
      const ledger = buildResults(page);
      for (const s of ORDER) {
        await expect(ledger.getByRole("listitem").filter({ hasText: new RegExp(`^${s.row}: `) })).toHaveText(
          `${s.row}: Built ${builtOf(s).length} cards`,
        );
      }
      await expect(page.getByText(`Built ${ORDER.length} of ${ORDER.length}`, { exact: true }).first()).toBeVisible();

      // Navigation lives in the URL: Back returns to Attributes, then to Group Parallels.
      await page.goBack();
      await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
      await page.goBack();
      await expect(goldInStars).toBeVisible();

      // The set's own Attributes panel in the Set Builder: its League control has NCAA alone (NEO-1057).
      await page.goto(setUrl);
      await expect(columnOption(page, "Variant Types", PARALLELS)).toBeVisible();
      await openAttributesPanel(page);
      const leagueChips = page
        .getByRole("region", { name: "Set attributes panel" })
        .getByRole("group", { name: "League", exact: true })
        .getByRole("listitem");
      await expect(leagueChips).toHaveCount(1);
      await expect(leagueChips).toContainText(LEAGUE);

      // ══ 11. THE KEY GOES ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;

      // ══ 12. THE SET BUILDER: the built cards, then TIDY (they name catalogue players) ══
      const tidy = async (cards: readonly Card[]) => {
        for (const card of cards) {
          await expect(editCardButton(page, card.number)).toBeVisible();
          await deleteCardButton(page, card.number).click();
          await confirmDeleteCardButton(page, card.number).click();
          await expect(editCardButton(page, card.number)).toHaveCount(0);
        }
      };
      for (const parallel of [SECTIONS.gold, SECTIONS.icons]) {
        await drillToCustom(page, { ...target, variantType: "Insert", variant: SECTIONS.stars.row });
        await columnOption(page, "Parallels", parallel.row).click();
        await tidy(builtOf(parallel));
      }
      await drillToCustom(page, { ...target, variantType: "Insert", variant: SECTIONS.starsRed.row });
      await tidy(SECTIONS.starsRed.cards);
      await drillToCustom(page, { ...target, variantType: "Insert", variant: SECTIONS.stars.row });
      await tidy(SECTIONS.stars.cards);
      await drillToCustom(page, { ...target, variantType: PARALLELS, variant: SECTIONS.red.row });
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
      if (keyLive) {
        await page.goto("/profile/api-keys").catch(() => {});
        await revokeApiKey(page, keyName).catch(() => {});
      }
    }
  },
);

