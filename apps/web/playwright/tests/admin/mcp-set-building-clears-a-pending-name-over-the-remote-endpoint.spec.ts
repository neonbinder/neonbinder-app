// R1, NEO-928: an LLM client signed in with an admin's own API key clears a set's pending player
// name over NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`), and the set builder shows
// the card linked; then it answers the card's team text, which matches no team, with No Team
// (NEO-1109). The operator meets it like this:
//   1. A per-attempt hand-made set holds ONE card, #1, printing a name no player has and team text no
//      team has: the Tidy Up walk opens on it with the Player and Team tiles pink, and its drawer
//      names no player. The card list reads the team text as "(unconfirmed)".
//   2. Profile -> API Keys makes a key (support/api-keys.ts). A key made there carries no scopes,
//      so it reads as every MCP scope: tools/list offers the writing `set_answer` too.
//   3. Without a key, /mcp answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"`, the
//      pointer a client follows to sign in.
//   4. With the key as a Bearer: `initialize` negotiates the protocol version and hands back an
//      `Mcp-Session-Id` (later calls echo it and get the same one back). The instructions it sends
//      point at `set_builder_skill`, which serves the current set-building skill, one file a call
//      (NEO-972; checked here because this is the quickest spec holding a key). `sets_to_build`
//      lists the sets from the saved Oldest year through the current one, with the years it read
//      (NEO-1159; one call, here for the same reason). `set_questions`
//      asks about the printed name on #1; `set_answer_preview` says what adding the player would do
//      and saves nothing (the question is still asked, the drawer still names no player);
//      `set_answer` applies it and the question is gone.
//   5. The card's drawer now holds the player's chip: the card is linked.
//   6. NEO-1109: the team text is still asked about, as a `teamName` question offering `linkTeam`,
//      `noTeam` and `notEntity`. `set_answer` with `noTeam` clears it: neither it nor a "no team yet"
//      question is asked again, the card's row reads "No Team" where the text was, the "need you"
//      pill is gone.
//   7. The key is revoked through Profile, so no key is left behind. Nothing is asserted about /mcp
//      after it: Clerk keeps accepting a revoked key for about 40 s (its own lag, measured), so a
//      live "revoked key -> 401" check was dropped (Jason, 2026-12-21: "Drop the live check").
//
// R2: the drawer is read before the preview, after it and after the answer, so a no-op answer
// leaves the last read red; each absence sits beside the drawer's own positive, and the pill's absence
// beside the row's "No Team". Every JSON-RPC
// result is checked whole for the fields the client acts on (key, status, dryRun).
//
// DESKTOP ONLY (project-scope.mjs): the endpoint has no screen of its own; it is driven through
// Node's `fetch`, and the screens read here (the walk, the drawer, API Keys) are covered
// on the phone by their own specs.
//
// SECRET (GUIDE hard rule 7): the key is revealed once inside `createApiKey`, which blanks the page
// on any failure there; screenshots are off for this file and so are traces, because a local trace
// records the request headers and every call here carries the key as a Bearer. The key only ever
// lives in memory (never a message, a locator or a log line), expires in a day, and is revoked in
// the body, or in the finally when the body failed after making it.
//
// FIXTURE (SET-REGISTRY.md "Custom sets", prefixes `mcp`/`mcs`; R7a): a per-attempt sport
// `mcp<token>` › 2026 › Topps › `mcs<token>` › Insert › Base, all hand-made with no marketplace id,
// so the Sync is checklist-only (a pasted one-row checklist, no Match Cards, no BSC) and nothing is
// looked up (a hand-made sport has no Wikidata mapping). The card has two problems, the
// name and the team text `Mct<token>`; each is asked, answered and read back on its own, so neither
// stands in for the other (the pill counts the CARD, so it goes only with the last one). Not fresh-only. Nothing is deleted: the sport, its
// rows, the card and the player the answer makes stand.
//
// THE OLDEST YEAR IS SHARED by the whole deployment and no reset clears it (support/sets-to-build.ts):
// this spec only ever widens it, to 2026, whose sets every seed leaves to build, so the client's list
// is never empty in a later year. An older year already saved stays.
//
// NOT PROVED HERE (convex/mcp/*.test.ts are the proof): OAuth access tokens and their audience,
// scope narrowing and the 403 `insufficient_scope` answer, rate limits, a non-admin's empty tool
// list, batch refusal, the 405s, and every other tool.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { anyPlayerChip, cardTitle, closeCardDrawer, openCardDrawer, playerChip } from "../../support/also-pictured";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { MCP_INIT_PARAMS, mcpClient, mcpSiteUrl } from "../../support/mcp-client";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { coverSetsFrom, SEEDED_SETS_YEAR } from "../../support/sets-to-build";
import { needsYouPill, pinkTile, settleWalkAfterCommit, tidyTile, tidyUpName, tidyWalk } from "../../support/tidy-walk";

