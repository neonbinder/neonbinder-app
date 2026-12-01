/**
 * NEO-645 / NEO-656 — the One-card Tidy Up derivation in convex/features/cardAttention.ts
 * (`deriveCardAttention`): pink ("fix"), blue ("check") and "none", from the
 * row plus the career gaps the caller read LIVE (`live`). Nothing is remembered
 * as "seen": an item shows for as long as the data holds it.
 *
 * Pure function, so plain unit tests. The legacy rule (`missingTeam`,
 * `unreviewedName`) is covered, unchanged, in cardAttention.test.ts under its
 * new name `deriveLegacyCardAttention`.
 */

import { describe, expect, test } from "vitest";
import {
  blocksParallelBuild,
  deriveCardAttention,
  parallelBuildHold,
  titleCutReasonOf,
  titleDropsOf,
  titleDropsRelease,
  type AttentionCardRow,
  type ListingTitleCutReason,
} from "./cardAttention";
import { assessListingTitle } from "./generateListing";
import { generatedTitleTruncatedFlag } from "./listingInputs";

/** A card with nothing to ask: one linked player, one linked team. */
const CLEAN: AttentionCardRow = {
  playerIds: ["p1"],
  teamOnCardIds: ["t1"],
  platformData: {},
  listingTitle: "2024 Topps #1 Mike Trout",
};

const kinds = (row: AttentionCardRow) =>
  deriveCardAttention(row).items.map((i) => i.kind);
const level = (row: AttentionCardRow) => deriveCardAttention(row).level;

describe("deriveCardAttention — nothing to ask", () => {
  test("a clean card is none with no items", () => {
    expect(deriveCardAttention(CLEAN)).toEqual({ level: "none", items: [] });
  });

  test("an empty row with an operator's No-team stamp and no names is none", () => {
    expect(
      deriveCardAttention({ teamNoneConfirmedAt: 1, platformData: {} }),
    ).toEqual({ level: "none", items: [] });
  });

  test("level is none exactly when items is empty", () => {
    for (const row of [
      CLEAN,
      { ...CLEAN, pendingPlayerNames: ["Mike Trout"] },
      { ...CLEAN, listingTitleTruncated: true },
    ]) {
      const { level: l, items } = deriveCardAttention(row);
      expect(l === "none").toBe(items.length === 0);
    }
  });
});

describe("deriveCardAttention — pink: sources disagree", () => {
  test("a disagreement between the sources is pink", () => {
    const row: AttentionCardRow = {
      ...CLEAN,
      sourceDisagreements: [
        {
          field: "players",
          values: [
            { value: ["Jackson Merril"], sources: ["bsc", "sportlots"] },
            { value: ["Jackson Merrill"], sources: ["checklist"] },
          ],
        },
      ],
    };
    expect(deriveCardAttention(row).items).toEqual([
      { level: "fix", kind: "sourcesDisagree", field: "players" },
    ]);
    expect(level(row)).toBe("fix");
  });

  test("two unsettled fields are two items, players before teams as stored", () => {
    const d = (field: "players" | "teams") => ({
      field,
      values: [
        { value: ["A"], sources: ["bsc"] },
        { value: ["B"], sources: ["checklist"] },
      ],
    });
    expect(
      deriveCardAttention({ ...CLEAN, sourceDisagreements: [d("players"), d("teams")] })
        .items,
    ).toEqual([
      { level: "fix", kind: "sourcesDisagree", field: "players" },
      { level: "fix", kind: "sourcesDisagree", field: "teams" },
    ]);
  });
});

