/**
 * NEO-942 (P3-B) — the three Match Cards tools: their action schema is the Convex validator's list, and
 * nothing a marketplace owns is an input.
 */

import { describe, expect, test } from "vitest";
import { MATCH_ACTION_TYPES, MCP_TOOLS } from "./registry";
import { SERVER_ACTION_TYPES, serverActionValidator } from "../lib/matchCards/serverMatch";
import { mcpGuide } from "./guide";

const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name)!;

describe("the Match Cards tools", () => {
  test("the zod action list is the Convex validator's, which is the allowlist", () => {
    expect([...MATCH_ACTION_TYPES].sort()).toEqual([...SERVER_ACTION_TYPES].sort());
    const named = serverActionValidator.members.map((m) => (m as { fields: { type: { value: string } } }).fields.type.value);
    expect([...named].sort()).toEqual([...MATCH_ACTION_TYPES].sort());
  });

  test("questions and preview read; only confirm writes, and preview is a dry run", () => {
    expect(tool("match_cards_questions")).toMatchObject({ writes: false, scope: "sets:read" });
    expect(tool("match_cards_preview")).toMatchObject({ writes: false, scope: "sets:read", dryRun: true });
    expect(tool("match_cards_confirm")).toMatchObject({ writes: true, scope: "sets:build" });
  });

  test("no input of any tool is a marketplace id, a session or an actor", () => {
    for (const name of ["match_cards_questions", "match_cards_preview", "match_cards_confirm"]) {
      const keys = Object.keys(tool(name).inputSchema);
      for (const key of keys) expect(key).not.toMatch(/ref|bsc|sportlots|platform|session|actor|user|token/i);
    }
  });

  test("the guide sends a parked row here, not to the screen", () => {
    const guide = mcpGuide({ feedbackOffered: false });
    expect(guide).toContain("match_cards_questions");
    expect(guide).toContain("match_cards_preview");
    expect(guide).toContain("match_cards_confirm");
    expect(guide).not.toMatch(/until a later release/);
  });
});
