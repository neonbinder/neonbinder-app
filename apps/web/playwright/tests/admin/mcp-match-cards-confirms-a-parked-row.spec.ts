// R1, NEO-942: an LLM client signed in with an admin's own API key answers Match Cards on a Set Up row
// that parked, over NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`), with no dialog open:
// it reads what the row asks, previews the answers, confirms them, and the row is built with the cards
// the answers chose.
//
// The operator meets it like this:
//   1. A real BSC set is walked through the Set Up wizard's earlier steps in the screens (Checklist, a
//      pasted checklist, Fetch, the Map Base the wizard saves itself) up to Attributes, where Build it
//      is NOT pressed. The page then leaves the wizard for Profile -> API Keys, which makes a key
//      (support/api-keys.ts; a key made there carries no scopes, so it reads as every MCP scope).
//   2. `set_build` queues the Base row and the server fetches it from BSC and the stored checklist.
//      Two sources returned cards and they do not all match at 100% (rule 7), so the row PARKS
//      (polled through `set_setup`, which lists it open with its jobId).
//   3. `match_cards_questions` lists what the dialog would ask: the one matched pair that needs
//      someone (#1 Scott Brower: BSC's `1` against the checklist's `NNO`, names agree, numbers
//      differ, BSC's digits preselected) and the one checklist row no card took (#19, the minted
//      name). 17 pairs match at 100% and are not listed.
//   4. `match_cards_preview` (dryRun) with no actions would drop #19; with KEEP_CHECKLIST for #19
//      and CHOOSE_NUMBER `NNO` for the pair it would save all 19 and drop none. A preview writes
//      nothing: the Build step, opened by its URL, still reads the row "Needs matching" with its
//      "Match Cards for Base" door.
//   5. The admin has the row's Match Cards dialog open on the Build step, ready to Confirm, when
//      `match_cards_confirm` with the same actions answers `scheduled: true`: the server took the
//      row's confirm lease and its tail is committing the cards as the admin. The admin presses the
//      dialog's Confirm right then: nothing commits, the dialog closes, focus is back on the row's
//      "Match Cards for Base", and an alert names the row and says an agent is confirming it. The
//      button is held (`aria-disabled`, still focusable), described by its reason under the row,
//      "An agent is confirming this row." The tail ends the row built (polled through `set_setup`).
//      A second MCP confirm with the same attempt and batch is refused as data (no longer parked).
//   6. The page proves it: the Build step's ledger reads the Base built, and the Set Builder's Base
//      lists 19 cards once (the browser's refused Confirm committed nothing), Scott Brower as #NNO
//      (the number the client chose, not the preselect) with no #1 card, and the kept card #19.
//
// R2: the park poll starts from zero parked rows read right after `set_build`; the preview's two
// calls differ only by the actions, so a preview that ignored them goes red; the page is read
// parked after the preview and built after the confirm; the chosen number is read on the page, and
// the preselect it overrides is read in the questions, so a confirm that dropped CHOOSE_NUMBER
// shows #1 and goes red. The held button and the refusal are read while the MCP's lease is live
// (the claim lands before `match_cards_confirm` answers, so both are read after it and before the
// tail builds the row), and the row is read built after: a Build step that ignored `confirming`
// goes red at the held button, and a browser Confirm that took a row an agent holds shows no alert
// and leaves the page on a second commit.
//
// DESKTOP AND MOBILE: the Build step's held button and its refusal alert are screens of their own,
// so the phone runs the whole flow too (the wizard rail sits behind its toggle there). Each project
// gets its own seed (GUIDE, "Desktop and mobile"), so the one fresh-only set serves both.
//
// SECRET (GUIDE hard rule 7): the key is revealed once inside `createApiKey`, which blanks the page
// on any failure there; screenshots and traces are off for this file (a local trace records the
// request headers, and every call carries the key). The key lives in memory only, expires in a day,
// and is revoked in the body, or in the finally when the body failed after making it.
//
// FIXTURE (R7a, SET-REGISTRY.md: "Hockey → 1995 → Unknown (via the All Brands view) → Memphis
// RiverKings CHL"): a REAL set, because a row parks only when a marketplace returned cards beside
// the checklist (a hand-made set never carries a BSC id). It was a registered spare; this spec is
// its SOLE WRITER and is FRESH-ONLY: a rerun on the same seed fails by name at the "Set up this set"
// door (the first run's cards are there; rerun with --fresh). The set is BSC-only (no SportLots id),
// so the path is the same whether SportLots is paused or live. Its Variant Types sync from BSC on
// the first visit (the Base gets its BSC variant); the checklist is pasted in the wizard: BSC's 18
// cards as the fake's recording names them, #1 Scott Brower printed `NNO`, plus `mcc<token>` #19,
// a card BSC does not list, every row `No Team` (a claim, so no card is asked of BSC one by one).
// `set_build` COMMITS 19 cards. Hockey's catalogue players are NHL-only, so no name links and the
// row is left to tidy, which this spec does not walk. Nothing removes what it writes: the next seed
// is its cleanup.
import type { APIRequestContext } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { expectAfterMarketplace } from "../../support/marketplace-wait";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { matchCardsDialog, setChecklistPanel } from "../../support/published-checklist";
import { columnOption, columnSearch, drillToColdManufacturer, setBuilderReady } from "../../support/set-builder";
import { buildResults, setUpFooter, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

test.use({ screenshot: "off", trace: "off" });

const SET = "Memphis RiverKings CHL";
const ANCESTORS = { sport: "Hockey", year: "1995", manufacturer: "All Brands" } as const;
/** BSC's 18 Base cards (the fake's recording), numbered 1-18 in this order. */
const BSC_PLAYERS = [
  "Scott Brower", "Dan Brown", "Jamie Cooke", "Kevin Evans", "Brent Fleetwood", "Ron Fogarty",
  "Trent Gleason", "Derek Grant", "Mike Jackson", "Scott Kelsey", "Steve Magnusson", "Carl Menard",
  "Chris Morque", "Rick Robus", "Andy Ross", "Stephane Roy", "Doug Stromback", "Herb Boxer",
] as const;
/** The pair whose numbers differ: BSC numbers him 1, the checklist prints NNO. */
const DIFFERS = { player: "Scott Brower", bsc: "1", checklist: "NNO" } as const;
/** The checklist row no BSC card takes. */
const ONLY_NUMBER = "19";
const CARDS = BSC_PLAYERS.length + 1;

type Counts = { queued: number; building: number; parked: number; failed: number; built: number; skipped: number };
type OpenJob = { jobId: string; name: string; status: string; attempts: number; sources?: string[] };
type Setup = { jobs: { counts: Counts; open: OpenJob[]; openTruncated: boolean } };
type Sourced = { source: string; value: string };
type Item = {
  kind: "matched" | "unmatched" | "checklistRow";
  handle: string;
  number: string;
  name: string;
  numbers?: { options: Sourced[]; chosen: string; differ: boolean };
  actions: string[];
};
type Questions = { ok: boolean; attempt: number; batchId: string; counts: Json; total: number; nextOffset: number | null; items: Item[] };
const NONE: Counts = { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 };

test(
  "MCP — an admin's API key answers Match Cards on a parked Set Up row over the remote endpoint: questions, a preview that saves nothing, a confirm that builds the row with the chosen number and the kept checklist card (NEO-942)",
  { tag: ["@admin"] },
  async ({ page, signIn, env, playwright, isMobile }) => {
    const ONLY = `mcc${env.ATTEMPT_TOKEN}`;
    const keyName = `mcc${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    let api: APIRequestContext | undefined;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: the real set, its Variant Types synced from BSC, walked up to Attributes ══
      await drillToColdManufacturer(page, env, ANCESTORS);
      await expectAfterMarketplace(page, page.getByRole("listbox", { name: "Sets" }), {
        platform: "BuySportsCards",
        what: "the Sets list",
      });
      await columnSearch(page, "Sets").fill(SET);
      await columnOption(page, "Sets", SET).click();
      await expectAfterMarketplace(page, columnOption(page, "Variant Types", "Base"), {
        platform: "BuySportsCards",
        what: "the set's Variant Types synced from BSC",
      });
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      // Fresh-only precondition: a brand-new set (one Base, no cards) opens the wizard from the start.
      const setUpDoor = page.getByRole("link", { name: "Set up this set", exact: true });
      await expect(setUpDoor, "fresh-only: a rerun on the same seed finds the set built (rerun with --fresh)").toBeVisible();
      await setUpDoor.click();

      await expect(setUpStepHeading(page, "Checklist")).toBeVisible();
      await setChecklistPanel(page).getByRole("button", { name: "Paste one instead" }).click();
      const preview = page.getByRole("dialog", { name: "Checklist preview" });
      const lines = BSC_PLAYERS.map((player, i) => `${player === DIFFERS.player ? DIFFERS.checklist : i + 1} ${player} - No Team`);
      await preview
        .getByRole("textbox", { name: "Paste the set's checklist" })
        .fill(["BASE CARDS", ...lines, `${ONLY_NUMBER} ${ONLY} - No Team`, ""].join("\n"));
      await expect(preview.getByText("1 section", { exact: true })).toBeVisible();
      await expect(preview.getByText(`${CARDS} cards`, { exact: true })).toBeVisible();
      await preview.getByRole("button", { name: "Save checklist" }).click();
      await expect(preview).toBeHidden();
      await setUpNext(page).click();

      await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
      await expectAfterMarketplace(page, setUpFooter(page).getByRole("button", { name: "Next", exact: true, disabled: false }), {
        platform: "BuySportsCards",
        what: "the Fetch step's Next",
      });
      await setUpNext(page).click();

      // The Variant Types sync mapped the Base to BSC, so the rail shows Map Base done and Next goes
      // past it (NEO-724) to Attributes (no Insert or Parallel type). The pasted section is not linked
      // to the Base yet, so the admin opens Map Base from the rail, where BASE CARDS is preselected beside
      // BSC's base, and presses Next: without it the checklist is no source of the Base's fetch and nothing parks.
      await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
      if (isMobile) {
        // The phone folds the rail behind its "<step> · N of M" toggle.
        const railToggle = page.getByRole("button", { name: /· \d+ of \d+$/ });
        await railToggle.click();
        await expect(railToggle).toHaveAttribute("aria-expanded", "true");
      }
      await page
        .getByRole("navigation", { name: "Set up steps" })
        .getByRole("link", { name: /^Map Base\s*, done$/ })
        .click();
      const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
      await expect(mapBase.getByText(/^Currently mapped: BSC — \S.*$/)).toBeVisible();
      await expect(mapBase.getByRole("option", { name: /^BSC base candidate: /, selected: true })).toHaveCount(1);
      const baseCards = mapBase.getByRole("option", { name: "Checklist base section: BASE CARDS", exact: true });
      // The step preselects the section beside the mapping; a rail visit saves nothing by itself
      // (NEO-724), so Next links the picks.
      await expect(baseCards).toHaveAttribute("aria-selected", "true");
      // The pick status is visually hidden (a screen reader's line): read by its text.
      await expect(
        mapBase.getByRole("status").filter({ hasText: /^(Next will keep the current mapping\.|Next will link these picks\.)$/ }),
      ).toHaveText("Next will link these picks.");
      await setUpNext(page).click();
      await expect(setUpStepHeading(page, "Attributes")).toBeVisible();
      await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
      // Build it is NOT pressed: the client presses it instead.
      await expect(setUpNext(page, "Build it")).not.toHaveAttribute("aria-disabled", "true");
      const buildStep = new URL(page.url());
      buildStep.searchParams.set("step", "build");
      const buildStepPath = `${buildStep.pathname}${buildStep.search}`;

      // ══ 2. THE KEY: the page leaves the wizard, so no tab has Set Up open from here ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;

      api = await playwright.request.newContext({ baseURL: await mcpSiteUrl(page) });
      const client = mcpClient(api, key);
      await client.initialize();
      expect(await client.toolNames()).toEqual(
        expect.arrayContaining(["set_setup", "set_build", "match_cards_questions", "match_cards_preview", "match_cards_confirm"]),
      );
      const setupNow = async (): Promise<Setup> => {
        const { setup } = (await client.call("set_setup", { setId })) as { setup: Setup | null };
        expect(setup, "set_setup knows the set").not.toBeNull();
        return setup!;
      };

      // ══ 3. SET_BUILD: the Base row is queued; the server fetches BSC and the checklist, and parks ══
      expect((await setupNow()).jobs.counts, "no build row before set_build").toEqual(NONE);
      const started = await client.call("set_build", { setId });
      expect(started).toEqual({ built: true, runId: expect.any(String), created: 1, hasMore: false });
      // R5, BSC rule 2: the server's fetch of the row (BSC's catalogue read on the fake, the stored
      // checklist) measured 2.5 s from set_build to parked on this worktree's deployment (two runs,
      // 2.49 s and 2.53 s), under 3.5 s, so 7 s. One set_setup call is about 0.5 s: poll every 250 ms.
      const poll = { timeout: MCP_BUDGET, intervals: [250] };
      await expect.poll(async () => (await setupNow()).jobs.counts, poll).toEqual({ ...NONE, parked: 1 });
      const parked = (await setupNow()).jobs.open;
      expect(parked).toEqual([
        expect.objectContaining({ name: "Base", status: "parked", sources: expect.arrayContaining(["bsc", "checklist"]) }),
      ]);
      const jobId = parked[0].jobId;

      // ══ 4. MATCH_CARDS_QUESTIONS: the pair that needs someone and the open checklist row ══
      const asked = (await client.call("match_cards_questions", { setId, jobId })) as unknown as Questions;
      // 17 pairs match at 100% and need no one, so they are not listed (the dialog's own rule).
      expect(asked).toMatchObject({
        ok: true,
        sources: ["bsc", "checklist"],
        counts: { matched: BSC_PLAYERS.length, matchedNeedYou: 1, unmatchedBsc: 0, unmatchedSl: 0, checklistRowsOpen: 1, kept: 0 },
        total: 2,
        nextOffset: null,
      });
      const pair = asked.items.find((item) => item.kind === "matched");
      const row = asked.items.find((item) => item.kind === "checklistRow");
      // Names agree, numbers differ: BSC's digits are preselected over the checklist's NNO (rule 7).
      expect(pair, "the numbers-differ pair is asked").toMatchObject({
        name: DIFFERS.player,
        number: DIFFERS.bsc,
        pairOf: "marketplaceAndChecklist",
        checklist: { number: DIFFERS.checklist, players: [DIFFERS.player] },
        numbers: {
          differ: true,
          chosen: DIFFERS.bsc,
          options: [
            { source: "bsc", value: DIFFERS.bsc },
            { source: "checklist", value: DIFFERS.checklist },
          ],
        },
      });
      expect(pair!.actions).toContain("CHOOSE_NUMBER");
      expect(row, "the checklist-only row is asked").toMatchObject({ number: ONLY_NUMBER, name: ONLY, players: [ONLY] });
      expect(row!.actions).toContain("KEEP_CHECKLIST");

      const bound = { setId, jobId, attempt: asked.attempt, batchId: asked.batchId };
      const actions = [
        { type: "KEEP_CHECKLIST", row: row!.handle },
        { type: "CHOOSE_NUMBER", card: pair!.handle, number: DIFFERS.checklist },
      ];

      // ══ 5. MATCH_CARDS_PREVIEW: what Confirm would save, with and without the answers ══
      const bare = await client.call("match_cards_preview", { ...bound, actions: [] });
      expect(bare).toMatchObject({
        ok: true,
        dryRun: true,
        scheduled: false,
        summary: {
          matched: BSC_PLAYERS.length,
          kept: 0,
          saved: BSC_PLAYERS.length,
          dropped: 1,
          droppedCards: [{ from: "checklistRow", number: ONLY_NUMBER, name: ONLY }],
          droppedOmitted: 0,
        },
      });
      const answered = await client.call("match_cards_preview", { ...bound, actions });
      expect(answered).toMatchObject({
        ok: true,
        dryRun: true,
        scheduled: false,
        summary: { matched: BSC_PLAYERS.length, kept: 1, saved: CARDS, dropped: 0, droppedCards: [], droppedOmitted: 0 },
      });
      expect((await setupNow()).jobs.counts, "a preview writes nothing").toEqual({ ...NONE, parked: 1 });

      // The page: the Build step, opened by its URL, still has the row waiting on Match Cards.
      await page.goto(buildStepPath);
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
      const baseRow = buildResults(page).getByRole("listitem").filter({ hasText: /^Base: / });
      // The row's line, then its own Match Cards door (the button sits inside the line).
      await expect(baseRow).toHaveText(/^Base: Needs matching/);
      await expect(baseRow.getByRole("button", { name: "Match Cards for Base", exact: true })).toBeVisible();

      // ══ 6. MATCH_CARDS_CONFIRM while the admin's own Match Cards is open: the browser is refused ══
      const matchBase = baseRow.getByRole("button", { name: "Match Cards for Base", exact: true });
      await matchBase.click();
      const dialog = matchCardsDialog(page);
      await expect(dialog).toBeVisible();
      // The stored batch streams in and Confirm unlocks: our own read, no marketplace call (7 s).
      const dialogConfirm = dialog.getByRole("button", { name: "Confirm card matches", disabled: false });
      await expect(dialogConfirm).toBeVisible();

      // The confirm's lease is taken inside the call (matchCards.confirm's compare-and-set) before it
      // answers `scheduled`, so from here the row is held until the tail lets go. The click goes
      // after the answer, never beside it: fired together, the browser's claim lands first (one MCP
      // call is about 0.5 s) and it would be the MCP confirm that is refused.
      const confirmed = await client.call("match_cards_confirm", { ...bound, actions });
      const leaseAt = Date.now();
      expect(confirmed).toMatchObject({ ok: true, dryRun: false, scheduled: true, summary: { saved: CARDS, dropped: 0 } });
      // R5: what follows reads a window, not a wait: the tail holds the lease about 2.6 s from the
      // confirm's start (measured, our own commit, no marketplace call), and every read below is our
      // own UI on a live query (7 s each). If the click landed after the tail built the row, the
      // dialog would be gone and the click would fail: that is a finding, never a sleep or a budget.
      await dialogConfirm.click();
      await expect(dialog).toBeHidden();
      // The refusal: nothing was committed, and the alert names the row and why.
      const refusal = page
        .getByRole("alert")
        .filter({ hasText: "Match Cards for Base wasn't saved." });
      await expect(refusal).toHaveText(
        "Match Cards for Base wasn't saved. An agent is confirming this row. It updates here when that finishes.",
      );
      const alertAt = Date.now();
      // Focus is back on the row's own door, which is held while the agent's confirm runs: aria-disabled
      // (not native disabled, so it keeps focus), described by its reason under the row.
      await expect(matchBase).toBeFocused();
      await expect(matchBase).toHaveAttribute("aria-disabled", "true");
      await expect(baseRow.getByText("An agent is confirming this row.", { exact: true })).toBeVisible();
      await expect(matchBase).toHaveAccessibleDescription("An agent is confirming this row.");
      const heldAt = Date.now();
      // Held means it opens nothing: Enter on the focused door (a click waits on aria-disabled). A door
      // that opened would clear the refusal (opening Match Cards starts a fresh try) and put its dialog
      // up; the axe pass below gives it the time to, so the two reads after it are the proof, not a
      // read straight after the key (the dialog mounts a frame later, so that one passes either way).
      await page.keyboard.press("Enter");
      // The wizard's step region holds the ledger, the held row with its reason, and the alert under it.
      await expectAccessible(page, {
        within: page.getByRole("region", { name: `Set up ${ANCESTORS.year} ${SET}`, exact: true }),
        label: "Build step, Match Cards refused",
      });
      // Still up after both themes: axe read the refusal, and the held door opened nothing.
      await expect(refusal).toBeVisible();
      await expect(dialog).toHaveCount(0);
      const axeAt = Date.now();

      // R5: the tail is our own commit (no marketplace call): 7 s. Measured 2.6 s from the confirm.
      await expect.poll(async () => (await setupNow()).jobs.counts, poll).toEqual({ ...NONE, built: 1 });
      test.info().annotations.push({
        type: "lease window (ms after the confirm answered)",
        description: `alert ${alertAt - leaseAt}, held read ${heldAt - leaseAt}, axe done ${axeAt - leaseAt}, built seen ${Date.now() - leaseAt}`,
      });
      // Once confirmed, the same attempt is refused as data: the row is no longer parked.
      expect(await client.call("match_cards_confirm", { ...bound, actions })).toEqual({
        ok: false,
        reason: "This row is not waiting on Match Cards (anymore).",
      });
      expect((await setupNow()).jobs.counts, "the refusal changed nothing").toEqual({ ...NONE, built: 1 });

      // ══ 7. THE PAGE: the ledger reads the row built, and the Set Builder lists the chosen cards ══
      await expect(baseRow).toHaveText(/^Base: Built\b/);
      await expect(page.getByRole("button", { name: "Match Cards for Base", exact: true })).toHaveCount(0);
      await expect(page.getByText("An agent is confirming this row.", { exact: true })).toHaveCount(0);
      // Navigation lives in the URL: Back returns to API Keys, where the key is revoked.
      await page.goBack();
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;

      await page.goForward();
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
      await page.getByRole("link", { name: "Back to the Set Builder", exact: true }).click();
      await expect(setBuilderReady(page)).toBeVisible();
      await columnOption(page, "Variant Types", "Base").click();
      await expect(page.getByRole("heading", { name: `Cards (${CARDS})`, exact: true, level: 2 })).toBeVisible();
      const search = page.getByRole("searchbox", { name: "Search cards" });
      await search.fill(DIFFERS.player);
      await expect(page.getByRole("button", { name: `Edit card ${DIFFERS.checklist}, ${DIFFERS.player}`, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: `Edit card ${DIFFERS.bsc}, ${DIFFERS.player}`, exact: true })).toHaveCount(0);
      await search.fill(ONLY);
      await expect(page.getByRole("button", { name: `Edit card ${ONLY_NUMBER}, ${ONLY}`, exact: true })).toBeVisible();
    } finally {
      await api?.dispose();
      if (keyLive) {
        // The body failed after making the key: revoke it here (it would expire in a day anyway).
        await page.goto("/profile/api-keys").catch(() => {});
        await revokeApiKey(page, keyName).catch(() => {});
      }
    }
  },
);
