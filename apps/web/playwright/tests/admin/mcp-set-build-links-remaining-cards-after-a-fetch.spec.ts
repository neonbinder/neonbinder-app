// R1, NEO-1176: an LLM client signed in with an admin's own API key links a built set's remaining cards
// to BuySportsCards over NeonBinder's remote MCP endpoint: `set_build` with `linkRemaining: true`, the
// screen's "Link remaining cards". In order:
//   1. The set is built with one card left unlinked. Its Base is built from BSC and the checklist, so all
//      its cards are linked; its one BSC parallel, `Gold Prizm`, holds one card added by hand before the
//      build (a plain `set_build` leaves a row that holds cards alone), so no marketplace holds that card.
//   2. REFUSED: with no fetch since the build, `linkRemaining` answers `built: false` with the sentence
//      that says to run set_fetch first. No card and no build row moves.
//   3. ACCEPTED: after `set_fetch` settles, the same call is taken, and both rows run again.
//   4. The hand-added card is now linked: same card, nothing else about it changed. Every card that was
//      linked still is, its record unchanged. The parallel's other ten cards arrive linked.
//   5. The set builder says the same: the parallel lists 11 cards, and the hand-added one wears the BSC tag.
//
// R2: the hand-added card's BSC tag is read before the build (none) and after the link (one), and
// `set_cards` is compared whole across the refusal and the link run, card by card, so a card replaced
// instead of linked, or one that lost its link, goes red by its number.
//
// DESKTOP ONLY (project-scope.mjs): driven through Node's `fetch`; the one screen read, a row's card list,
// is covered on the phone by the Set Up wizard's own linking spec.
//
// SECRET (GUIDE hard rule 7): as the other MCP specs': screenshots and traces off, the key in memory
// only, revoked in the body or the finally.
//
// FIXTURE (SET-REGISTRY.md, "Baseball → 2026 → Panini National Convention Private Signings"; R7a): a REAL
// set, because only a set holding BSC's ids can be linked. This spec is its SOLE WRITER and is FRESH-ONLY:
// a rerun on one seed fails by name at the "Set up this set" door (rerun with --fresh). BSC lists 11 cards
// in the Base and the same 11 in `Gold Prizm`. The pasted checklist prints them all `No Team`, so no card
// asks BSC for its team, and the Base's autograph format is saved as On Card before the build: BSC marks
// every card AU, and an autograph with no format would hold the parallel's build (NEO-661).
//
// NOT PROVED HERE (convex/setUp*.test.ts and convex/mcp/*.test.ts are the proof): the other refusals, a
// set with nothing left to link, SportLots, and a row that parks for Match Cards in a link run.
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { addCardViaForm, editCardButton } from "../../support/cards";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import {
  columnOption,
  drillToColdManufacturer,
  expectAfterBscSync,
  pickAfterBscSync,
  setBuilderReady,
} from "../../support/set-builder";

test.use({ screenshot: "off", trace: "off" });

const SET = "Panini National Convention Private Signings";
const ANCESTORS = { sport: "Baseball", year: "2026", manufacturer: "All Brands" } as const;
/** BSC's cards (the fake's recording): the Base's, and the same numbers and names again in its one parallel. */
const PLAYERS: Record<string, string> = {
  "PS-AR": "Alex Rodriguez",
  "PS-CS": "Chris Sabo",
  "PS-GM": "Greg Maddux",
  "PS-JT": "Jonah Tong",
  "PS-KG": "Konnor Griffin",
  "PS-KM": "Kevin McGonigle",
  "PS-NK": "Nick Kurtz",
  "PS-PS": "Paul Skenes",
  "PS-RA": "Roman Anthony",
  "PS-SS": "Sammy Sosa",
  "PS-TB": "Travis Bazzana",
};
const NUMBERS = Object.keys(PLAYERS).sort();
const PARALLEL = "Gold Prizm";
/** The parallel's one card when the linking starts: added by hand, so no marketplace holds it. */
const BY_HAND = "PS-PS";
const CHECKLIST = ["BASE CARDS", ...NUMBERS.map((n) => `${n} ${PLAYERS[n]} - No Team`), ""].join("\n");
const FETCH_FIRST = "Run set_fetch first and wait for it to settle, then ask to link the remaining cards.";