describe("deriveCardAttention — pink: names", () => {
  test("a pending player name is pink and carries the names", () => {
    const { items } = deriveCardAttention({
      ...CLEAN,
      playerIds: [],
      pendingPlayerNames: ["Jackson Merrill"],
      listingTitle: "2024 Topps #1 Jackson Merrill",
    });
    expect(items).toEqual([
      { level: "fix", kind: "playerName", names: ["Jackson Merrill"] },
    ]);
  });

  test("a multi-player card with one name linked is still pink while another is pending", () => {
    const row: AttentionCardRow = {
      ...CLEAN,
      playerIds: ["p1"],
      pendingPlayerNames: ["Second Player"],
      listingTitle: "2024 Topps #1 Mike Trout Second Player",
    };
    expect(kinds(row)).toEqual(["playerName"]);
    expect(level(row)).toBe("fix");
  });

  test("a legacy pending player name left beside a link is pink (the old rule let it pass)", () => {
    expect(
      kinds({ ...CLEAN, playerIds: ["p1"], pendingPlayerNames: ["Doc Gooden"], listingTitle: "1986 Topps Doc Gooden" }),
    ).toContain("playerName");
  });

  test("a pending team name is pink, and is NOT also 'no team'", () => {
    const { items } = deriveCardAttention({
      ...CLEAN,
      teamOnCardIds: [],
      pendingTeamNames: ["SD Padres"],
    });
    expect(items).toEqual([{ level: "fix", kind: "teamName", names: ["SD Padres"] }]);
  });

  test("a pending team name beside a linked team is still pink (flips NEO-208)", () => {
    expect(
      kinds({ ...CLEAN, teamOnCardIds: ["t1"], pendingTeamNames: ["SD Padres"] }),
    ).toEqual(["teamName"]);
  });

  test("blank spellings are not names", () => {
    expect(
      deriveCardAttention({
        ...CLEAN,
        pendingPlayerNames: ["  ", ""],
        pendingTeamNames: [" "],
      }),
    ).toEqual({ level: "none", items: [] });
  });
});

describe("deriveCardAttention — pink: no team", () => {
  const TEAMLESS: AttentionCardRow = { playerIds: ["p1"], platformData: {} };

  test("no team, nobody has said none, no lookup owed: pink", () => {
    expect(deriveCardAttention(TEAMLESS).items).toEqual([{ level: "fix", kind: "noTeam" }]);
  });

  test("a No-team stamp answers it", () => {
    expect(level({ ...TEAMLESS, teamNoneConfirmedAt: 5 })).toBe("none");
  });

  test("a card still waiting on the team lookup is not pink for team", () => {
    const waiting: AttentionCardRow = {
      ...TEAMLESS,
      platformData: { bsc: { ref: "123" } },
    };
    expect(level(waiting)).toBe("none");
    // ...and the moment the lookup has been and gone, it is pink.
    expect(kinds({ ...waiting, teamCheckDoneAt: 9 })).toEqual(["noTeam"]);
  });

  test("an unsettled TEAMS disagreement holds the no-team stop back", () => {
    const row: AttentionCardRow = {
      ...TEAMLESS,
      sourceDisagreements: [
        {
          field: "teams",
          values: [
            { value: ["Padres"], sources: ["bsc"] },
            { value: ["Mets"], sources: ["checklist"] },
          ],
        },
      ],
    };
    expect(kinds(row)).toEqual(["sourcesDisagree"]);
  });

  test("a pending player name and no team are both asked: one tile each", () => {
    expect(kinds({ platformData: {}, pendingPlayerNames: ["X Y"] })).toEqual([
      "playerName",
      "noTeam",
    ]);
  });
});

describe("deriveCardAttention — pink: autograph", () => {
  const AU: AttentionCardRow = { ...CLEAN, attributes: ["RC", "AU"] };

  test("the AU token with no format is pink", () => {
    expect(deriveCardAttention(AU).items).toEqual([{ level: "fix", kind: "autograph" }]);
  });

  test("the set-level default 'None' is not an answer", () => {
    expect(kinds({ ...AU, features: { autographed: "None" } })).toEqual(["autograph"]);
  });

  test.each(["On Card", "Sticker/Label"])("'%s' answers it", (format) => {
    expect(level({ ...AU, features: { autographed: format } })).toBe("none");
  });

  test("a lowercase token still counts; a card without AU never asks", () => {
    expect(kinds({ ...CLEAN, attributes: ["au"] })).toEqual(["autograph"]);
    expect(level({ ...CLEAN, attributes: ["RC"] })).toBe("none");
  });
});

