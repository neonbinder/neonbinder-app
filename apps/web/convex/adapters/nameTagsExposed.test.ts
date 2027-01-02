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

describe("NEO-1109: every standalone tag comes off a name, BSC", () => {
  test("codes anywhere in the name are the card's chips and never players", () => {
    const parsed = parsePlayersFieldTagged(
      "Fernando Tatis Jr., Manny Machado WC, SP, VAR",
      STARTING_NAME_TAGS,
    );
    // "WC" is not on the Tags list, so it stays.
    expect(parsed.players).toEqual(["Fernando Tatis Jr.", "Manny Machado WC"]);
    expect(parsed.nameTags).toEqual(["SP", "VAR"]);
    expect(parsed.chips).toEqual(expect.arrayContaining(["SP", "VAR"]));
  });

  test.each([
    ["CM Punk", ["CM Punk"]],
    ["John Cena / CM Punk", ["John Cena", "CM Punk"]],
    ["AS Roma", ["AS Roma"]],
  ])("a tag word that starts a name stays: %j", (raw, players) => {
    const parsed = parsePlayersFieldTagged(raw, STARTING_NAME_TAGS);
    expect(parsed.players).toEqual(players);
    expect(parsed.nameTags).toBeUndefined();
  });

  test("a code in brackets is read, and a print run before a code", () => {
    expect(parsePlayersFieldTagged("Mike Trout (RC)", STARTING_NAME_TAGS)).toMatchObject({
      players: ["Mike Trout"],
      nameTags: ["RC"],
    });
    expect(parsePlayersFieldTagged("Mike Trout PR847, ERR", STARTING_NAME_TAGS)).toMatchObject({
      players: ["Mike Trout"],
      nameTags: ["ERR"],
      unnumberedPrintRun: 847,
    });
  });

  // A team card with other tags after its suffix is still a team card.
  test.each(["TC", "TL"])("tags after a team card's %s are its chips, and the team stays", (suffix) => {
    for (const raw of [`Kansas City Royals ${suffix}, SP, VAR`, `Kansas City Royals ${suffix} SP VAR`]) {
      expect(parsePlayersFieldTagged(raw, STARTING_NAME_TAGS)).toEqual({
        players: ["Kansas City Royals"],
        teams: ["Kansas City Royals"],
        chips: ["SP", "VAR"],
        nameTags: ["SP", "VAR"],
      });
    }
    // A plain team card is what it was: no chip for its suffix.
    expect(parsePlayersFieldTagged(`Kansas City Royals ${suffix}`, STARTING_NAME_TAGS)).toEqual({
      players: ["Kansas City Royals"],
      teams: ["Kansas City Royals"],
    });
  });

  test("a team's own name keeps a tag word, and a print run still reads", () => {
    for (const team of ["AS Roma", "AS Saint Etienne", "Charlotte SC"]) {
      expect(parsePlayersFieldTagged(`${team} TC`, STARTING_NAME_TAGS)).toEqual({
        players: [team],
        teams: [team],
      });
      expect(parsePlayersFieldTagged(`${team} TC, SP PR500`, STARTING_NAME_TAGS)).toEqual({
        players: [team],
        teams: [team],
        chips: ["SP"],
        nameTags: ["SP"],
        unnumberedPrintRun: 500,
      });
    }
  });

  test("a suffix with anything but tags after it is not a team card", () => {
    expect(parsePlayersFieldTagged("Kansas City Royals TC WC", STARTING_NAME_TAGS).teams).toEqual([]);
  });

  test("a glued nickname is spaced", () => {
    expect(parsePlayersFieldTagged("Bret\"The Hitman\" Hart", STARTING_NAME_TAGS).players).toEqual([
      "Bret \"The Hitman\" Hart",
    ]);
  });
});

describe("NEO-1109: every standalone tag comes off a name, SportLots", () => {
  test("a mangled name is repaired in the derived fields and platformRef keeps the raw text", async () => {
    const descriptions = [
      "Riley O''Brien",
      "Isnu2019t Grand",
      'Lamar"Bo" Jackson',
      "Touch ''Em All [ VAR Gimme An ''O'' ]",
    ];
    const html = descriptions
      .map((d, i) => `<td class="smallleft">${i + 1}</td><td class="smallleft">${d}</td>`)
      .join("");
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
    expect(walked.cards.map((c) => c.cardName)).toEqual([
      "Riley O'Brien",
      "Isn't Grand",
      'Lamar "Bo" Jackson',
      "Touch 'Em All",
    ]);
    expect(walked.cards[0].players).toEqual(["Riley O'Brien"]);
    // SportLots' player read refuses a name holding quotes, as it did.
    expect(walked.cards[2].players).toBeUndefined();
    expect(walked.cards[3].cardVariation).toContain("Gimme An 'O'");
    expect(walked.cards.map((c) => c.platformRef)).toEqual(descriptions);
  });

  test("the tags, the lifted markers included, are exposed; a name's first word and a placeholder team are not", async () => {
    const row = (number: string, description: string) =>
      `<td class="smallleft">${number}</td><td class="smallleft">${description}</td>`;
    const html =
      row("1", "Mike Trout AU, ERR") +
      row("2", "CM Punk SP") +
      row("3", "No NFL Team");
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
    expect(byNumber.get("1")).toMatchObject({ cardName: "Mike Trout", players: ["Mike Trout"] });
    expect(byNumber.get("1")?.nameTags).toEqual(["AU", "ERR"]);
    expect(byNumber.get("2")).toMatchObject({ cardName: "CM Punk", players: ["CM Punk"], nameTags: ["SP"] });
    // "No NFL Team" is not a team card.
    expect(byNumber.get("3")?.teams).toBeUndefined();
  });

  test("NEO-1109: nameTags holds only letters printed as letters; a spelled-out word is not one; \"1st\" stays", async () => {
    const row = (number: string, description: string) =>
      `<td class="smallleft">${number}</td><td class="smallleft">${description}</td>`;
    const html =
      row("1", "Mike Trout Auto Jersey /25") +
      row("2", "Future Stars Rookie") +
      row("3", "Mike Trout AU RC SP /25") +
      row("4", "Aaron Judge 1st Home Run") +
      row("5", "1st Base");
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
    expect(byNumber.get("1")?.nameTags).toBeUndefined();
    expect(byNumber.get("1")?.attributes).toEqual(["NUM", "AU", "RELIC"]);
    expect(byNumber.get("2")?.nameTags).toBeUndefined();
    expect(byNumber.get("2")?.attributes).toEqual(["RC"]);
    expect(byNumber.get("3")?.nameTags).toEqual(["AU", "RC", "SP"]);
    expect(byNumber.get("4")).toMatchObject({ cardName: "Aaron Judge 1st Home Run" });
    expect(byNumber.get("4")?.nameTags).toBeUndefined();
    expect(byNumber.get("5")).toMatchObject({ cardName: "1st Base" });
    expect(byNumber.get("5")?.attributes).toBeUndefined();
  });
});

describe("BSC: \"1st\" is a word of the name (NEO-1109)", () => {
  test.each(["Aaron Judge 1st Home Run", "1st Base"])("%j stays whole", (raw) => {
    const parsed = parsePlayersFieldTagged(raw, STARTING_NAME_TAGS);
    expect(parsed.players).toEqual([raw]);
    expect(parsed.chips).toBeUndefined();
  });

  test("1ST is the first-card tag", () => {
    expect(parsePlayersFieldTagged("Aaron Judge 1ST", STARTING_NAME_TAGS)).toMatchObject({
      players: ["Aaron Judge"],
      chips: ["1ST"],
    });
  });
});