type ListedCard = { cardId: string; rowId: string; rowName: string; number: string; name: string; linked: { bsc: boolean; sportlots: boolean } };
type Counts = { queued: number; building: number; parked: number; failed: number; built: number; skipped: number };
type Setup = {
  fetch: { driver: Json; lines: Array<{ label?: string; status: string }> };
  jobs: { counts: Counts };
};
/** R5, BSC rule 2: a fetch settled in 5.2 s, 3.4 s and 3.3 s (2027-01-02, own deployment), so ceil(5.2 + 7) = 13 s. */
const FETCH_BUDGET = 13_000;
const NONE: Counts = { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 };

test(
  "MCP — an admin's API key links a built set's remaining cards to BuySportsCards with set_build's linkRemaining: refused until a fetch has run since the build, then the unlinked card is linked and no linked card loses its link (NEO-1176)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const keyName = `mlr${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: real, brand new; its Variant Types sync from BSC on this first visit ══
      await drillToColdManufacturer(page, env, ANCESTORS);
      await pickAfterBscSync(page, "Sets", SET);
      const parallelType = columnOption(page, "Variant Types", "Parallel");
      await expectAfterBscSync(page, parallelType, "the set's Variant Types");
      await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
      // Fresh-only: a second run on one seed finds no such door here (rerun with --fresh).
      await expect(page.getByRole("link", { name: "Set up this set", exact: true })).toBeVisible();
      const setUrl = page.url();
      const setId = new URL(setUrl).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();

      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;
      const client = mcpClient(await mcpSiteUrl(page), key);
      await client.initialize();
      const setupNow = async () => ((await client.call("set_setup", { setId })) as { setup: Setup }).setup;
      /** Ask `asks` has settled and every line it wrote is fetched: BSC reads, so FETCH_BUDGET. */
      const fetchSettles = async (asks: number) =>
        expect
          .poll(
            async () => {
              const { driver, lines } = (await setupNow()).fetch;
              return { driver, unfetched: lines.filter((l) => l.status !== "ok").map((l) => `${l.label ?? "Base"}: ${l.status}`) };
            },
            { timeout: FETCH_BUDGET, intervals: [250] },
          )
          .toEqual({ driver: { listsState: "done", asks, settledAsk: asks, askAgain: false, retrying: false }, unfetched: [] });
      /**
       * The run's `rows` rows are built, and nothing is left open. The server builds them one at a time, each
       * its own 7 s step (BSC rule 2: the longest row took 3.4 s, both rows of the link run 4.2 s).
       */
      const rowsBuilt = async (rows: number) => {
        const counts = async () => (await setupNow()).jobs.counts;
        for (let k = 1; k <= rows; k++) {
          await expect
            .poll(async () => {
              const c = await counts();
              return c.built >= k || c.failed > 0 || c.parked > 0 ? "moved" : c;
            }, { timeout: MCP_BUDGET, intervals: [250] })
            .toBe("moved");
        }
        expect(await counts(), `${rows} rows built, none failed or waiting for a person`).toEqual({ ...NONE, built: rows });
      };
      /** The set as `set_cards` reads it, by card id. */
      const readSet = async () => {
        const listed = (await client.call("set_cards", { setId, limit: 200 })) as { complete: boolean; cards: ListedCard[] };
        expect(listed.complete, "the set is read in one call").toBe(true);
        return new Map(listed.cards.map((c) => [c.cardId, c]));
      };
      /** "<number> linked" or "<number> not linked", for each card of one row. */
      const linksOf = (cards: Map<string, ListedCard>, row: string) =>
        [...cards.values()].filter((c) => c.rowName === row).map((c) => `${c.number} ${c.linked.bsc ? "linked" : "not linked"}`).sort();
      const ALL_LINKED = NUMBERS.map((n) => `${n} linked`);
      /** The BSC tag a linked card wears in the card list (its title names the BSC list, when the row holds one). */
      const bscTag = page.getByTitle(/^(Listable on BuySportsCards|BSC source: .+)$/);
      const openParallel = async () => {
        await page.goto(setUrl);
        await parallelType.click();
        await expect(columnOption(page, "Parallels", PARALLEL)).toBeVisible();
        await columnOption(page, "Parallels", PARALLEL).click();
      };

      // ══ 2. THE CHECKLIST, THE FETCH, THE BASE AND THE PARALLEL, each linked to BSC ══
      expect(await client.call("set_checklist_import", { setId, text: CHECKLIST })).toMatchObject({ ok: true, rowCount: NUMBERS.length });
      expect(await client.call("set_fetch", { setId })).toEqual({ requested: true });
      await fetchSettles(0);
      const { preselected } = (await client.call("set_base_options", { setId })) as { preselected: { bsc: string | null; sectionKeys: string[] } };
      expect(preselected, "Map Base opens with BSC's listing and BASE CARDS picked").toEqual({
        bsc: expect.any(String),
        sectionKeys: [expect.any(String)],
        sportlots: null,
      });
      expect(
        await client.call("set_base_map", { setId, bsc: preselected.bsc, sectionKeys: preselected.sectionKeys }),
      ).toEqual({ ok: true, wrote: true, mapped: true, fetchStarted: true });
      await fetchSettles(1);
      expect(await client.call("set_reconcile_save", { setId, which: "parallels", accept: true })).toMatchObject({
        ok: true,
        wrote: true,
        storedCount: 1,
        sets: [{ name: PARALLEL, links: { bsc: 1 } }],
      });
      const { rows } = (await client.call("set_attributes", { setId })) as { rows: Array<{ rowId: string; name: string }> };
      const baseRow = rows.find((r) => r.name === "Base");
      expect(baseRow, "the grid lists the Base").toBeTruthy();
      expect(
        await client.call("set_attributes_save", { setId, changes: [{ rowId: baseRow!.rowId, field: "autographFormat", value: "On Card" }] }),
      ).toMatchObject({ ok: true, applied: 1 });

      // ══ 3. ONE CARD BY HAND in the parallel: no marketplace holds it ══
      await openParallel();
      await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
      await addCardViaForm(page, { cardNumber: BY_HAND, playerName: PLAYERS[BY_HAND] });
      await expect(bscTag, "a card added by hand is on no marketplace").toHaveCount(0);

      // ══ 4. THE BUILD: the Base alone, all linked; the parallel holds a card, so it is left as it is ══
      expect(await client.call("set_build", { setId })).toMatchObject({ built: true, created: 1, hasMore: false });
      await rowsBuilt(1);
      const built = await readSet();
      expect(linksOf(built, "Base"), "the Base's cards are all linked").toEqual(ALL_LINKED);
      expect(linksOf(built, PARALLEL), "the parallel still holds the one unlinked card").toEqual([`${BY_HAND} not linked`]);
      const [byHand] = [...built.values()].filter((c) => c.rowName === PARALLEL);

      // ══ 5. REFUSED: no fetch since the build; nothing moves ══
      const link = () => client.call("set_build", { setId, linkRemaining: true });
      expect(await link(), "linking needs a fetch made since the build").toEqual({ built: false, reason: FETCH_FIRST });
      expect((await setupNow()).jobs.counts, "a refusal queues nothing").toEqual({ ...NONE, built: 1 });
      expect(await readSet(), "a refusal writes nothing").toEqual(built);

      // ══ 6. ACCEPTED once a fetch has settled: both rows run ══
      expect(await client.call("set_fetch", { setId })).toEqual({ requested: true });
      await fetchSettles(2);
      expect(await link(), "after a fetch the same call is taken").toMatchObject({ built: true, hasMore: false });
      await rowsBuilt(2);
      const linked = await readSet();
      for (const [cardId, before] of built) {
        const after = cardId === byHand.cardId ? { ...before, linked: { ...before.linked, bsc: true } } : before;
        expect(linked.get(cardId), `${before.rowName} #${before.number}: the same card, linked`).toEqual(after);
      }
      expect(linksOf(linked, "Base"), "no Base card lost its link, and none was added").toEqual(ALL_LINKED);
      expect(linksOf(linked, PARALLEL), "the parallel's cards are all linked, the hand-added one included").toEqual(ALL_LINKED);

      // ══ 7. THE SET BUILDER says the same ══
      await openParallel();
      await expect(page.getByRole("heading", { name: `Cards (${NUMBERS.length})`, exact: true })).toBeVisible();
      // The list draws only the rows in view, so the search leaves the hand-added card alone on screen.
      await page.getByRole("searchbox", { name: "Search cards" }).fill(BY_HAND);
      await expect(page.getByRole("button", { name: /^Edit card / })).toHaveCount(1);
      await expect(editCardButton(page, BY_HAND)).toBeVisible();
      await expect(bscTag, "the card added by hand wears the BSC tag").toHaveCount(1);

      // ══ 8. THE KEY GOES ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;
    } finally {
      if (keyLive) {
        // The body failed after making the key: revoke it here (it would expire in a day anyway).
        await page.goto("/profile/api-keys").catch(() => {});
        await revokeApiKey(page, keyName).catch(() => {});
      }
    }
  },
);
