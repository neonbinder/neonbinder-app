// R1, NEO-928: an LLM client signed in with an admin's own API key clears a set's pending player
// name over NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`), and the set builder shows
// the card linked; then it answers the card's team text, which matches no team, with No Team
// (NEO-1109). The operator meets it like this:
//   1. A per-attempt hand-made set's checklist row holds ONE card, #1, printing a name no player has
//      and team text no team has: the Tidy Up walk opens on it with the Player and Team tiles pink, and
//      its drawer names no player. The card list reads the team text as "(unconfirmed)".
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
//      `set_answer` applies it and the question is gone. `set_search` finds the set by its name
//      (NEO-1142), and the two rows' questions are read a page at a time, one row at a time and with
//      the row list left out (NEO-1086, NEO-1148).
//   5. The card's drawer now holds the player's chip: the card is linked.
//   6. NEO-1109: the team text is still asked about, as a `teamName` question offering `linkTeam`,
//      `noTeam` and `notEntity`. `set_answer` with `noTeam` clears it: neither it nor a "no team yet"
//      question is asked about #1 again, the card's row reads "No Team" where the text was, and the
//      "need you" pill is gone from its row (the pill counts the open row, so the second row's
//      question below never holds it).
//   7. NEO-1002, NEO-985: `set_cards` reads #1 back; `card_edit_preview` says RC and /25 would go on it
//      and the card on screen stays as it was; `card_edit` puts them there (print run, RC chip and
//      title in the drawer); another print run without `overwrite` is refused by name and not written.
//   8. NEO-1016: `set_attributes_save` gives the row Print run 50 and no card moves; the card now
//      differs from its row (a blue question `mustFix` leaves out); `set_update_cards` previews one
//      change and writes nothing, then with `apply` the card on screen reads /50 and the question goes.
//   9. The key is revoked through Profile, so no key is left behind. Nothing is asserted about /mcp
//      after it: Clerk keeps accepting a revoked key for about 40 s (its own lag, measured), so a
//      live "revoked key -> 401" check was dropped (Jason, 2026-12-21: "Drop the live check").
//
// R2: the drawer is read before the preview, after it and after the answer, so a no-op answer
// leaves the last read red; each absence sits beside the drawer's own positive, and the pill's
// absence beside the row's "No Team". Every JSON-RPC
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
// looked up (a hand-made sport has no Wikidata mapping). The card has two problems, the name and the
// team text `Mct<token>`; each is asked, answered and read back on its own, so neither stands in for
// the other (the pill counts the CARD, so it goes only with the last one). A second row, `Insert` › `Extra`, holds one hand-added
// card, #2 `Patch`, with no team: its one question is the team, and it is never answered. Not fresh-only. Nothing is deleted: the sport, its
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
import { addCardViaForm } from "../../support/cards";
import { MCP_INIT_PARAMS, mcpClient, mcpSiteUrl, type Json } from "../../support/mcp-client";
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
type Worklist = {
  complete: boolean;
  continueCursor: string | null;
  counts: { questions: number; questionsMore: number };
  leaves: Array<{ leafId: string; total: number }>;
  questions: Question[];
};
type ListedCard = { cardId: string; rowId: string; rowName: string; number: string; title: string; printRun: number | null };
type EditResult = { counts: Record<string, number>; cards: Array<{ title?: { before: string; after: string } } & Record<string, unknown>> };

/** The second row's one hand-added card: no player and no team, so its only question is its team. */
const SECOND = { row: "Extra", number: "2", name: "Patch" } as const;
/** What card_edit writes on #1, and the run its row takes afterwards (Update Cards then replaces the first). */
const CARD_RUN = 25;
const ROW_RUN = 50;

