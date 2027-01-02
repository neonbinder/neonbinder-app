// R1, NEO-940: an LLM client signed in with an admin's own API key runs a set's Set Up fetch and
// build over NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`), with no wizard tab open,
// and the Build step shows every row built. The operator meets it like this:
//   1. A per-attempt hand-made set is walked through the wizard's earlier steps in the screens
//      (Checklist, Fetch, Map Base, Reconcile inserts, Group Parallels) up to Attributes, where Build
//      it is NOT pressed. The page then leaves the wizard for Profile -> API Keys, which makes a key
//      (support/api-keys.ts; a key made there carries no scopes, so it reads as every MCP scope).
//   2. With the key as a Bearer (support/mcp-client.ts): tools/list offers `set_setup`, `set_fetch`,
//      `set_build` and `set_build_job`. `set_setup` answers a plain status (eligible, the set's
//      facts, the checklist stored, no build rows yet) that names no actor, no executor session, no
//      starter and no marketplace field. `set_fetch` answers `{ requested: true }` and the server's
//      fetch driver asks the lists once more and settles (polled through `set_setup`).
//   3. `set_build` (no `parallelSourceId`: the set has a Base) answers `{ built: true, … }` with the
//      three rows it queued, and the server builds them all (polled through `set_setup`). NEO-1107:
//      the third is Stars Gold, a parallel of Stars with a checklist section of its own (one of
//      Stars' two cards, and one card Stars doesn't have). `set_setup` reads it built, not failed,
//      with one note naming the Stars card it doesn't hold (`leftOff`). `set_build` pressed again on
//      the finished set answers `{ built: false, reason }` as data. `set_build_job` with a jobId
//      that is no build row, and with an action that is neither retry nor skip, is a tool error
//      (`isError: true`, no result), never a pass, and changes nothing.
//      While it builds, `set_setup` with `compact` (NEO-1006, the poll's form) counts the same rows
//      and adds `fetch.lineCounts`, which the full form leaves out.
//   4. The page proves it: the Build step, opened by its URL, reads "Built 3 of 3" and "Built 2
//      cards" for Base, Stars and Stars Gold; Back returns to API Keys. At the end the Set Builder's
//      Stars Gold holds exactly its section's two cards (NEO-1107).
//   5. NEO-1048, a row added after the build finished: with the set built, `set_build` answers "Every
//      row in this set is already built."; the admin then deletes Base #2 by hand and adds the insert
//      `Stars Red` in the Set Builder, the client puts it under Stars (`set_group_save`), and `set_build`
//      queues that ONE row and builds it (2 cards, copied whole from Stars: no section lists it, so it
//      has no note). The Base, Stars and Stars Gold keep exactly the cards they had (`set_cards`
//      before and after are equal, ids included; the deleted #2 is not back, which a rebuilt Base
//      would bring). Once more `set_build` says every row is built. The Build step reads "Built 4 of 4".
//   6. NEO-1176: `set_build` with `linkRemaining` is refused as data with the product's sentence for a
//      set no marketplace holds, "This set has no cards left to link.", and no row is queued.
//
// NOT COVERED HERE, linkRemaining on a set a marketplace holds (its "Run set_fetch first…" refusal and
// the linking run itself): this hand-made set has no marketplace id, so neither is reachable. They need
// a REAL set with a linked row beside an unlinked one; every small set the fake BSC has recorded with
// more than a Base is another spec's own (SET-REGISTRY.md). convex/setUp tests cover the gate, and
// set-selector/set-up-wizard-links-an-existing-sets-cards-to-bsc.spec.ts the linking run from the screen.
//
// Planted breaks, each red at its own assert: set_build not passing `onlyNew` (registry.ts; "already
// built"), `go` requeueing the built rows on an `onlyNew` ask (setUp.ts; "card for card": Base #2 is
// back), compact without `lineCounts` (setUpStatus.ts), the linkRemaining refusal skipped (setUp.ts).
// NEO-1107's: a card its section doesn't list copied anyway (parallelChecklistBuild.ts; "Stars Gold:
// Built 2 cards"), a note without `leftOff` (setUpStatus.ts; "the parallel's with its note").
//
// R2: the fetch poll waits for the ask `set_fetch` itself started (asks + 1, settled), so a no-op
// `set_fetch` leaves it red; the build poll starts from zero built rows read before `set_build`;
// each refusal is followed by a read that the rows are unchanged; the ledger is read on the page.
// A parallel copied whole from Stars also holds two cards, so Stars Gold is read card by card.
//
// NO MARKETPLACE IDS, ON PURPOSE: nothing beneath the set carries a marketplace id, so the fetch
// driver has no line to ask a marketplace for and settles on our own work, and every row builds from
// the stored checklist (7 s each, R5). The marketplace side of the server fetch (BSC and SportLots
// lines, their failures and retries) is unit-tested in convex/setUpFetchDriver.test.ts and
// convex/lib/setUp/fetchDriverLoop.test.ts; the closed-tab build in
// set-selector/set-up-wizard-build-goes-on-with-the-tab-closed.spec.ts.
//
// DESKTOP ONLY (project-scope.mjs): the endpoint has no screen of its own; it is driven through
// Node's `fetch`, and the screens read here (the wizard steps, the Build step, API Keys)
// are checked on the phone by their own specs.
//
// SECRET (GUIDE hard rule 7): the key is revealed once inside `createApiKey`, which blanks the page
// on any failure there; screenshots and traces are off for this file (a local trace records the
// request headers, and every call carries the key). The key lives in memory only, expires in a day,
// and is revoked in the body, or in the finally when the body failed after making it.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `msu`): ONE hand-made set per attempt, `msu<token>`, under
// the REAL `Baseball` › 2024 › `Topps`, made as `suc`'s is (an empty `Insert` type, then a `Base`
// type by hand, no marketplace id anywhere beneath it). The checklist is pasted in the wizard and
// KEPT: `BASE CARDS` (#1 Gunnar Henderson, #2 Colt Keith), `STARS` (#SC-1 Gunnar Henderson,
// #SC-2 Colt Keith) and `STARS GOLD` (#SC-1 Gunnar Henderson, #SC-3 Aaron Judge), each `No Team`
// (a claim, so no card is asked anything and every row builds clean; the seed holds each name once,
// read only). Map Base links BASE CARDS; Reconcile inserts keeps the inserts `Stars` and `Stars
// Gold`; Group Parallels saves its suggestion, Stars Gold under Stars (equal counts, NEO-854);
// `set_build` COMMITS the six cards, and two more in the parallel `Stars Red` added by hand and placed
// under Stars; all eight are DELETED (Base #2 mid-way, the rest at the end) so no catalogue player
// keeps a card here. The set, its rows, its checklist and its finished run stand
// (per attempt, read by no other spec). Re-runnable without a re-seed.
//
// The walk to Attributes is written here, not shared with the closed-tab spec (R3): that spec's walk
// ends by pressing Build it in the page, which is what this one must not do.
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { setChecklistPanel } from "../../support/published-checklist";
import { columnOption, columnSelection, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { buildResults, expectKeptLists, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

test.use({ screenshot: "off", trace: "off" });

const BASE = [
  { number: "1", player: "Gunnar Henderson" },
  { number: "2", player: "Colt Keith" },
] as const;
const INSERT = {
  section: "STARS",
  name: "Stars",
  cards: [
    { number: "SC-1", player: "Gunnar Henderson" },
    { number: "SC-2", player: "Colt Keith" },
  ],
} as const;
/** NEO-1107: a parallel of the insert whose own section lists one of its two cards and one new one. */
const PARALLEL = {
  section: "STARS GOLD",
  name: "Stars Gold",
  cards: [INSERT.cards[0], { number: "SC-3", player: "Aaron Judge" }],
  leftOff: INSERT.cards[1],
} as const;
const ROWS = ["Base", INSERT.name, PARALLEL.name] as const;
/** The row added by hand once the build has finished: no section lists it, so it copies its source's cards. */
const ADDED = "Stars Red";
const EVERY_ROW_BUILT = "Every row in this set is already built.";
const NOTHING_LEFT_TO_LINK = "This set has no cards left to link.";

type Counts = { queued: number; building: number; parked: number; failed: number; built: number; skipped: number };
type Card = { cardId: string; rowId: string; number: string };
type Setup = {
  eligible: boolean;
  linking: boolean;
  paused: boolean;
  title: string;
  facts: Json;
  parallelSource: unknown;
  checklistStored: boolean;
  fetch: {
    driver: { listsState: string; asks: number; settledAsk: number; askAgain: boolean; retrying: boolean };
    lines: Array<{ status: string }>;
    lineCounts?: { waiting: number; fetching: number; ok: number; failed: number };
  };
  jobs: { counts: Counts; open: unknown[]; notes: unknown[] };
};
const NONE: Counts = { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 };

test(
  "MCP — an admin's API key fetches and builds a set's Set Up over the remote endpoint with no wizard open, and the Build step shows every row built; a row added afterwards builds alone (NEO-940, NEO-1048, NEO-1107)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const SET = `msu${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const keyName = `msu${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: an empty Insert type, then the Base (R9), walked up to Attributes ══
      await drillToCustom(page, { ...target, variantType: "Insert" });
      await drillToCustom(page, target);
      await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
      await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
      // The set the client is asked about, as the address bar names it.
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      // The door is on the set's own row, not on its Base.
      await page.goBack();
      await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
      await expect(columnOption(page, "Variant Types", "Insert")).toBeVisible();
      await page.getByRole("link", { name: "Set up this set", exact: true }).click();

      await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
      const line = (c: { number: string; player: string }) => `${c.number} ${c.player} - No Team`;
      await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
      const preview = page.getByRole("dialog", { name: "Checklist preview" });
      await preview
        .getByRole("textbox", { name: "Paste the set's checklist" })
        .fill(
          ["BASE CARDS", ...BASE.map(line), ...[INSERT, PARALLEL].flatMap((s) => [s.section, ...s.cards.map(line)]), ""].join("\n"),
        );
      await expect(preview.getByText("3 sections", { exact: true })).toBeVisible();
      await expect(preview.getByText("6 cards", { exact: true })).toBeVisible();
      await preview.getByRole("button", { name: "Save checklist" }).click();
      await expect(preview).toBeHidden();
      await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page).click();

      // Fetch: nothing to ask (no marketplace id).
      await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
      await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page).click();

      // Map Base saves its lone pre-pick, BASE CARDS, and goes on (NEO-724) to Reconcile inserts,
      // where STARS and STARS GOLD open kept as their own inserts (NEO-1108).
      await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
      await expectKeptLists(page, [INSERT, PARALLEL]);
      await expect(setUpNext(page, "Save 2 sets")).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page, "Save 2 sets").click();

      // Group Parallels suggests Stars Gold under Stars (2 cards each); its Save makes it a parallel.
      await expect(page.getByRole("heading", { name: "Group Parallels" }).first()).toBeVisible();
      await expect(
        page
          .getByRole("group", { name: `Parallels of "${INSERT.name}"`, exact: true })
          .getByRole("button", { name: `${PARALLEL.name} Suggested`, exact: true }),
      ).toBeVisible();
      await expect(setUpNext(page, "Save 1 change")).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page, "Save 1 change").click();

      // Attributes: Build it is offered and NOT pressed; the client presses it instead.
      await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
      await expect(setUpNext(page, "Build it")).not.toHaveAttribute("aria-disabled", "true");
      const buildStep = new URL(page.url());
      buildStep.searchParams.set("step", "build");

      // ══ 2. THE KEY: the page leaves the wizard, so no tab has Set Up open from here ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;

      const client = mcpClient(await mcpSiteUrl(page), key);
      await client.initialize();
      expect(await client.toolNames()).toEqual(
        expect.arrayContaining(["set_setup", "set_fetch", "set_build", "set_build_job"]),
      );
      const setupNow = async (form: { compact?: true } = {}): Promise<Setup> => {
        const { setup } = (await client.call("set_setup", { setId, ...form })) as { setup: Setup | null };
        expect(setup, "set_setup knows the set").not.toBeNull();
        return setup!;
      };

      // ══ 3. SET_SETUP: a plain status, nothing about who runs it or where it lists ══
      const before = await setupNow();
      expect(before).toMatchObject({
        eligible: true,
        linking: false,
        paused: false,
        title: `Set up 2024 ${SET}`,
        facts: { setName: SET, year: "2024", hasBase: true, hasInsertType: true, hasParallelType: false },
        parallelSource: null,
        checklistStored: true,
        jobs: { counts: NONE, open: [], notes: [] },
      });
      expect(JSON.stringify(before), "set_setup names no actor, session, starter or marketplace field").not.toMatch(
        /"(actorUserId|actorId|executorSession|startedByUserId|sessionId|platform\w*)"\s*:/,
      );

      // ══ 4. SET_FETCH: the server asks the lists once more and settles ══
      const asks = before.fetch.driver.asks;
      expect(before.fetch.driver.listsState, "the wizard's own fetch has settled").toBe("done");
      expect(await client.call("set_fetch", { setId })).toEqual({ requested: true });
      // R5: no marketplace id, so the driver's lap is our own work, 7 s.
      await expect
        .poll(async () => (await setupNow()).fetch.driver, { timeout: MCP_BUDGET, intervals: [250] })
        .toEqual({ listsState: "done", asks: asks + 1, settledAsk: asks + 1, askAgain: false, retrying: false });

      // ══ 5. SET_BUILD: every row queued, then built by the server ══
      const started = await client.call("set_build", { setId });
      expect(started).toEqual({ built: true, runId: expect.any(String), created: ROWS.length, hasMore: false });
      // NEO-1006: the compact form, read while the build runs (the first two rows take about 5.7 s, a
      // call about 0.55 s): every row counted, at least one still to build, and the fetch lines' counts.
      const building = await setupNow({ compact: true });
      const { queued, building: inHand, built } = building.jobs.counts;
      expect(queued + inHand + built, "compact counts every row").toBe(ROWS.length);
      expect(queued + inHand, "the build is still running").toBeGreaterThan(0);
      expect(building).toMatchObject({ eligible: true, title: `Set up 2024 ${SET}`, checklistStored: true });
      expect(building.fetch.lineCounts, "compact counts the fetch lines by status").toEqual({
        waiting: 0,
        fetching: 0,
        ok: expect.any(Number),
        failed: 0,
      });
      expect(building.fetch.lines, "and lists none that settled").toEqual([]);
      // R5: the server builds the two checklist rows one at a time (one checklist job at a time) and
      // the parallel after its source, so each row is its own 7 s step, as `followParallelBuild` takes a parallel build one row at a
      // time (NEO-722). Measured on this worktree's deployment: 2.9 s and 2.7 s a row, the second done
      // 5.7 s after set_build; one set_setup call is about 0.55 s, so the poll reads every 250 ms.
      const counts = async () => (await setupNow()).jobs.counts;
      const poll = { timeout: MCP_BUDGET, intervals: [250] };
      for (let row = 1; row < ROWS.length; row++) {
        await expect.poll(async () => { const c = await counts(); return c.built >= row || c.failed > 0; }, poll).toBe(true);
      }
      await expect.poll(counts, poll).toEqual({ ...NONE, built: ROWS.length });
      // NEO-1107: the parallel's row is built with one note, the Stars card its section doesn't list
      // (read once below, after the refusals, and again once the added row is built).
      // Nothing to act on (`check`), and no other row has anything to say.
      const jobsBuilt = {
        counts: { ...NONE, built: ROWS.length },
        open: [],
        openTruncated: false,
        notes: [
          {
            jobId: expect.any(String),
            name: PARALLEL.name,
            leftOff: `1 card from its parent is on no list for this parallel and was left off: #${PARALLEL.leftOff.number} ${PARALLEL.leftOff.player}.`,
          },
        ],
        notesTruncated: false,
      };

      // Pressed again on the finished build: refused as data, not a thrown tool error.
      const again = await client.call("set_build", { setId });
      expect(again).toEqual({ built: false, reason: EVERY_ROW_BUILT });

      // ══ 6. SET_BUILD_JOB: a row that is no build row, an action that is none: tool errors ══
      expect(await client.toolError("set_build_job", { jobId: `notajob${env.ATTEMPT_TOKEN}`, action: "retry" })).toMatch(
        /^NeonBinder could not run this tool/,
      );
      expect(await client.toolError("set_build_job", { jobId: `notajob${env.ATTEMPT_TOKEN}`, action: "rebuild" })).toMatch(
        /action/,
      );
      expect((await setupNow()).jobs, "every row still built, the parallel's with its note: the refusals changed nothing").toEqual(jobsBuilt);
      expect((await setupNow()).fetch, "only the compact form carries lineCounts").not.toHaveProperty("lineCounts");

      // ══ 7. THE PAGE: the Build step's ledger shows every row built ══
      await page.goto(`${buildStep.pathname}${buildStep.search}`);
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
      const ledger = buildResults(page);
      for (const row of ROWS) {
        await expect(ledger.getByRole("listitem").filter({ hasText: new RegExp(`^${row}: `) })).toHaveText(
          `${row}: Built 2 cards`,
        );
      }
      await expect(page.getByText(`Built ${ROWS.length} of ${ROWS.length}`, { exact: true }).first()).toBeVisible();

      // Navigation lives in the URL: Back returns to API Keys.
      await page.goBack();
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();

      // ══ 8. A ROW ADDED AFTER THE BUILD (NEO-1048): only it is built ══
      // Production's Set Builder offers Map Base on a Base no marketplace links: Cancel writes nothing.
      const openBase = async () => {
        await drillToCustom(page, target);
        await columnOption(page, "Variant Types", "Base").click();
        const picker = page.getByRole("dialog", { name: "Select Base Set" });
        await expect(picker).toBeVisible();
        await picker.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(picker).toBeHidden();
      };
      const removeCard = async (number: string) => {
        await deleteCardButton(page, number).click();
        await confirmDeleteCardButton(page, number).click();
        await expect(editCardButton(page, number)).toHaveCount(0);
      };
      const cardsNow = async (): Promise<Card[]> => {
        const listed = (await client.call("set_cards", { setId })) as { ok: boolean; complete: boolean; cards: Card[] };
        expect(listed, "set_cards lists the whole set in one page").toMatchObject({ ok: true, complete: true });
        return listed.cards;
      };
      const numbers = (cards: Card[]) => cards.map((c) => c.number).sort();
      await page.goto("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible();
      // The mark a rebuild would undo: the checklist still holds #2, so a Base built again has it back.
      await openBase();
      await removeCard(BASE[1].number);
      await expect(editCardButton(page, BASE[0].number)).toBeVisible();
      // The new row: an insert by hand, grouped under Stars by the client, so Stars is its source.
      await drillToCustom(page, { ...target, variantType: "Insert" });
      await selectOrCreate(page, "Inserts", ADDED, { via: "list", confirm: "required" });
      await expect(columnSelection(page, "Inserts", ADDED)).toBeVisible();
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const { inserts } = (await client.call("set_group_options", { setId })) as {
        inserts: Array<{ rowId: string; name: string }>;
      };
      const rowOf = (name: string) => inserts.find((row) => row.name === name)?.rowId;
      expect(rowOf(ADDED), "the added insert is there").toBeTruthy();
      expect(
        await client.call("set_group_save", { setId, placements: [{ rowId: rowOf(ADDED), parentRowId: rowOf(INSERT.name) }] }),
      ).toMatchObject({ ok: true, promoted: 1 });

      const kept = [BASE[0], ...INSERT.cards, ...PARALLEL.cards].map((c) => c.number).sort();
      const cardsBefore = await cardsNow();
      expect(numbers(cardsBefore), "the built rows' cards, the added row empty").toEqual(kept);
      const added = await client.call("set_build", { setId });
      expect(added, "one row queued: the added one").toEqual({ built: true, runId: started.runId, created: 1, hasMore: false });
      // R5: one parallel row copied from its source, our own work: 7 s.
      await expect.poll(counts, poll).toEqual({ ...NONE, built: ROWS.length + 1 });
      const cardsAfter = await cardsNow();
      const builtRows = new Set(cardsBefore.map((c) => c.rowId));
      expect(cardsAfter.filter((c) => builtRows.has(c.rowId)), "the built rows are as they were, card for card").toEqual(cardsBefore);
      expect(numbers(cardsAfter.filter((c) => !builtRows.has(c.rowId))), "the added row has Stars' two cards").toEqual(
        INSERT.cards.map((c) => c.number),
      );
      expect(await client.call("set_build", { setId }), "a second set_build has nothing to build").toMatchObject({
        built: false,
        reason: EVERY_ROW_BUILT,
      });

      // ══ 9. LINK REMAINING (NEO-1176) on a set no marketplace holds: refused, nothing queued ══
      expect(await client.call("set_build", { setId, linkRemaining: true })).toMatchObject({
        built: false,
        reason: NOTHING_LEFT_TO_LINK,
      });
      expect(await setupNow(), "both refusals queued nothing and began no linking run").toMatchObject({
        linking: false,
        // The added row, copied whole, has nothing to say; Stars Gold still says what it left off.
        jobs: { ...jobsBuilt, counts: { ...NONE, built: ROWS.length + 1 } },
      });
      expect(await cardsNow(), "and changed no card").toEqual(cardsAfter);

      await page.goto(`${buildStep.pathname}${buildStep.search}`);
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
      await expect(ledger.getByRole("listitem").filter({ hasText: new RegExp(`^${ADDED}: `) })).toHaveText(`${ADDED}: Built 2 cards`);
      await expect(page.getByText(`Built ${ROWS.length + 1} of ${ROWS.length + 1}`, { exact: true }).first()).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;

      // ══ 10. THE PARALLEL'S CARDS (NEO-1107): its section's two, not the Stars card it doesn't list ══
      await page.goto("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible();
      await drillToCustom(page, { ...target, variantType: "Insert", variant: INSERT.name });
      // Stars does hold the card its parallel left off (R2: the pair of the count below).
      await expect(editCardButton(page, PARALLEL.leftOff.number)).toBeVisible();
      await columnOption(page, "Parallels", PARALLEL.name).click();
      for (const card of PARALLEL.cards) {
        await expect(
          page.getByRole("button", { name: `Edit card ${card.number}, ${card.player}`, exact: true }),
        ).toBeVisible();
      }
      await expect(editCardButton(page, PARALLEL.leftOff.number)).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Edit card / })).toHaveCount(PARALLEL.cards.length);

      // ══ 11. TIDY: the cards name catalogue players, so they go (the set and its run stand) ══
      for (const card of PARALLEL.cards) await removeCard(card.number);
      await drillToCustom(page, { ...target, variantType: "Insert", variant: INSERT.name });
      await columnOption(page, "Parallels", ADDED).click();
      for (const card of INSERT.cards) {
        await expect(editCardButton(page, card.number)).toBeVisible();
        await removeCard(card.number);
      }
      await drillToCustom(page, { ...target, variantType: "Insert", variant: INSERT.name });
      for (const card of INSERT.cards) await removeCard(card.number);
      await openBase();
      await removeCard(BASE[0].number);
    } finally {
      if (keyLive) {
        // The body failed after making the key: revoke it here (it would expire in a day anyway).
        await page.goto("/profile/api-keys").catch(() => {});
        await revokeApiKey(page, keyName).catch(() => {});
      }
    }
  },
);
