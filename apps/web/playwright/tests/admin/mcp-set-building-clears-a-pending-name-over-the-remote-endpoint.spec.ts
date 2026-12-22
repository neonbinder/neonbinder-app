// R1, NEO-928: an LLM client signed in with an admin's own API key clears a set's pending player
// name over NeonBinder's remote MCP endpoint (`POST <convex site>/mcp`), and the set builder shows
// the card linked. The operator meets it like this:
//   1. A per-attempt hand-made set holds ONE card, #1, printing a name no player has: the Tidy Up
//      walk opens on it with the Player tile pink, and its drawer names no player.
//   2. Profile -> API Keys makes a key (support/api-keys.ts). A key made there carries no scopes,
//      so it reads as every MCP scope: tools/list offers the writing `set_answer` too.
//   3. Without a key, /mcp answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"`, the
//      pointer a client follows to sign in.
//   4. With the key as a Bearer: `initialize` negotiates the protocol version and hands back an
//      `Mcp-Session-Id` (later calls echo it and get the same one back); `set_questions` asks about
//      the printed name on #1; `set_answer_preview` says what adding the player would do and saves
//      nothing (the question is still asked, the drawer still names no player); `set_answer`
//      applies it and the question is gone.
//   5. The card's drawer now holds the player's chip: the card is linked.
//   6. The key is revoked through Profile, so no key is left behind. Nothing is asserted about /mcp
//      after it: Clerk keeps accepting a revoked key for about 40 s (its own lag, measured), so a
//      live "revoked key -> 401" check was dropped (Jason, 2026-12-21: "Drop the live check").
//
// R2: the drawer is read before the preview, after it and after the answer, so a no-op answer
// leaves the last read red; each absence sits beside the drawer's own positive. Every JSON-RPC
// result is checked whole for the fields the client acts on (key, status, dryRun).
//
// DESKTOP ONLY (project-scope.mjs): the endpoint has no screen of its own; it is driven through
// Playwright's request API, and the screens read here (the walk, the drawer, API Keys) are covered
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
// looked up (a hand-made sport has no Wikidata mapping). The team cell is `No Team` (a claim of
// none), so the card's one problem is the name. Not fresh-only. Nothing is deleted: the sport, its
// rows, the card and the player the answer makes stand.
//
// NOT PROVED HERE (convex/mcp/*.test.ts are the proof): OAuth access tokens and their audience,
// scope narrowing and the 403 `insufficient_scope` answer, rate limits, a non-admin's empty tool
// list, batch refusal, the 405s, and every other tool.
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { anyPlayerChip, cardTitle, closeCardDrawer, openCardDrawer, playerChip } from "../../support/also-pictured";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { usePastedChecklist } from "../../support/published-checklist";
import { convexUrlOf } from "../../support/scanner-app";
import { drillToCustom, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { needsYouPill, pinkTile, settleWalkAfterCommit, tidyTile, tidyUpName, tidyWalk } from "../../support/tidy-walk";

test.use({ screenshot: "off", trace: "off" });

const YEAR = "2026";
/** The revision this client speaks; the server's SDK supports it, so it is the one agreed. */
const PROTOCOL = "2025-06-18";
/** R5: every MCP call is a 7 s step like any other write of ours. */
const BUDGET = 7_000;

type Json = Record<string, unknown>;
type Question = {
  key: string;
  kind: string;
  printed?: string;
  sportId?: string;
  cards: Array<{ cardId: string; cardNumber: string }>;
  answers: Array<{ kind: string }>;
};
type AnswerResult = { key: string; status: string; cards: { applied: number }; titles: unknown[] };

test(
  "MCP — an admin's API key clears a set's pending player name over the remote endpoint, previewed first, and the card shows the player linked (NEO-928)",
  { tag: ["@admin"] },
  async ({ page, signIn, env, playwright }) => {
    const T = env.ATTEMPT_TOKEN;
    const SPORT = `mcp${T}`;
    const SET = `mcs${T}`;
    const NAME = `Mia Mcp${T}`;
    const keyName = `mcp${T}`;
    let keyLive = false;
    let api: APIRequestContext | undefined;
    try {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ══ 1. THE SET: one card printing a name no player has ══
      await drillToCustom(page, { sport: SPORT, year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
      await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
      // The set the client is asked about, as the address bar names it.
      const setId = new URL(page.url()).searchParams.get("set");
      expect(setId, "the set builder's address names the set").toBeTruthy();
      await usePastedChecklist(page, `number,player,team\n1,${NAME},No Team\n`, 1);
      await syncChecklistButton(page).click();
      const opened = await settleWalkAfterCommit(page, page.getByText(/Saved 1 cards?\./).first(), { opens: true });
      expect(opened).toBe(true);
      await expect(tidyWalk(page)).toHaveAccessibleName(tidyUpName({ year: YEAR, set: SET }));
      // R2 precondition: the name is pending, so the Player tile asks about it.
      await expect(tidyTile(page, "Player").getByRole("group", { name: `Player ${NAME}`, exact: true })).toBeVisible();
      await expect(pinkTile(page, "Player")).toHaveCount(1);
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

      // ══ 2. THE KEY, made the way an admin makes one ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      const key = await createApiKey(page, keyName);
      keyLive = true;

      // The endpoint lives on the deployment's site host, beside the cloud host the page names.
      const site = (await convexUrlOf(page)).replace(/\.convex\.cloud$/, ".convex.site");
      api = await playwright.request.newContext({ baseURL: site });
      const client = api;
      let sessionId: string | undefined;
      let nextId = 1;
      const post = (body: Json, bearer?: string): Promise<APIResponse> =>
        client.post("/mcp", {
          data: body,
          timeout: BUDGET,
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            ...(body.method === "initialize" ? {} : { "mcp-protocol-version": PROTOCOL }),
            ...(sessionId ? { "mcp-session-id": sessionId } : {}),
            ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
          },
        });
      /** One JSON-RPC request with the key; returns its `result`, failing on any error. */
      const rpc = async (method: string, params: Json): Promise<Json> => {
        const id = nextId++;
        const res = await post({ jsonrpc: "2.0", id, method, params }, key);
        expect(res.status(), `${method} answers 200`).toBe(200);
        if (sessionId) expect(res.headers()["mcp-session-id"], `${method} reuses the session`).toBe(sessionId);
        const body = (await res.json()) as { id?: number; result?: Json; error?: unknown };
        expect(body.error, `${method} is not an error`).toBeUndefined();
        expect(body.id).toBe(id);
        return body.result!;
      };
      /** A tool call's structured result; a tool error fails here with the tool's own text. */
      const call = async (name: string, args: Json): Promise<Json> => {
        const result = (await rpc("tools/call", { name, arguments: args })) as {
          isError?: boolean;
          content?: Array<{ text?: string }>;
          structuredContent?: Json;
        };
        expect(result.isError, `${name}: ${result.content?.[0]?.text ?? ""}`).toBeFalsy();
        expect(result.structuredContent, `${name} returns a structured result`).toBeDefined();
        return result.structuredContent!;
      };
      const unauthorized = async (bearer: string | undefined, why: string) => {
        const res = await post({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: initParams }, bearer);
        expect(res.status(), why).toBe(401);
        const challenge = res.headers()["www-authenticate"];
        expect(challenge).toMatch(/^Bearer /);
        expect(challenge).toMatch(/\bscope="sets:read sets:build"/);
        expect(challenge).toMatch(
          /\bresource_metadata="https:\/\/[^"]+\/\.well-known\/oauth-protected-resource[^"]*"/,
        );
      };
      const initParams = {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "neonbinder-e2e", version: "1.0.0" },
      };

      // ══ 3. NO KEY: 401, and where to sign in ══
      await unauthorized(undefined, "no credential, no MCP");

      // ══ 4. THE KEY: initialize, the tools, the question, a preview, the answer ══
      const init = await post({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: initParams }, key);
      expect(init.status()).toBe(200);
      const initBody = (await init.json()) as { result?: { protocolVersion?: string; serverInfo?: { name?: string }; instructions?: string } };
      expect(initBody.result?.protocolVersion, "the server agrees to the client's revision").toBe(PROTOCOL);
      expect(initBody.result?.serverInfo?.name).toBe("neonbinder");
      expect(initBody.result?.instructions, "the guide rides on initialize").toBeTruthy();
      sessionId = init.headers()["mcp-session-id"];
      expect(sessionId, "initialize opens the caller's session and hands back its id").toBeTruthy();
      const initialized = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, key);
      expect(initialized.status(), "a notification is accepted with no body").toBe(202);

      const listed = (await rpc("tools/list", {})) as { tools?: Array<{ name: string }> };
      const toolNames = (listed.tools ?? []).map((t) => t.name);
      // A key made on Profile carries no scopes, so it holds every MCP scope: the writing tool too.
      expect(toolNames).toEqual(expect.arrayContaining(["set_questions", "set_answer_preview", "set_answer"]));

      const questionsNow = async () => {
        const worklist = (await call("set_questions", { setId })) as { complete?: boolean; questions?: Question[] };
        expect(worklist.complete, "one card: the set is read in one call").toBe(true);
        return (worklist.questions ?? []).filter((q) => q.kind === "playerName" && q.printed === NAME);
      };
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

      const preview = (await call("set_answer_preview", { setId, answers: [answer] })) as { dryRun?: boolean; results?: AnswerResult[] };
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

      const applied = (await call("set_answer", { setId, answers: [answer] })) as { dryRun?: boolean; results?: AnswerResult[] };
      expect(applied.dryRun).toBe(false);
      expect(applied.results).toHaveLength(1);
      expect(applied.results![0]).toMatchObject({ key: question.key, status: "applied", cards: { applied: 1 } });
      expect(await questionsNow(), "the answered name is no longer asked").toHaveLength(0);

      // ══ 5. THE CARD: linked to the player the answer made ══
      await expectDrawer(true, "the answer linked the player to #1");

      // ══ 6. CLEANUP: the key is revoked, so none is left behind (no /mcp check after it; header) ══
      await page.goto("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible();
      await revokeApiKey(page, keyName);
      keyLive = false;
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