test(
  "MCP — an admin's API key reads the set-builder skill and clears a set's pending player name over the remote endpoint, previewed first, and the card shows the player linked; its team text that matches no team is answered No Team and asked no more; the card is then read back, corrected and updated from its row (NEO-928, NEO-1109, NEO-1002, NEO-985, NEO-1016)",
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

      // A second row with a question of its own, so the pages, `rowId` and `mustFix` have two to tell apart.
      await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: SECOND.row });
      await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
      await addCardViaForm(page, { cardNumber: SECOND.number, playerName: SECOND.name });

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
        expect.arrayContaining([
          "set_builder_skill",
          "set_search",
          "set_questions",
          "set_answer_preview",
          "set_answer",
          "set_cards",
          "card_edit_preview",
          "card_edit",
          "set_attributes_save",
          "set_update_cards",
        ]),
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

      // NEO-1142: the set by its name, never built, with its year as a word; another year finds nothing.
      expect(await client.call("set_search", { query: `${YEAR} Topps ${SET}` }), "set_search finds the set").toEqual({
        sets: [{ setId, label: `${YEAR} Topps ${SET}`, sportLabel: SPORT }],
        truncated: false,
      });
      expect(await client.call("set_search", { query: `2025 Topps ${SET}` }), "not in another year").toEqual({ sets: [], truncated: false });

      const worklist = async (args: Json = {}) =>
        (await client.call("set_questions", { setId, ...args })) as unknown as Worklist;
      const questionsNow = async () => {
        const all = await worklist();
        expect(all.complete, "two one-card rows: the set is read in one call").toBe(true);
        return all.questions.filter((q) => q.kind === "playerName" && q.printed === NAME);
      };
      const asked = await questionsNow();
      expect(asked, `set_questions asks about "${NAME}" once`).toHaveLength(1);
      const question = asked[0];

      // NEO-1086, NEO-1148: the same list, one question a page, one row at a time, and with the rows left out.
      const whole = await worklist();
      expect(whole.questions.map((q) => q.kind).sort(), "#1 asks its name and its team text, the second row its team").toEqual([
        "noTeam",
        "playerName",
        "teamName",
      ]);
      expect(whole.counts).toMatchObject({ questions: 3, questionsMore: 0 });
      expect(whole.leaves.filter((leaf) => leaf.total === 1), "both rows are listed with their one card").toHaveLength(2);
      const teamQuestion = whole.questions.find((q) => q.kind === "noTeam")!;
      const first = await worklist({ limit: 1 });
      expect(first.counts, "the page counts every question and says two are still to come").toMatchObject({ questions: 3, questionsMore: 2 });
      expect(first.questions).toHaveLength(1);
      expect(first.complete).toBe(false);
      expect(first.continueCursor, "an unfinished page hands back its place").toBeTruthy();
      const second = await worklist({ limit: 1, cursor: first.continueCursor! });
      expect(second.questions).toHaveLength(1);
      expect(second.complete).toBe(false);
      expect(second.continueCursor, "so does the second").toBeTruthy();
      const third = await worklist({ limit: 1, cursor: second.continueCursor! });
      expect(third.questions).toHaveLength(1);
      expect(third, "the third page is the last").toMatchObject({ complete: true, continueCursor: null });
      expect(
        [...first.questions, ...second.questions, ...third.questions].map((q) => q.key),
        "the pages hold what one call does, in its order",
      ).toEqual(whole.questions.map((q) => q.key));
      const withoutRows = await worklist({ rows: false });
      expect(withoutRows.leaves, "rows: false leaves the row list out").toEqual([]);
      expect(withoutRows.questions.map((q) => q.key), "and nothing else").toEqual(whole.questions.map((q) => q.key));
      const cardOf = async (number: string): Promise<ListedCard> => {
        const listed = (await client.call("set_cards", { setId, number })) as { cards: ListedCard[] };
        expect(listed, `set_cards reads #${number} back`).toMatchObject({ ok: true, complete: true });
        expect(listed.cards.map((c) => c.number)).toEqual([number]);
        return listed.cards[0];
      };
      const secondRowId = (await cardOf(SECOND.number)).rowId;
      const oneRow = await worklist({ rowId: secondRowId });
      expect(oneRow.questions.map((q) => q.key), "rowId asks that row's question only").toEqual([teamQuestion.key]);
      expect(oneRow.leaves.map((leaf) => leaf.leafId)).toEqual([secondRowId]);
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
      const teamTexts = (await worklist()).questions.filter((q) => q.kind === "teamName");
      expect(teamTexts, `set_questions asks about "${TEAM_TEXT}" once`).toHaveLength(1);
      const [teamText] = teamTexts;
      expect(teamText.printed).toBe(TEAM_TEXT);
      expect(teamText.cards.map((c) => c.cardNumber)).toEqual(["1"]);
      expect(teamText.answers.map((a) => a.kind)).toEqual(["linkTeam", "noTeam", "notEntity"]);
      const noTeam = { kind: "noTeam", key: teamText.key, cardIds: teamText.cards.map((c) => c.cardId) };
      const cleared = (await client.call("set_answer", { setId, answers: [noTeam] })) as { dryRun?: boolean; results?: AnswerResult[] };
      expect(cleared.dryRun).toBe(false);
      expect(cleared.results).toHaveLength(1);
      expect(cleared.results![0]).toMatchObject({ key: teamText.key, status: "applied", cards: { applied: 1 } });
      expect(
        (await worklist()).questions.map((q) => q.key),
        "No Team is the answer: #1 is asked neither about the text nor about a missing team; the second row's question stays",
      ).toEqual([teamQuestion.key]);
      // The open screen follows by itself: the row says No Team where the text was, and nothing there needs anyone.
      await expect(row("No Team")).toBeVisible();
      await expect(page.getByText(TEAM_TEXT)).toHaveCount(0);
      await expect(needsYouPill(page), "the card has nothing left to ask").toHaveCount(0);
      // The set's page only: the key is never shown here (SECRET, header).
      await expectAccessible(page, { label: "Checklist, team text answered No Team" });

      // ══ 7. READ THE CARD BACK, CORRECT IT (NEO-1002, NEO-985) ══
      /** #1's drawer, opened on the stored card: its print run, its RC chip and its title. */
      const expectCardFacts = async (run: number | null, why: string) => {
        const drawer = await openCardDrawer(page, "1");
        await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true }), why).toHaveValue(run === null ? "" : String(run));
        await expect(drawer.getByRole("button", { name: "Toggle RC", exact: true }), why).toHaveAttribute("aria-pressed", String(run !== null));
        if (run === null) await expect(cardTitle(drawer), why).not.toHaveValue(/\bRC\b|\/\d/);
        else {
          await expect(cardTitle(drawer), why).toHaveValue(/\bRC\b/);
          await expect(cardTitle(drawer), why).toHaveValue(new RegExp(`/${run}(?!\\d)`));
        }
        await closeCardDrawer(drawer);
      };
      const linkedCard = await cardOf("1");
      expect(linkedCard).toMatchObject({
        cardId: question.cards[0].cardId,
        rowName: "Base",
        players: [{ name: NAME, printed: NAME }],
        teams: [],
        waitingNames: [],
        noTeam: true,
        flags: [],
        printRun: null,
        linked: { bsc: false, sportlots: false },
      });
      await expectCardFacts(null, "before any edit");

      const edits = [{ cardIds: [linkedCard.cardId], set: { rookie: true, printRun: CARD_RUN } }];
      const changes = [
        { field: "printRun", before: null, after: `/${CARD_RUN}` },
        { field: "flags", before: null, after: "RC" },
      ];
      const one = { applied: 1, alreadySo: 0, refused: 0, typedTitleKept: 0 };
      const editPreview = (await client.call("card_edit_preview", { setId, edits })) as EditResult;
      expect(editPreview).toMatchObject({
        ok: true,
        dryRun: true,
        complete: true,
        counts: one,
        cards: [{ cardId: linkedCard.cardId, status: "applied", changes }],
      });
      expect(editPreview.cards[0].title, "the preview shows the title before and after").toMatchObject({
        before: linkedCard.title,
        after: expect.stringMatching(new RegExp(`/${CARD_RUN}(?!\\d)`)),
      });
      expect(await cardOf("1"), "a preview writes nothing").toEqual(linkedCard);
      await expectCardFacts(null, "a previewed edit leaves the card as it was");

      const edited = (await client.call("card_edit", { setId, edits })) as EditResult;
      expect(edited).toMatchObject({ ok: true, dryRun: false, complete: true, counts: one, cards: [{ status: "applied", changes }] });
      await expectCardFacts(CARD_RUN, "card_edit wrote the card");
      const editedCard = await cardOf("1");
      expect(editedCard).toMatchObject({ flags: ["RC"], printRun: CARD_RUN, title: editPreview.cards[0].title!.after });

      // A field holding another value is refused without `overwrite`, and the card stays as it is.
      expect(
        await client.call("card_edit", { setId, edits: [{ cardIds: [linkedCard.cardId], set: { printRun: CARD_RUN + 5 } }] }),
      ).toMatchObject({
        ok: true,
        counts: { ...one, applied: 0, refused: 1 },
        cards: [{ cardId: linkedCard.cardId, status: "refused", reason: `Has /${CARD_RUN} already. Set overwrite to change it.` }],
      });
      expect(await cardOf("1"), "a refused edit writes nothing").toEqual(editedCard);

      // ══ 8. THE ROW'S ATTRIBUTE, THEN UPDATE CARDS (NEO-1016) ══
      const saved = await client.call("set_attributes_save", {
        setId,
        changes: [{ rowId: linkedCard.rowId, field: "feature", key: "defaultPrintRun", value: String(ROW_RUN) }],
      });
      expect(saved).toEqual({ ok: true, applied: 1, results: [{ index: 0, ok: true }] });
      expect(await cardOf("1"), "a row's save leaves its cards alone").toEqual(editedCard);
      // The card now differs from its row: a blue question. mustFix lists the pink one only.
      const both = await worklist();
      expect(both.questions.map((q) => q.kind), "the pink question, then the blue one").toEqual(["noTeam", "printRun"]);
      const mustFix = await worklist({ mustFix: true });
      expect(mustFix.questions.map((q) => q.key), "mustFix lists the pink question only").toEqual([teamQuestion.key]);
      expect(mustFix.counts).toMatchObject({ questions: 1, questionsMore: 0 });

      const update = { setId, rowIds: [linkedCard.rowId] };
      expect(await client.call("set_update_cards", update), "without `apply` it is a preview").toMatchObject({
        ok: true,
        applied: false,
        complete: true,
        rows: [{ rowId: linkedCard.rowId, toChange: 1 }],
      });
      expect(await cardOf("1"), "the preview wrote nothing").toEqual(editedCard);
      await expectCardFacts(CARD_RUN, "a previewed Update Cards leaves the card as it was");
      expect(await client.call("set_update_cards", { ...update, apply: true })).toMatchObject({
        ok: true,
        applied: true,
        complete: true,
        rows: [{ rowId: linkedCard.rowId, updated: 1 }],
      });
      await expectCardFacts(ROW_RUN, "Update Cards gave the card its row's print run");
      expect((await worklist()).questions.map((q) => q.key), "the card agrees with its row again").toEqual([teamQuestion.key]);

      // ══ 9. CLEANUP: the key is revoked, so none is left behind (no /mcp check after it; header) ══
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