describe("deriveCardAttention — title boundaries", () => {
  const titleOf = (n: number) => "x".repeat(n);

  test("80 characters is fine; 81 is pink with the length", () => {
    expect(level({ ...CLEAN, listingTitle: titleOf(80) })).toBe("none");
    expect(deriveCardAttention({ ...CLEAN, listingTitle: titleOf(81) }).items).toEqual([
      { level: "fix", kind: "titleOverLimit", length: 81 },
    ]);
  });

  test("an over-limit title that is also flagged cut is pink once, not blue too", () => {
    expect(
      kinds({ ...CLEAN, listingTitle: titleOf(90), listingTitleTruncated: true }),
    ).toEqual(["titleOverLimit"]);
  });

  test("65 characters of variation is fine; 66 is blue", () => {
    expect(level({ ...CLEAN, cardVariation: "v".repeat(65) })).toBe("none");
    const { items, level: l } = deriveCardAttention({
      ...CLEAN,
      cardVariation: "v".repeat(66),
    });
    expect(l).toBe("check");
    expect(items).toEqual([{ level: "check", kind: "variationOverLimit", length: 66 }]);
  });

  test("the variation is measured trimmed", () => {
    expect(level({ ...CLEAN, cardVariation: `  ${"v".repeat(65)}  ` })).toBe("none");
  });
});

describe("deriveCardAttention — blue", () => {
  const gap = { playerId: "p1", teamId: "t1" };

  test("a career gap is blue on a single-player card whose team is still on it, read from the live gaps", () => {
    expect(deriveCardAttention(CLEAN, { careerGaps: [gap] }).items).toEqual([
      { level: "check", kind: "careerGap", playerId: "p1", teamId: "t1" },
    ]);
  });

  test("without live gaps the card raises no career gap (the derivation stays pure)", () => {
    expect(deriveCardAttention(CLEAN).items).toEqual([]);
    expect(deriveCardAttention(CLEAN, {}).items).toEqual([]);
    expect(deriveCardAttention(CLEAN, { careerGaps: [] }).items).toEqual([]);
  });

  test("a career gap is never raised on a multi-player card (nobody can say whose team it is)", () => {
    expect(level({ ...CLEAN, playerIds: ["p1", "p2"] })).toBe("none");
    expect(
      deriveCardAttention({ ...CLEAN, playerIds: ["p1", "p2"] }, { careerGaps: [gap] }).level,
    ).toBe("none");
  });

  test("a live gap for a team or player no longer on the card says nothing", () => {
    expect(deriveCardAttention({ ...CLEAN, teamOnCardIds: ["t2"] }, { careerGaps: [gap] }).level).toBe("none");
    expect(deriveCardAttention({ ...CLEAN, playerIds: ["p9"] }, { careerGaps: [gap] }).level).toBe("none");
  });

  test("a gap goes away when the live data stops reporting it: nothing is remembered", () => {
    expect(deriveCardAttention(CLEAN, { careerGaps: [gap] }).level).toBe("check");
    expect(deriveCardAttention(CLEAN, { careerGaps: [] }).level).toBe("none");
  });

  test("the gap for another team does not raise this card's own", () => {
    expect(
      deriveCardAttention(CLEAN, { careerGaps: [{ playerId: "p1", teamId: "t9" }] }).level,
    ).toBe("none");
  });

  test("a cut generated title is blue", () => {
    const row: AttentionCardRow = { ...CLEAN, listingTitleTruncated: true };
    expect(deriveCardAttention(row).items).toEqual([
      { level: "check", kind: "titleCut" },
    ]);
  });

  test("a title that fits because the set name was shortened is no blue item: the flag is not stored (Jason, 2026-11-23)", () => {
    // `assessListingTitle` builds this title from the set's box text; the row
    // is stored the way every writer stores it (`generatedTitleTruncatedFlag`).
    const after = assessListingTitle({
      cardNumber: "38",
      playerNames: ["Bo Jackson"],
      teamNames: ["Kansas City Royals"],
      year: "1991",
      manufacturer: "Upper Deck",
      setName: "Hologram Collection Extraordinaire Series Nineteen Ninety One Anniversary",
      insertName: "Dugout Collection Deluxe",
      isRookie: true,
      setShortName: "UD Holo",
    });
    expect(after.shortNameUsed).toBe(true);
    const flag = generatedTitleTruncatedFlag(after);
    const row: AttentionCardRow = {
      ...CLEAN,
      listingTitle: after.title,
      ...(flag ? { listingTitleTruncated: true } : {}),
    };
    expect(deriveCardAttention(row)).toEqual({ level: "none", items: [] });
  });

  test("a title still cut after the set name was shortened keeps its blue check", () => {
    const after = assessListingTitle({
      cardNumber: "38",
      playerNames: ["Bo Jackson"],
      teamNames: ["Kansas City Royals"],
      year: "1991",
      manufacturer: "Upper Deck",
      setName: "Hologram Collection Extraordinaire Series Nineteen Ninety One Anniversary",
      insertName: "Dugout Collection Deluxe",
      isRookie: true,
      setShortName: "Upper Deck Hologram Collection Extraordinaire Series Nineteen Ninety One",
    });
    expect(after.shortNameUsed).toBe(true);
    expect(after.tidyUp || after.dropped.length > 0).toBe(true);
    const flag = generatedTitleTruncatedFlag(after);
    expect(flag).toBe(true);
    const row: AttentionCardRow = { ...CLEAN, listingTitle: after.title, listingTitleTruncated: true };
    expect(deriveCardAttention(row).items.map((i) => i.kind)).toEqual(["titleCut"]);
  });
});

