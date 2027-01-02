// R1, NEO-1185: an LLM app that reconnects to NeonBinder's remote MCP endpoint (`POST <convex
// site>/mcp`) around every tool call keeps working, because each new connection gets the one session
// kept for its user. The admin meets it like this:
//   1. Profile -> API Keys makes a key (support/api-keys.ts).
//   2. Eight times over, a brand-new client initializes and calls `sets_to_build`, as an app that
//      drops its connection after each tool does.
//   3. A client that never initialized, so sends no `Mcp-Session-Id`, calls the same tool.
//   4. Two new clients initialize at the same moment.
//   5. Every answer is 200 (support/mcp-client.ts asserts each one) and names the same session.
//
// R2: the endpoint may open only 2 new sessions per 10 s over every user, so a server that opened one
// per connection is refused (429) within the first rounds; one that got past that still goes red,
// because the second client's id would differ from the first's. Nothing here waits or tries again: a
// 429 is the failure this spec exists to show. The first round does not say whether its session was
// new: an earlier spec on this account may have left one stored, and reusing that is the feature too.
//
// DESKTOP ONLY (project-scope.mjs): the endpoint has no screen of its own; it is driven through Node's
// `fetch`. No axe check for the same reason: the one screen opened, Profile -> API Keys, is checked by
// its owner, `profile/api-keys-create-copy-and-revoke`.
//
// SECRET (GUIDE hard rule 7): the key is revealed once inside `createApiKey`, which blanks the page on
// any failure there; screenshots and traces are off for this file (a local trace records the request
// headers, and every call carries the key). The key lives in memory only, expires in a day, and is
// revoked in the body, or in the finally when the body failed after making it. A session id is never
// printed either: ids are compared with `===` and only the boolean is asserted.
//
// FIXTURE: a key and no set. `sets_to_build` only reads, and an empty list is as good an answer here.
// Not fresh-only. The stored session stays for the account's next client, as it does in production.
//
// NOT PROVED HERE (convex/mcpSessions.test.ts and convex/mcp/*.test.ts are the proof): two connections
// racing to open the FIRST session, a stored session Clerk has ended, the budgets and their waits, and
// the daily sweep of idle sessions.
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { createApiKey, revokeApiKey } from "../../support/api-keys";
import { type McpClient, mcpClient, mcpSiteUrl } from "../../support/mcp-client";

test.use({ screenshot: "off", trace: "off" });

const RECONNECTS = 8;

test(
  "MCP — an app that reconnects around every tool call is answered every time, on the one session kept for its user (NEO-1185)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const keyName = `mcr${env.ATTEMPT_TOKEN}`;
    let keyLive = false;
    try {
      // ══ 1. THE KEY, made the way an admin makes one ══
      await signIn("/profile/api-keys");
      await expect(page.getByRole("button", { name: "Add new key" })).toBeVisible({ timeout: LAUNCH_GATE });
      const key = await createApiKey(page, keyName);
      keyLive = true;

      const siteUrl = await mcpSiteUrl(page);
      /** A connection of its own: it knows the key and no session. */
      const connect = () => mcpClient(siteUrl, key);
      /** The tool runs as the admin, on the session behind the call. */
      const callTool = async (client: McpClient) =>
        expect(await client.call("sets_to_build", {})).toMatchObject({ sets: expect.any(Array) });

      let kept: string | undefined;
      /** `client` was handed the session every connection so far was; the first one sets it. */
      const expectSameSession = (client: McpClient, who: string) => {
        const handed = client.sessionId();
        expect(Boolean(handed), `${who} is handed a session`).toBe(true);
        kept ??= handed;
        expect(handed === kept, `${who} is on the same session as the first connection`).toBe(true);
      };

      // ══ 2. EIGHT RECONNECTS, each with its tool call (the call echoes the id and gets it back) ══
      for (let round = 1; round <= RECONNECTS; round++) {
        await test.step(`connection ${round} of ${RECONNECTS}`, async () => {
          const client = connect();
          await client.initialize();
          expectSameSession(client, `connection ${round}`);
          await callTool(client);
        });
      }

      // ══ 3. A CALL WITH NO SESSION HEADER ══
      const bare = connect();
      expect(bare.sessionId() === undefined, "a client that never initialized has no session to send").toBe(true);
      await callTool(bare);
      expectSameSession(bare, "a call with no session header");

      // ══ 4. TWO CONNECTIONS AT ONCE ══
      const pair = [connect(), connect()];
      await Promise.all(pair.map((client) => client.initialize()));
      pair.forEach((client, i) => expectSameSession(client, `connection ${i + 1} of two at once`));

      // ══ 5. CLEANUP: the page never left API Keys ══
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
