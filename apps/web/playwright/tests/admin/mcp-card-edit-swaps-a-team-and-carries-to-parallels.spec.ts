// R1, NEO-1020, NEO-1029: an LLM client signed in with an admin's own API key corrects many built cards
// at once over NeonBinder's remote MCP endpoint (`card_edit`), and only the cards it should. Two forms:
//   A. SWAP one team for another for one player across the set. The preview names every card it would
//      change and writes nothing; the apply changes the player's cards that showed the old team, in
//      every row (an insert, its two parallels, another insert). Two controls stay as they were: the
//      player's card that shows a different team, and a teammate's card that shows the old team.
//   B. CARRY one card's correction to its parallels (`carryToParallels`). It writes the one matching card
//      in the parallel that has it, and reports the parallel it left alone, with the card's number, in
//      `notCarried`: that parallel's card was renumbered first (one `card_edit` on that card alone).
//
// R2: `set_cards` is read whole before and after every step and compared whole, so a card that moved
// without being named goes red, as does a preview that wrote. What the admin sees is read off the
// cards' drawers (their "Remove team <name>" chips), before and after.
//
// DESKTOP ONLY (project-scope.mjs): driven through Node's `fetch`; the one screen read, the card
// drawer, is covered on the phone by its own specs.
//
// SECRET (GUIDE hard rule 7): as the other MCP specs': screenshots and traces off, the key in memory
// only, revoked in the body or the finally.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", prefix `mce`; R7a): a per-attempt set `mce<token>` under the
// REAL Baseball › 2024 › Topps (its cards link catalogue players and teams, read only), no marketplace
// id anywhere beneath it. It has an Insert type and no Base. A pasted checklist makes `Stars`, its
// parallels `Stars Gold` and `Stars Red` and the insert `Icons`; `set_build` builds all four with no
// wizard open. The nine cards are DELETED at the end, so no catalogue player keeps a card here; the set,
// its rows and its checklist stand (per attempt, read by no other spec). Re-runnable without a re-seed.
//
// NOT PROVED HERE (convex/cardEdits*.test.ts are the proof): a player swap, one row's swap, cursors,
// typed titles, a carry that meets several matching cards, and every refusal.
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { expectDrawerTeams } from "../../support/also-pictured";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { type Json, MCP_BUDGET, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { columnOption, drillToCustom, setBuilderReady } from "../../support/set-builder";

test.use({ screenshot: "off", trace: "off" });

const PLAYER = "Gunnar Henderson";
const TEAMMATE = "Colt Keith";
/** Catalogue teams, read only: the one swapped out, the one swapped in, the control's and the carry's. */
const OLD = "Baltimore Orioles";
const NEW = "New York Yankees";
const OTHER = "Boston Red Sox";
const CARRIED = "Detroit Tigers";
const LEAGUE = "Major League Baseball";

const STARS = "Stars";
const GOLD = "Stars Gold";
const RED = "Stars Red";
const ICONS = "Icons";
const STARS_LINES = [`SC-1 ${PLAYER} - ${OLD}`, `SC-2 ${TEAMMATE} - ${OTHER}`];
const CHECKLIST = [
  ...["STARS", "STARS GOLD", "STARS RED"].flatMap((section) => [section, ...STARS_LINES]),
  "ICONS",
  `IC-1 ${PLAYER} - ${OLD}`,
  // The two controls: the player under another team, and a teammate under the old one.
  `IC-2 ${PLAYER} - ${OTHER}`,
  `IC-3 ${TEAMMATE} - ${OLD}`,
  "",
].join("\n");
const ROWS = 4;
const CARDS = 9;
/** Stars Red's SC-2 once renumbered: no card there matches Stars' SC-2 any more. */
const MOVED = "SC-22";

type ListedCard = {
  cardId: string;
  rowId: string;
  rowName: string;
  number: string;
  title: string;
  players: Array<{ playerId: string; name: string }>;
  teams: Array<{ teamId: string; name: string }>;
};
type EditedCard = { cardId: string; status: string; rowName: string; number: string; changes: unknown[]; carriedFrom?: string };
type EditResult = { ok: boolean; counts: Json; cards: EditedCard[]; notCarried: unknown[] };
type Setup = { fetch: { driver: Json }; jobs: { counts: { built: number; failed: number; parked: number } } };
type GroupInsert = { rowId: string; name: string; parallels: Array<{ name: string }> };

test(
  "MCP — an admin's API key swaps one team for another across a set's cards, previewed first, and carries one card's correction to its parallels; every other card stays as it was (NEO-1020)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const SET = `mce${env.ATTEMPT_TOKEN}`;
    const keyName = SET;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    let keyLive = false;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET, AND THE KEY ══
      await drillToCustom(page, { ...target, variantType: "Insert" });
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;
      const client = mcpClient(await mcpSiteUrl(page), key);
      await client.initialize();

      // ══ 2. BUILD IT over the same endpoint: four rows, nine cards ══
      const poll = { timeout: MCP_BUDGET, intervals: [250] };
      const setupNow = async () => ((await client.call("set_setup", { setId })) as { setup: Setup }).setup;
      expect(await client.call("set_checklist_import", { setId, text: CHECKLIST })).toMatchObject({ ok: true });
      expect(await client.call("set_fetch", { setId })).toEqual({ requested: true });
      await expect.poll(async () => (await setupNow()).fetch.driver, poll).toMatchObject({ listsState: "done", askAgain: false, retrying: false });
      expect(await client.call("set_reconcile_save", { setId, which: "inserts", actions: [] })).toMatchObject({ ok: true, wrote: true, unfinished: false });
      const groups = async () => ((await client.call("set_group_options", { setId })) as { inserts: GroupInsert[] }).inserts;
      const made = await groups();
      expect(made.map((i) => i.name).sort()).toEqual([ICONS, STARS, GOLD, RED].sort());
      const insertId = (name: string) => made.find((i) => i.name === name)!.rowId;
      expect(
        await client.call("set_group_save", {
          setId,
          placements: [GOLD, RED].map((name) => ({ rowId: insertId(name), parentRowId: insertId(STARS) })),
        }),
      ).toMatchObject({ ok: true, promoted: 2, skipped: [] });
      const grouped = await groups();
      expect(grouped.find((i) => i.name === STARS)!.parallels.map((p) => p.name).sort(), "both parallels sit under Stars").toEqual([GOLD, RED]);
      expect(await client.call("set_build", { setId })).toMatchObject({ built: true, created: ROWS, hasMore: false });
      // R5: one row at a time, each its own 7 s step; a failed or parked row stops the poll.
      for (let k = 1; k <= ROWS; k++) {
        await expect
          .poll(async () => {
            const c = (await setupNow()).jobs.counts;
            return c.built >= k || c.failed > 0 || c.parked > 0 ? "moved" : c;
          }, poll)
          .toBe("moved");
      }
      expect((await setupNow()).jobs.counts, "every row is built").toMatchObject({ built: ROWS, failed: 0, parked: 0 });

      /** The whole set as `set_cards` reads it, by "<row> <number>". */
      const readSet = async () => {
        const listed = (await client.call("set_cards", { setId, limit: 200 })) as { complete: boolean; cards: ListedCard[] };
        expect(listed.complete, "nine cards are read in one call").toBe(true);
        expect(listed.cards).toHaveLength(CARDS);
        return new Map(listed.cards.map((c) => [`${c.rowName} ${c.number}`, c]));
      };
      const teamsOf = (cards: Map<string, ListedCard>) =>
        Object.fromEntries([...cards].map(([name, c]) => [name, c.teams.map((t) => t.name).join()]));
      /** Every card whose record moved between two reads, by id, so a renumbered card is one card. */
      const movedCards = (before: Map<string, ListedCard>, after: Map<string, ListedCard>) => {
        const now = new Map([...after.values()].map((c) => [c.cardId, JSON.stringify(c)]));
        return [...before.values()].filter((c) => now.get(c.cardId) !== JSON.stringify(c)).map((c) => `${c.rowName} ${c.number}`).sort();
      };
      const openRow = async (row: string) => {
        const parallel = row === GOLD || row === RED;
        await drillToCustom(page, { ...target, variantType: "Insert", variant: parallel ? STARS : row });
        if (parallel) await columnOption(page, "Parallels", row).click();
      };

      // R2 precondition: the teams as the checklist printed them, in the record and on screen.
      const start = await readSet();
      const START_TEAMS = {
        [`${STARS} SC-1`]: OLD,
        [`${STARS} SC-2`]: OTHER,
        [`${GOLD} SC-1`]: OLD,
        [`${GOLD} SC-2`]: OTHER,
        [`${RED} SC-1`]: OLD,
        [`${RED} SC-2`]: OTHER,
        [`${ICONS} IC-1`]: OLD,
        [`${ICONS} IC-2`]: OTHER,
        [`${ICONS} IC-3`]: OLD,
      };
      expect(teamsOf(start)).toEqual(START_TEAMS);
      // By league: other sports and leagues had teams of these names too.
      const { leagues } = (await client.call("league_list", {})) as { leagues: Array<{ _id: string; name: string }> };
      const league = leagues.find((l) => l.name === LEAGUE);
      expect(league, `the catalogue holds ${LEAGUE}`).toBeTruthy();
      const teamId = async (name: string) => {
        const { teams } = (await client.call("team_search", { query: name })) as { teams: Array<{ _id: string; name: string; location?: string; leagueId?: string }> };
        const hits = teams.filter((t) => t.leagueId === league!._id && [t.location, t.name].filter(Boolean).join(" ") === name);
        expect(hits, `${LEAGUE} holds one ${name}`).toHaveLength(1);
        return hits[0]._id;
      };

      // ══ 3. THE SWAP, PREVIEWED: four cards named, nothing written ══
      const swap = {
        kind: "team",
        playerId: start.get(`${STARS} SC-1`)!.players[0].playerId,
        fromTeamId: start.get(`${STARS} SC-1`)!.teams[0].teamId,
        toTeamId: await teamId(NEW),
      };
      const SWAPPED = [`${STARS} SC-1`, `${GOLD} SC-1`, `${RED} SC-1`, `${ICONS} IC-1`].sort();
      const expectSwap = (result: EditResult, dryRun: boolean) => {
        expect(result).toMatchObject({ ok: true, dryRun, complete: true, counts: { applied: SWAPPED.length, refused: 0 } });
        expect(result.cards.filter((c) => c.status === "applied").map((c) => `${c.rowName} ${c.number}`).sort()).toEqual(SWAPPED);
        for (const card of result.cards.filter((c) => c.status === "applied")) {
          expect(card.changes, `${card.rowName} ${card.number}`).toEqual([{ field: "teams", before: OLD, after: NEW }]);
        }
      };
      expectSwap((await client.call("card_edit_preview", { setId, swap })) as EditResult, true);
      expect(await readSet(), "a previewed swap writes nothing").toEqual(start);
      await openRow(ICONS);
      await expectDrawerTeams(page, "IC-1", [OLD]);

      // ══ 4. THE SWAP, APPLIED: those four, and no other card ══
      expectSwap((await client.call("card_edit", { setId, swap })) as EditResult, false);
      const swapped = await readSet();
      expect(teamsOf(swapped), "only the player's cards that showed the old team changed").toEqual({
        ...START_TEAMS,
        ...Object.fromEntries(SWAPPED.map((name) => [name, NEW])),
      });
      expect(movedCards(start, swapped), "nothing else about any other card moved").toEqual(SWAPPED);
      await expectDrawerTeams(page, "IC-1", [NEW]);
      await expectDrawerTeams(page, "IC-2", [OTHER]);
      await expectDrawerTeams(page, "IC-3", [OLD]);
      await openRow(RED);
      await expectDrawerTeams(page, "SC-1", [NEW]);

      // ══ 5. ONE PARALLEL'S CARD RENUMBERED, that card alone: the carry below finds no match there ══
      const renumber = (await client.call("card_edit", {
        setId,
        edits: [{ cardIds: [swapped.get(`${RED} SC-2`)!.cardId], set: { cardNumber: MOVED }, overwrite: true }],
      })) as EditResult;
      expect(renumber).toMatchObject({ ok: true, counts: { applied: 1, refused: 0 }, notCarried: [] });
      const renumbered = await readSet();
      expect(movedCards(swapped, renumbered), "an edit without a carry writes its own card only").toEqual([`${RED} SC-2`]);
      const redId = renumbered.get(`${RED} ${MOVED}`)!.rowId;

      // ══ 6. THE CARRY: Stars' SC-2 and Stars Gold's; Stars Red is reported, not written ══
      const source = renumbered.get(`${STARS} SC-2`)!;
      const edits = [
        { cardIds: [source.cardId], set: { teamIds: [await teamId(CARRIED)] }, overwrite: true, carryToParallels: true },
      ];
      const CARRY = [`${STARS} SC-2`, `${GOLD} SC-2`].sort();
      const expectCarry = (result: EditResult, dryRun: boolean) => {
        expect(result).toMatchObject({ ok: true, dryRun, complete: true, counts: { applied: 2, refused: 0 } });
        expect(result.cards.map((c) => `${c.rowName} ${c.number}`).sort()).toEqual(CARRY);
        for (const card of result.cards) expect(card.changes).toEqual([{ field: "teams", before: OTHER, after: CARRIED }]);
        expect(result.cards.find((c) => c.rowName === GOLD)!.carriedFrom, "the parallel's card says where it came from").toBe(source.cardId);
        expect(result.notCarried, "the parallel with no matching card is named").toEqual([
          { rowId: redId, rowName: RED, none: ["SC-2"], several: [] },
        ]);
      };
      expectCarry((await client.call("card_edit_preview", { setId, edits })) as EditResult, true);
      expect(await readSet(), "a previewed carry writes nothing").toEqual(renumbered);
      expectCarry((await client.call("card_edit", { setId, edits })) as EditResult, false);
      const carried = await readSet();
      expect(movedCards(renumbered, carried), "the named card and its one match moved, no other").toEqual(CARRY);
      for (const name of CARRY) expect(carried.get(name)!.teams.map((t) => t.name)).toEqual([CARRIED]);
      await openRow(GOLD);
      await expectDrawerTeams(page, "SC-2", [CARRIED]);
      await openRow(RED);
      await expectDrawerTeams(page, MOVED, [OTHER]);

      // ══ 7. THE KEY GOES, then TIDY: the cards name catalogue players ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;
      for (const row of [GOLD, RED, ICONS, STARS]) {
        await openRow(row);
        for (const card of [...carried.values()].filter((c) => c.rowName === row)) {
          await expect(editCardButton(page, card.number)).toBeVisible();
          await deleteCardButton(page, card.number).click();
          await confirmDeleteCardButton(page, card.number).click();
          await expect(editCardButton(page, card.number)).toHaveCount(0);
        }
      }
    } finally {
      if (keyLive) {
        // The body failed after making the key: revoke it here (it would expire in a day anyway).
        await page.goto("/profile/api-keys").catch(() => {});
        await revokeApiKey(page, keyName).catch(() => {});
      }
    }
  },
);