describe("deriveCardAttention — a card always has a name (Jason, 2026-11-23)", () => {
  const NAMELESS: AttentionCardRow = {
    platformData: {},
    teamOnCardIds: ["t1"],
    cardName: "Card #3",
    listingTitle: "2026 Topps Chrome #3 Baseball",
  };

  test("a card with no player and only NB's placeholder name is a pink 'needsName'", () => {
    expect(deriveCardAttention(NAMELESS)).toEqual({
      level: "fix",
      items: [{ level: "fix", kind: "needsName" }],
    });
  });

  test("an old card and a new one read the same: the row alone decides (Jason, 2026-11-23)", () => {
    // No stamp, no creation marker: a stored row with a placeholder name is asked
    // exactly as a freshly written one, and never rewritten by reading it.
    expect(level(NAMELESS)).toBe("fix");
  });

  test("a blank name is no name either", () => {
    expect(kinds({ ...NAMELESS, cardName: "  " })).toEqual(["needsName"]);
  });

  test("a card whose name is 'Checklist' or 'Team Card' has one: nothing to ask", () => {
    for (const cardName of ["Checklist", "Team Card", "Checklist 1-100"]) {
      expect(deriveCardAttention({ ...NAMELESS, cardName })).toEqual({ level: "none", items: [] });
    }
  });

  test("a card with a player is named for the player, whatever cardName holds", () => {
    expect(kinds({ ...NAMELESS, playerIds: ["p1"] })).toEqual([]);
  });

  test("a card whose player name is waiting for an answer is named by it", () => {
    expect(kinds({ ...NAMELESS, pendingPlayerNames: ["Mike Trout"] })).toEqual(["playerName"]);
  });

  test("a row that does not carry the name at all says nothing (older fixtures)", () => {
    const { cardName: _unused, ...unknown } = NAMELESS;
    expect(kinds(unknown)).toEqual([]);
  });

  test("it is pink, and the card stays in the walk until it is named", () => {
    expect(level(NAMELESS)).toBe("fix");
    expect(level({ ...NAMELESS, cardName: "Checklist" })).toBe("none");
  });

  test("it sits after the player item and before the team's", () => {
    expect(
      kinds({
        platformData: {},
        cardName: "Card #3",
        pendingTeamNames: ["Padrez"],
        sourceDisagreements: [
          {
            field: "teams",
            values: [
              { value: ["A"], sources: ["bsc"] },
              { value: ["B"], sources: ["checklist"] },
            ],
          },
        ],
      }),
    ).toEqual(["sourcesDisagree", "needsName", "teamName"]);
  });

  test("it holds a parallel build (any pink item does, NEO-661)", () => {
    expect(blocksParallelBuild(NAMELESS)).toBe(true);
  });
});

describe("deriveCardAttention — what it never says", () => {
  test("a title that names no player is not an item (the old Card titles step had no such check)", () => {
    expect(
      deriveCardAttention({
        ...CLEAN,
        listingTitle: "2024 Topps Chrome #USC118 RC Rookie",
        pendingPlayerNames: [],
      }),
    ).toEqual({ level: "none", items: [] });
  });
});

