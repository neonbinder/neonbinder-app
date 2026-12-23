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
//      two rows it queued, and the server builds both (polled through `set_setup`). Pressed again on
//      the finished set it answers `{ built: false, reason }` as data. `set_build_job` with a jobId
//      that is no build row, and with an action that is neither retry nor skip, is a tool error
//      (`isError: true`, no result), never a pass, and changes nothing.
//   4. The page proves it: the Build step, opened by its URL, reads "Built 2 of 2", "Base: Built 2
//      cards" and "Stars: Built 2 cards"; Back returns to API Keys, where the key is revoked.
//
// R2: the fetch poll waits for the ask `set_fetch` itself started (asks + 1, settled), so a no-op
// `set_fetch` leaves it red; the build poll starts from zero built rows read before `set_build`;
// each refusal is followed by a read that the rows are unchanged; the ledger is read on the page.
//
// NO MARKETPLACE IDS, ON PURPOSE: nothing beneath the set carries a marketplace id, so the fetch
// driver has no line to ask a marketplace for and settles on our own work, and every row builds from
// the stored checklist (7 s each, R5). The marketplace side of the server fetch (BSC and SportLots
// lines, their failures and retries) is unit-tested in convex/setUpFetchDriver.test.ts and
// convex/lib/setUp/fetchDriverLoop.test.ts; the closed-tab build in
// set-selector/set-up-wizard-build-goes-on-with-the-tab-closed.spec.ts.
//
// DESKTOP ONLY (project-scope.mjs): the endpoint has no screen of its own; it is driven through
// Playwright's request API, and the screens read here (the wizard steps, the Build step, API Keys)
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
// KEPT: `BASE CARDS` (#1 Gunnar Henderson, #2 Colt Keith) and `STARS` (#SC-1 Gunnar Henderson,
// #SC-2 Colt Keith), each `No Team` (a claim, so no card is asked anything and both rows build
// clean; the seed holds each name once, read only). Map Base links BASE CARDS; Reconcile inserts
// makes STARS the insert `Stars`; `set_build` COMMITS the four cards, which are DELETED at the end so
// no catalogue player keeps a card here. The set, its rows, its checklist and its finished run stand
// (per attempt, read by no other spec). Re-runnable without a re-seed.
//
// The walk to Attributes is written here, not shared with the closed-tab spec (R3): that spec's walk
// ends by pressing Build it in the page, which is what this one must not do.
import type { APIRequestContext } from "@playwright/test";
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { setChecklistPanel } from "../../support/published-checklist";
import { columnOption, columnSelection, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";
import { buildResults, expandReady, setUpNext, setUpStepHeading } from "../../support/set-up-wizard";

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

type Counts = { queued: number; building: number; parked: number; failed: number; built: number; skipped: number };
type Setup = {
  eligible: boolean;
  linking: boolean;
  paused: boolean;
  title: string;
  facts: Json;
  parallelSource: unknown;
  checklistStored: boolean;
  fetch: { driver: { listsState: string; asks: number; settledAsk: number; askAgain: boolean; retrying: boolean } };
  jobs: { counts: Counts; open: unknown[] };
};
const NONE: Counts = { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 };

test(
  "MCP — an admin's API key fetches and builds a set's Set Up over the remote endpoint with no wizard open, and the Build step shows every row built (NEO-940)",
  { tag: ["@admin"] },
  async ({ page, signIn, env, playwright }) => {
    const SET = `msu${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const keyName = `msu${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    let api: APIRequestContext | undefined;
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
        .fill(["BASE CARDS", ...BASE.map(line), INSERT.section, ...INSERT.cards.map(line), ""].join("\n"));
      await expect(preview.getByText("2 sections", { exact: true })).toBeVisible();
      await expect(preview.getByText("4 cards", { exact: true })).toBeVisible();
      await preview.getByRole("button", { name: "Save checklist" }).click();
      await expect(preview).toBeHidden();
      await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page).click();

      // Fetch: nothing to ask (no marketplace id).
      await expect(setUpStepHeading(page, "Fetch from marketplaces")).toBeVisible();
      await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page).click();

      // Map Base saves its lone pre-pick, BASE CARDS, and goes on (NEO-724) to Reconcile inserts.
      await expect(page).toHaveURL(/[?&]step=inserts(&|$)/);
      await page
        .getByRole("button", { name: `Make its own set from checklist section: ${INSERT.section}`, exact: true })
        .click();
      await expandReady(page);
      await expect(page.getByRole("textbox", { name: `NeonBinder set name for ${INSERT.name}`, exact: true })).toBeVisible();
      await expect(setUpNext(page, "Save 1 set")).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page, "Save 1 set").click();

      await expect(page.getByRole("heading", { name: "Group Parallels" }).first()).toBeVisible();
      await expect(setUpNext(page)).not.toHaveAttribute("aria-disabled", "true");
      await setUpNext(page).click();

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

      api = await playwright.request.newContext({ baseURL: await mcpSiteUrl(page) });
      const client = mcpClient(api, key);
      await client.initialize();
      expect(await client.toolNames()).toEqual(
        expect.arrayContaining(["set_setup", "set_fetch", "set_build", "set_build_job"]),
      );
      const setupNow = async (): Promise<Setup> => {
        const { setup } = (await client.call("set_setup", { setId })) as { setup: Setup | null };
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
        jobs: { counts: NONE, open: [] },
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

      // ══ 5. SET_BUILD: both rows queued, then built by the server ══
      const started = await client.call("set_build", { setId });
      expect(started).toEqual({ built: true, runId: expect.any(String), created: 2, hasMore: false });
      // R5: the server builds the two checklist rows one at a time (one checklist job at a time), so
      // each row is its own 7 s step, as `followParallelBuild` takes a parallel build one row at a
      // time (NEO-722). Measured on this worktree's deployment: 2.9 s and 2.7 s a row, the second done
      // 5.7 s after set_build; one set_setup call is about 0.55 s, so the poll reads every 250 ms.
      const counts = async () => (await setupNow()).jobs.counts;
      const poll = { timeout: MCP_BUDGET, intervals: [250] };
      await expect.poll(async () => { const c = await counts(); return c.built >= 1 || c.failed > 0; }, poll).toBe(true);
      await expect.poll(counts, poll).toEqual({ ...NONE, built: 2 });

      // Pressed again on the finished build: refused as data, not a thrown tool error.
      const again = await client.call("set_build", { setId });
      expect(again).toEqual({ built: false, reason: expect.stringMatching(/already built/) });

      // ══ 6. SET_BUILD_JOB: a row that is no build row, an action that is none: tool errors ══
      expect(await client.toolError("set_build_job", { jobId: `notajob${env.ATTEMPT_TOKEN}`, action: "retry" })).toMatch(
        /^NeonBinder could not run this tool/,
      );
      expect(await client.toolError("set_build_job", { jobId: `notajob${env.ATTEMPT_TOKEN}`, action: "rebuild" })).toMatch(
        /action/,
      );
      expect((await setupNow()).jobs, "the refusals changed nothing").toEqual({
        counts: { ...NONE, built: 2 },
        open: [],
        openTruncated: false,
      });

      // ══ 7. THE PAGE: the Build step's ledger shows both rows built ══
      await page.goto(`${buildStep.pathname}${buildStep.search}`);
      await expect(setUpStepHeading(page, "Build")).toBeVisible();
      const ledger = buildResults(page);
      await expect(ledger.getByRole("listitem").filter({ hasText: /^Base: / })).toHaveText("Base: Built 2 cards");
      await expect(ledger.getByRole("listitem").filter({ hasText: new RegExp(`^${INSERT.name}: `) })).toHaveText(
        `${INSERT.name}: Built 2 cards`,
      );
      await expect(page.getByText("Built 2 of 2", { exact: true }).first()).toBeVisible();

      // Navigation lives in the URL: Back returns to API Keys, where the key is revoked.
      await page.goBack();
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;

      // ══ 8. TIDY: the cards name catalogue players, so they go (the set and its run stand) ══
      await page.goto("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible();
      await drillToCustom(page, { ...target, variantType: "Insert", variant: INSERT.name });
      for (const card of INSERT.cards) {
        await deleteCardButton(page, card.number).click();
        await confirmDeleteCardButton(page, card.number).click();
        await expect(editCardButton(page, card.number)).toHaveCount(0);
      }
      // Up to the set's row, then its Base. Production's Set Builder offers Map Base on a Base no
      // marketplace links: Cancel writes nothing.
      await drillToCustom(page, target);
      await columnOption(page, "Variant Types", "Base").click();
      const picker = page.getByRole("dialog", { name: "Select Base Set" });
      await expect(picker).toBeVisible();
      await picker.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(picker).toBeHidden();
      for (const card of BASE) {
        await deleteCardButton(page, card.number).click();
        await confirmDeleteCardButton(page, card.number).click();
        await expect(editCardButton(page, card.number)).toHaveCount(0);
      }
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