test.use({ screenshot: "off", trace: "off" });

const YEAR = "2026";

type Question = {
  key: string;
  kind: string;
  printed?: string;
  sportId?: string;
  cards: Array<{ cardId: string; cardNumber: string }>;
  answers: Array<{ kind: string }>;
};
type SetsToBuild = {
  sets: Array<{ setId: string; label: string; sportLabel: string }>;
  total: number;
  years: { oldest: number; newest: number; options: number[] };
};
type AnswerResult = { key: string; status: string; cards: { applied: number }; titles: unknown[] };

test(
  "MCP — an admin's API key reads the set-builder skill and clears a set's pending player name over the remote endpoint, previewed first, and the card shows the player linked (NEO-928); its team text that matches no team is answered No Team and asked no more (NEO-1109)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `mcp${T}`;
    const SET = `mcs${T}`;
    const NAME = `Mia Mcp${T}`;
    // Team text no team has (the sport is this attempt's own, so it has no team at all).
    const TEAM_TEXT = `Mct${T}`;
    const keyName = `mcp${T}`;
    let keyLive = false;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: one card printing a name no player has and team text no team has ══
      await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
      await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
      // The set the client is asked about, as the address bar names it.
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      await usePastedChecklist(page, `number,player,team\n1,${NAME},${TEAM_TEXT}\n`, 1);
      await syncChecklistButton(page).click();
      const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 1 cards?\./).first(), { opens: true });
      expect(opened).toBe(true);
      await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
      // R2 precondition: the name is pending, so the Player tile asks about it.
      await expect(tidyTile(page, "Player").getByRole("group", { name: `Player ${NAME}`, exact: true })).toBeVisible();
      await expect(pinkTile(page, "Player")).toHaveCount(1);
      // NEO-1109: and the team text matches no team, so the Team tile asks about it.
      await expect(tidyTile(page, "Team").getByRole("group", { name: `Team ${TEAM_TEXT}`, exact: true })).toBeVisible();
      await expect(pinkTile(page, "Team")).toHaveCount(1);
      // The walk is in the address: Back closes it onto the checklist.
      await page.goBack();
      await expect(tidyWalk(page)).toBeHidden();
      await expect(needsYouPill(page)).toBeVisible();
      // The set's page, walk closed, as its address names it: the API Keys steps leave it, and the
      // drawer reads after them come back here first.
      const setPage = page.url();
      /** Card #1's drawer: the player's chip (`linked`) or none at all. */
      const expectDrawer = async (linked: boolean, why: string) => {
        const drawer = await openCardDrawer(page, "1");
        await expect(cardTitle(drawer), "the drawer has drawn the card").toBeVisible();
        if (linked) await expect(playerChip(drawer, NAME), why).toBeVisible();
        else await expect(anyPlayerChip(drawer), why).toHaveCount(0);
        await closeCardDrawer(drawer);
      };
      await expectDrawer(false, "a pending name is not a player on the card");

      // NEO-1159: the list the client asks for below reaches back to the seed's sets (only ever widened).
      await coverSetsFrom(page, SEEDED_SETS_YEAR);

      // ══ 2. THE KEY, made the way an admin makes one ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;

      // The endpoint lives on the deployment's site host (support/mcp-client.ts: post, rpc, call).
      const client = mcpClient(await mcpSiteUrl(page), key);
      const unauthorized = async (why: string) => {
        const res = await client.post(
          { jsonrpc: "2.0", id: client.nextId(), method: "initialize", params: MCP_INIT_PARAMS },
          { anonymous: true },
        );
        expect(res.status(), why).toBe(401);
        const challenge = res.headers()["www-authenticate"];
        expect(challenge).toMatch(/^Bearer /);
        expect(challenge).toMatch(/\bscope="sets:read sets:build"/);
        expect(challenge).toMatch(
          /\bresource_metadata="https:\/\/[^"]+\/\.well-known\/oauth-protected-resource[^"]*"/,
        );
      };

      // ══ 3. NO KEY: 401, and where to sign in ══
      await unauthorized("no credential, no MCP");

      // ══ 4. THE KEY: initialize, the tools, the question, a preview, the answer ══
      // initialize: the revision agreed, the server named, the guide on it, the session opened and
      // echoed on every later call (support/mcp-client.ts asserts each).
      const instructions = await client.initialize();
      expect(instructions, "the guide sends the client to the skill first").toContain("call set_builder_skill");

      const toolNames = await client.toolNames();
      // A key made on Profile carries no scopes, so it holds every MCP scope: the writing tool too.
      expect(toolNames).toEqual(
        expect.arrayContaining(["set_builder_skill", "set_questions", "set_answer_preview", "set_answer"]),
      );

      // NEO-972: the skill itself: SKILL.md unasked, a reference by its name, any other name refused.
      const SKILL_HEADING = "# NeonBinder Set Builder";
      expect(await client.callText("set_builder_skill", {})).toContain(SKILL_HEADING);
      const titlesFile = "references/titles-and-captions.md";
      const titles = await client.callText("set_builder_skill", { file: titlesFile });
      expect(titles, "the answer names the file it holds").toContain(`current version: ${titlesFile}`);
      expect(titles, "the reference's own heading").toContain("# SEO listing titles and physical QR captions");
      expect(titles, "the reference, not SKILL.md again").not.toContain(SKILL_HEADING);
      await client.toolError("set_builder_skill", { file: "references/no-such-file.md" });

      // NEO-1159: the work list, from the saved oldest year through the current one (UTC, the server's clock).
      const toBuild = (await client.call("sets_to_build", {})) as unknown as SetsToBuild;
      expect(toBuild.years.oldest, "the list reaches back to the seed's year").toBeLessThanOrEqual(SEEDED_SETS_YEAR);
      expect(toBuild.years.newest, "the list runs to the current year").toBe(new Date().getUTCFullYear());
      expect(toBuild.years.options[0], "the years on offer start at the newest").toBe(toBuild.years.newest);
      expect(toBuild.years.options, "the seed's year is on offer").toContain(SEEDED_SETS_YEAR);
      expect(toBuild.sets.length, "the seed's sets are listed").toBeGreaterThan(0);
      expect(toBuild.total, "the total counts every set, listed or cut").toBeGreaterThanOrEqual(toBuild.sets.length);

      const allQuestions = async () => {
        const worklist = (await client.call("set_questions", { setId })) as { complete?: boolean; questions?: Question[] };
        expect(worklist.complete, "one card: the set is read in one call").toBe(true);
        return worklist.questions ?? [];
      };
      const questionsNow = async () =>
        (await allQuestions()).filter((q) => q.kind === "playerName" && q.printed === NAME);
      const asked = await questionsNow();
      expect(asked, `set_questions asks about "${NAME}" once`).toHaveLength(1);
      const question = asked[0];
      expect(question.cards.map((c) => c.cardNumber)).toEqual(["1"]);
      expect(question.answers.map((a) => a.kind)).toContain("createPlayer");
      expect(question.sportId, "a name question names the sport it is asked in").toBeTruthy();
      const answer = {
        kind: "createPlayer",
        key: question.key,
        printed: NAME,
        sportId: question.sportId,
        cardIds: question.cards.map((c) => c.cardId),
      };

      const preview = (await client.call("set_answer_preview", { setId, answers: [answer] })) as { dryRun?: boolean; results?: AnswerResult[] };
      expect(preview.dryRun).toBe(true);
      expect(preview.results).toHaveLength(1);
      expect(preview.results![0]).toMatchObject({ key: question.key, status: "applied", cards: { applied: 1 } });
      // The preview saved nothing: the server still asks, and the card still names no player.
      expect(await questionsNow(), "a preview leaves the question asked").toHaveLength(1);
      // Back to the set from Profile: the checklist is listed and the name still needs the operator.
      await page.goto(setPage);
      await expect(page.getByRole("searchbox", { name: "Search cards" })).toBeVisible();
      await expect(needsYouPill(page), "a preview leaves the name pending").toBeVisible();
      await expectDrawer(false, "a preview links nothing");

      const applied = (await client.call("set_answer", { setId, answers: [answer] })) as { dryRun?: boolean; results?: AnswerResult[] };
      expect(applied.dryRun).toBe(false);
      expect(applied.results).toHaveLength(1);
      expect(applied.results![0]).toMatchObject({ key: question.key, status: "applied", cards: { applied: 1 } });
      expect(await questionsNow(), "the answered name is no longer asked").toHaveLength(0);

      // ══ 5. THE CARD: linked to the player the answer made ══
      await expectDrawer(true, "the answer linked the player to #1");

      // ══ 6. THE TEAM TEXT: asked with three answers, answered No Team (NEO-1109) ══
      // R2 precondition, on screen: the text is on the card's row, unconfirmed, and the card is flagged.
      const row = (text: string) => page.getByText(new RegExp(`${escapeRe(NAME)}[^#]*${escapeRe(text)}`));
      await expect(row(`${TEAM_TEXT} (unconfirmed)`)).toBeVisible();
      await expect(needsYouPill(page), "the team text alone still needs the operator").toBeVisible();
      const teamQuestions = (await allQuestions()).filter((q) => q.kind === "teamName");
      expect(teamQuestions, `set_questions asks about "${TEAM_TEXT}" once`).toHaveLength(1);
      const [teamQuestion] = teamQuestions;
      expect(teamQuestion.printed).toBe(TEAM_TEXT);
      expect(teamQuestion.cards.map((c) => c.cardNumber)).toEqual(["1"]);
      expect(teamQuestion.answers.map((a) => a.kind)).toEqual(["linkTeam", "noTeam", "notEntity"]);
      const noTeam = { kind: "noTeam", key: teamQuestion.key, cardIds: teamQuestion.cards.map((c) => c.cardId) };
      const cleared = (await client.call("set_answer", { setId, answers: [noTeam] })) as { dryRun?: boolean; results?: AnswerResult[] };
      expect(cleared.dryRun).toBe(false);
      expect(cleared.results).toHaveLength(1);
      expect(cleared.results![0]).toMatchObject({ key: teamQuestion.key, status: "applied", cards: { applied: 1 } });
      expect(
        (await allQuestions()).filter((q) => q.kind === "teamName" || q.kind === "noTeam"),
        "No Team is the answer: neither the text nor a missing team is asked about",
      ).toHaveLength(0);
      // The open screen follows by itself: the row says No Team where the text was, and nothing needs anyone.
      await expect(row("No Team")).toBeVisible();
      await expect(page.getByText(TEAM_TEXT)).toHaveCount(0);
      await expect(needsYouPill(page), "the card has nothing left to ask").toHaveCount(0);
      // The set's page only: the key is never shown here (SECRET, header).
      await expectAccessible(page, { label: "Checklist, team text answered No Team" });

      // ══ 7. CLEANUP: the key is revoked, so none is left behind (no /mcp check after it; header) ══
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