describe("deriveCardAttention — pink beats blue, and the order is the tiles'", () => {
  test("any pink item makes the level fix; blue items are still listed", () => {
    const row: AttentionCardRow = {
      ...CLEAN,
      pendingPlayerNames: ["X Y"],
      listingTitle: "2024 Topps #1 X Y",
      listingTitleTruncated: true,
    };
    expect(level(row)).toBe("fix");
    expect(kinds(row)).toEqual(["playerName", "titleCut"]);
  });

  test("items come in tile order: sources, player, career, team, autograph, title", () => {
    const row: AttentionCardRow = {
      playerIds: ["p1"],
      teamOnCardIds: ["t1"],
      platformData: {},
      attributes: ["AU"],
      listingTitle: `Player ${"x".repeat(75)}`,
      pendingPlayerNames: ["Second Player"],
      sourceDisagreements: [
        {
          field: "teams",
          values: [
            { value: ["A"], sources: ["bsc"] },
            { value: ["B"], sources: ["checklist"] },
          ],
        },
      ],
    };
    expect(
      deriveCardAttention(row, { careerGaps: [{ playerId: "p1", teamId: "t1" }] }).items.map((i) => i.kind),
    ).toEqual(["sourcesDisagree", "playerName", "careerGap", "autograph", "titleOverLimit"]);
  });
});

describe("deriveCardAttention — blue: print run off its row's (NEO-710)", () => {
  const printRunItems = (row: AttentionCardRow, rowPrintRun?: number) =>
    deriveCardAttention(row, { rowPrintRun }).items.filter((i) => i.kind === "printRun");

  test("raises nothing when the row has no default", () => {
    expect(deriveCardAttention({ ...CLEAN, printRun: 50 }).items).toEqual([]);
    expect(deriveCardAttention({ ...CLEAN, printRun: 50 }, {}).items).toEqual([]);
  });

  test("raises nothing when the runs agree", () => {
    expect(printRunItems({ ...CLEAN, printRun: 99 }, 99)).toEqual([]);
  });

  test("raises nothing for a card with no run", () => {
    expect(printRunItems({ ...CLEAN }, 99)).toEqual([]);
    expect(printRunItems({ ...CLEAN, attributes: ["RC"] }, 99)).toEqual([]);
  });

  test("raises a blue item when the card's run is not the row's", () => {
    const attention = deriveCardAttention({ ...CLEAN, printRun: 50 }, { rowPrintRun: 99 });
    expect(attention.items).toEqual([
      { level: "check", kind: "printRun", set: 99, card: [50] },
    ]);
    expect(attention.level).toBe("check");
  });

  test("a raw SN token that is not the row's run raises it, though printRun is the row's", () => {
    expect(printRunItems({ ...CLEAN, printRun: 99, attributes: ["NUM", "SN25"] }, 99)).toEqual([
      { level: "check", kind: "printRun", set: 99, card: [25] },
    ]);
  });

  test("a raw SN token alone (no stored run) raises it, and an agreeing token does not", () => {
    expect(printRunItems({ ...CLEAN, attributes: ["SN25"] }, 99)).toHaveLength(1);
    expect(printRunItems({ ...CLEAN, attributes: ["SN99"] }, 99)).toEqual([]);
  });

  test("lists each differing run once", () => {
    expect(
      printRunItems({ ...CLEAN, printRun: 50, attributes: ["SN50", "SN25"] }, 99),
    ).toEqual([{ level: "check", kind: "printRun", set: 99, card: [50, 25] }]);
  });

  test("a guest (no rowPrintRun) raises nothing whatever its run", () => {
    expect(deriveCardAttention({ ...CLEAN, printRun: 50, attributes: ["SN25"] }, { careerGaps: [] }).items).toEqual([]);
  });

  test("a pink item on the same card keeps the level fix", () => {
    const attention = deriveCardAttention(
      { ...CLEAN, printRun: 50, pendingPlayerNames: ["Mike Trout"] },
      { rowPrintRun: 99 },
    );
    expect(attention.level).toBe("fix");
    expect(attention.items.map((i) => i.kind)).toEqual(["playerName", "printRun"]);
  });

  test("sits between autograph and the title items", () => {
    const attention = deriveCardAttention(
      { ...CLEAN, attributes: ["AU"], printRun: 50, listingTitleTruncated: true },
      { rowPrintRun: 99 },
    );
    expect(attention.items.map((i) => i.kind)).toEqual(["autograph", "printRun", "titleCut"]);
  });

  test("never holds the parallel build", () => {
    const row = { ...CLEAN, printRun: 50 };
    expect(deriveCardAttention(row, { rowPrintRun: 99 }).level).toBe("check");
    expect(parallelBuildHold(row)).toBeNull();
    expect(blocksParallelBuild(row)).toBe(false);
  });
});

