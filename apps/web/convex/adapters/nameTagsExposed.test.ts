/**
 * NEO-915 — both adapters hand back, beside a card's `attributes`, only the tags
 * taken off the end of its name (`nameTags`), so a card born in a parallel build
 * can carry exactly those and not the row's other attributes (LL, RC, ...).
 * The public `parsePlayersField` keeps its pinned shape.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { parsePlayersField, parsePlayersFieldTagged } from "./buysportscards";
import { walkSlListcards } from "./sportlots";
import { STARTING_NAME_TAGS, nameTagSetOf } from "../../lib/cards/staff-code-tokens";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BSC: parsePlayersFieldTagged exposes the name's own tags", () => {
  test.each([
    ["Jacoby Dale HC / TA", ["Jacoby Dale"], ["HC", "TA"]],
    ["Pete Rose MGR", ["Pete Rose"], ["MGR"]],
    ["Brian Pozos CO", ["Brian Pozos"], ["CO"]],
    ["Pete Rose MGR / HC / CO", ["Pete Rose"], ["MGR", "HC", "CO"]],
    ["Coaches (Al Smith, Bo Jones HC) CO", ["Al Smith", "Bo Jones"], ["HC", "CO"]],
  ])("%j: players %j, nameTags %j", (raw, players, nameTags) => {
    const parsed = parsePlayersFieldTagged(raw, STARTING_NAME_TAGS);
    expect(parsed.players).toEqual(players);
    expect(parsed.nameTags).toEqual(nameTags);
    // Everything in nameTags is also stored with the chips.
    for (const tag of nameTags) expect(parsed.chips).toContain(tag);
  });

  test("a card-type chip the name carried is a tag like any other (NEO-915)", () => {
    const parsed = parsePlayersFieldTagged("Pete Rose LL MGR", STARTING_NAME_TAGS);
    expect(parsed.chips).toEqual(["LL", "MGR"]);
    expect(parsed.nameTags).toEqual(["LL", "MGR"]);
    expect(parsePlayersFieldTagged("Pete Rose LL", STARTING_NAME_TAGS).nameTags).toEqual(["LL"]);
    // A chip the chip reader takes (before a parenthetical list) is exposed once, too.
    const paren = parsePlayersFieldTagged("National League Leaders RBI LL (Kyle Schwarber, Pete Alonso)", STARTING_NAME_TAGS);
    expect(paren.chips).toEqual(["LL"]);
    expect(paren.nameTags).toEqual(["LL"]);
  });

  test("a chip the admin has forgotten is not read: it stays on the name and is claimed by nothing", () => {
    const noLl = nameTagSetOf([...STARTING_NAME_TAGS].filter((token) => token !== "LL"));
    const parsed = parsePlayersFieldTagged("Pete Rose LL MGR", noLl);
    expect(parsed.players).toEqual(["Pete Rose LL"]);
    expect(parsed.chips).toEqual(["MGR"]);
    expect(parsed.nameTags).toEqual(["MGR"]);
  });

  test("a name with no run, and a team card, have none", () => {
    expect(parsePlayersFieldTagged("Pat Smith", STARTING_NAME_TAGS).nameTags).toBeUndefined();
    expect(parsePlayersFieldTagged("Kansas City Royals TC", STARTING_NAME_TAGS).nameTags).toBeUndefined();
  });

  test("parsePlayersField keeps its shape: no nameTags key", () => {
    expect(parsePlayersField("Jacoby Dale HC / TA", STARTING_NAME_TAGS)).toEqual({
      players: ["Jacoby Dale"],
      teams: [],
      chips: ["HC", "TA"],
    });
  });
});

describe("SportLots: a walked card exposes the name's own tags", () => {
  test("the codes come off the name into nameTags (and the row's own attributes), a row without one has none", async () => {
    const row = (number: string, description: string) =>
      `<td class="smallleft">${number}</td><td class="smallleft">${description}</td>`;
    const html =
      row("41", "2026 Topps #41 Jacoby Dale HC / TA") +
      row("42", "2026 Topps #42 Pete Rose MGR") +
      row("43", "2026 Topps #43 Al Kaline");
    vi.stubGlobal("fetch", (async (_url: string | URL | Request, init?: RequestInit) => {
      const start = Number(new URLSearchParams(String(init?.body ?? "")).get("start") ?? "1");
      return new Response(start === 1 ? html : "<html><table></table></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch);

    const walked = await walkSlListcards("PHPSESSID=x", "309098", { maxPages: 3, nameTags: STARTING_NAME_TAGS });

    expect("cards" in walked).toBe(true);
    if (!("cards" in walked)) return;
    const byNumber = new Map(walked.cards.map((c) => [c.cardNumber, c]));
    expect(byNumber.get("41")?.nameTags).toEqual(["HC", "TA"]);
    expect(byNumber.get("41")?.attributes).toEqual(expect.arrayContaining(["HC", "TA"]));
    expect(byNumber.get("42")?.nameTags).toEqual(["MGR"]);
    expect(byNumber.get("43")?.nameTags).toBeUndefined();
  });
});