describe("deriveCardAttention — blue: the checklist row's Drop Team / Drop Number (NEO-711)", () => {
  const TITLE = "2024 Topps Chrome Somebody Very Long #21";
  const reason = (releasedBy: Partial<ListingTitleCutReason["releasedBy"]>): ListingTitleCutReason => ({
    title: TITLE,
    cut: { team: true, number: true },
    releasedBy: { team: false, number: false, both: false, ...releasedBy },
  });
  const cut = (r: ListingTitleCutReason | undefined, extra: Partial<AttentionCardRow> = {}): AttentionCardRow => ({
    ...CLEAN,
    listingTitle: TITLE,
    listingTitleTruncated: true,
    ...(r ? { listingTitleCutReason: r } : {}),
    ...extra,
  });
  const waits = (row: AttentionCardRow, team: boolean, number: boolean) =>
    deriveCardAttention(row, { titleDrops: { team, number } }).items.some((i) => i.kind === "titleCut");

  test("team: released by the team setting only", () => {
    const row = cut(reason({ team: true }));
    expect(waits(row, false, false)).toBe(true);
    expect(waits(row, true, false)).toBe(false);
    expect(waits(row, false, true)).toBe(true);
    expect(deriveCardAttention(row, { titleDrops: { team: true, number: false } }).level).toBe("none");
  });

  test("number: released by the number setting only", () => {
    const row = cut(reason({ number: true }));
    expect(waits(row, true, false)).toBe(true);
    expect(waits(row, false, true)).toBe(false);
  });

  test("both: released only with both settings on", () => {
    const row = cut(reason({ both: true }));
    expect(waits(row, true, false)).toBe(true);
    expect(waits(row, false, true)).toBe(true);
    expect(waits(row, true, true)).toBe(false);
  });

  test("switching the setting off brings the card back at once", () => {
    const row = cut(reason({ team: true }));
    expect(waits(row, true, false)).toBe(false);
    expect(waits(row, false, false)).toBe(true);
    expect(deriveCardAttention(row).items.map((i) => i.kind)).toEqual(["titleCut"]);
  });

  test("a stale reason (its title is not the card's) releases nothing", () => {
    const row = cut(reason({ team: true, number: true, both: true }), {
      listingTitle: "A title somebody typed #21",
    });
    expect(titleCutReasonOf(row)).toBeUndefined();
    expect(waits(row, true, true)).toBe(true);
  });

  test("no reason releases nothing", () => {
    const row = cut(undefined);
    expect(waits(row, true, true)).toBe(true);
  });

  test("a guest (no titleDrops handed over) stays blue", () => {
    const row = cut(reason({ team: true, number: true, both: true }));
    expect(deriveCardAttention(row).items.map((i) => i.kind)).toEqual(["titleCut"]);
    expect(deriveCardAttention(row, { rowPrintRun: 99 }).level).toBe("check");
  });

  test("an over-cap title stays pink whatever the settings", () => {
    const long = `Topps Chrome ${"O".repeat(70)} #21`;
    const row = cut({ ...reason({ team: true, number: true, both: true }), title: long }, { listingTitle: long });
    expect(titleCutReasonOf(row)).toBeUndefined();
    expect(deriveCardAttention(row, { titleDrops: { team: true, number: true } }).items[0]).toMatchObject({
      kind: "titleOverLimit",
    });
  });

  test("a reason without the flag is not read (the flag is the warning)", () => {
    const row = cut(reason({ team: true }), { listingTitleTruncated: undefined });
    expect(titleCutReasonOf(row)).toBeUndefined();
    expect(titleDropsRelease(row, { team: true, number: true })).toBe(false);
  });

  test("other items stay: only the cut title is released", () => {
    const row = cut(reason({ team: true }), { pendingPlayerNames: ["Somebody"] });
    const attention = deriveCardAttention(row, { titleDrops: { team: true, number: false } });
    expect(attention.items.map((i) => i.kind)).toEqual(["playerName"]);
    expect(attention.level).toBe("fix");
  });

  test("titleDropsOf reads only a stored true", () => {
    expect(titleDropsOf(undefined)).toEqual({ team: false, number: false });
    expect(titleDropsOf({ dropTeamWhenNecessary: true })).toEqual({ team: true, number: false });
    expect(titleDropsOf({ dropTeamWhenNecessary: false, dropNumberWhenNecessary: true })).toEqual({
      team: false,
      number: true,
    });
  });
});
