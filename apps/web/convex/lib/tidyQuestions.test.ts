/**
 * NEO-906 (1c) — the worklist's grouping: one question per thing asked, never per
 * card; two same-name players on different teams read as two lists; cards waiting
 * on the team lookup ask nothing; parallel holders sort first.
 */
import { describe, expect, test } from "vitest";
import type { TidyAttentionItem } from "../features/cardAttention";
import { nameKeyOf } from "./tidyOpenPass";
import {
  QUESTION_CARDS_MAX,
  answersFor,
  compareQuestionCards,
  groupQuestions,
  type GroupOptions,
  type WorklistCard,
} from "./tidyQuestions";

const options: GroupOptions = {
  sportOf: () => "sport1",
  teamLabel: (id) => `Team ${id}`,
  playerLabel: (id) => `Player ${id}`,
};

let n = 0;
function card(extra: Partial<WorklistCard> & { items: TidyAttentionItem[] }): WorklistCard {
  n += 1;
  return {
    cardId: `c${n}`,
    leafId: "leafA",
    cardNumber: String(n),
    createdAt: n,
    cardName: `Card ${n}`,
    level: extra.items.some((i) => i.level === "fix") ? "fix" : "check",
    playerIds: [],
    teamIds: [],
    awaitingTeamLookup: false,
    holdsParallels: false,
    ...extra,
  };
}
const playerName = (...names: string[]): TidyAttentionItem => ({ level: "fix", kind: "playerName", names });

describe("groupQuestions: names group set-wide", () => {
  test("one printed name on 40 cards in two leaves is ONE question; spellings that match once cleansed join it", () => {
    const cards = [
      ...Array.from({ length: 30 }, () => card({ items: [playerName("Bo Jackson")] })),
      ...Array.from({ length: 10 }, () => card({ leafId: "leafB", items: [playerName("BO  jackson ")] })),
    ];
    const questions = groupQuestions(cards, options);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({
      key: `${nameKeyOf("player", "Bo Jackson")}|sport1`,
      kind: "playerName",
      level: "fix",
      printed: "Bo Jackson",
      sportId: "sport1",
      cardCount: 40,
      cardsMore: 0,
    });
    expect(questions[0].cards.map((c) => c.leafId)).toContain("leafB");
  });

  test("a player name and a team name of one spelling are two questions", () => {
    const questions = groupQuestions(
      [card({ items: [playerName("Dallas"), { level: "fix", kind: "teamName", names: ["Dallas"] }] })],
      options,
    );
    expect(questions.map((q) => q.key).sort()).toEqual([`${nameKeyOf("player", "Dallas")}|sport1`, `${nameKeyOf("team", "Dallas")}|sport1`]);
  });

  test("two same-name players on different teams: each card carries its teams, the lists are apart, teamsDiffer", () => {
    const cards = [
      card({ teamIds: ["padres"], items: [playerName("Bo Jackson")] }),
      card({ teamIds: ["mets"], items: [playerName("Bo Jackson")] }),
      card({ teamIds: ["padres"], items: [playerName("Bo Jackson")] }),
    ];
    const [q] = groupQuestions(cards, options);
    expect(q.teamsDiffer).toBe(true);
    expect(q.cards.map((c) => c.teams.map((t) => t.teamId))).toEqual([["padres"], ["padres"], ["mets"]]);
    expect(q.cards[0].teams).toEqual([{ teamId: "padres", name: "Team padres" }]);
  });

  test("the same teams on every card: teamsDiffer is false", () => {
    const [q] = groupQuestions(
      [
        card({ teamIds: ["padres"], items: [playerName("Tony Gwynn")] }),
        card({ teamIds: ["padres"], items: [playerName("Tony Gwynn")] }),
      ],
      options,
    );
    expect(q.teamsDiffer).toBe(false);
  });

  test("the sport a name is asked in comes from the leaf (the facts', else the set's)", () => {
    const questions = groupQuestions(
      [
        card({ leafId: "leafA", items: [playerName("Tony Gwynn")] }),
        card({ leafId: "leafB", items: [playerName("Tony Gwynn")] }),
      ],
      { ...options, sportOf: (leafId) => (leafId === "leafA" ? "baseball" : "football") },
    );
    expect(questions.map((q) => q.key).sort()).toEqual([
      `${nameKeyOf("player", "Tony Gwynn")}|baseball`,
      `${nameKeyOf("player", "Tony Gwynn")}|football`,
    ]);
  });

  test("a question lists 200 cards and says how many more", () => {
    const cards = Array.from({ length: QUESTION_CARDS_MAX + 7 }, () => card({ items: [playerName("Name")] }));
    const [q] = groupQuestions(cards, options);
    expect(q.cards).toHaveLength(QUESTION_CARDS_MAX);
    expect(q.cardCount).toBe(QUESTION_CARDS_MAX + 7);
    expect(q.cardsMore).toBe(7);
  });
});

describe("groupQuestions: the other scopes", () => {
  test("noTeam groups by leaf and team line: the same players share one question, a claim or a leaf splits it", () => {
    const noTeam: TidyAttentionItem = { level: "fix", kind: "noTeam" };
    const questions = groupQuestions(
      [
        card({ playerIds: ["p1"], items: [noTeam] }),
        card({ playerIds: ["p1"], items: [noTeam] }),
        card({ playerIds: ["p1"], bscTeamName: "Mystery", items: [noTeam] }),
        card({ playerIds: ["p1"], leafId: "leafB", items: [noTeam] }),
        card({ playerIds: ["p2", "p1"], items: [noTeam] }),
        card({ playerIds: ["p1", "p2"], items: [noTeam] }),
      ],
      options,
    );
    expect(questions.map((q) => q.cardCount)).toEqual([2, 1, 1, 2]);
    expect(new Set(questions.map((q) => q.key)).size).toBe(4);
    expect(questions.every((q) => q.kind === "noTeam")).toBe(true);
  });

  test("noTeam is shared only by cards Apply to all reaches: a no-players card or a card with a name waiting asks on its own", () => {
    const noTeam: TidyAttentionItem = { level: "fix", kind: "noTeam" };
    const questions = groupQuestions(
      [
        card({ playerIds: ["p1"], items: [noTeam] }),
        card({ playerIds: ["p1"], items: [noTeam] }),
        // Nobody on the line: never applied to, so one question each.
        card({ items: [noTeam] }),
        card({ items: [noTeam] }),
        // A player name still waiting: `isTeamlessOnLine` refuses it, so it stands alone.
        card({ playerIds: ["p1"], pendingPlayerNames: ["Somebody"], items: [playerName("Somebody"), noTeam] }),
        card({ playerIds: ["p1"], pendingPlayerNames: ["Somebody"], items: [playerName("Somebody"), noTeam] }),
      ],
      options,
    );
    const teamQuestions = questions.filter((q) => q.kind === "noTeam");
    expect(teamQuestions.map((q) => q.cardCount)).toEqual([2, 1, 1, 1, 1]);
    expect(new Set(teamQuestions.map((q) => q.key)).size).toBe(5);
    expect(teamQuestions.filter((q) => q.key.startsWith("noTeam|leafA|players:")).length).toBe(1);
  });

  test("one autograph question per row, however many cards carry the token", () => {
    const au: TidyAttentionItem = { level: "fix", kind: "autograph" };
    const questions = groupQuestions(
      [
        ...Array.from({ length: 12 }, () => card({ items: [au] })),
        ...Array.from({ length: 3 }, () => card({ leafId: "leafB", items: [au] })),
      ],
      options,
    );
    expect(questions.map((q) => [q.key, q.cardCount])).toEqual([
      ["autograph|leafA", 12],
      ["autograph|leafB", 3],
    ]);
    expect(questions[0].leafId).toBe("leafA");
  });

  test("print run and title cut are one per leaf; each card keeps its own print runs", () => {
    const questions = groupQuestions(
      [
        card({ items: [{ level: "check", kind: "printRun", set: 99, card: [25] }, { level: "check", kind: "titleCut" }] }),
        card({ items: [{ level: "check", kind: "printRun", set: 99, card: [10] }] }),
      ],
      options,
    );
    const printRun = questions.find((q) => q.kind === "printRun")!;
    expect(printRun.level).toBe("check");
    expect(printRun.cards.map((c) => c.detail)).toEqual([
      { set: 99, card: [25] },
      { set: 99, card: [10] },
    ]);
    expect(questions.find((q) => q.kind === "titleCut")?.cardCount).toBe(1);
  });

  test("title over the limit, caption, variation and needsName are per card", () => {
    const questions = groupQuestions(
      [
        card({
          listingTitle: "x".repeat(90),
          items: [{ level: "fix", kind: "titleOverLimit", length: 90 }, { level: "fix", kind: "needsName" }],
        }),
        card({ items: [{ level: "check", kind: "variationOverLimit", length: 70 }] }),
      ],
      options,
    );
    expect(questions.map((q) => q.kind).sort()).toEqual(["needsName", "titleOverLimit", "variationOverLimit"]);
    const title = questions.find((q) => q.kind === "titleOverLimit")!;
    expect(title.cards[0].detail).toMatchObject({ length: 90, max: 80 });
    expect(title.level).toBe("fix");
  });

  test("a career gap is blue, per card and team, naming the player and team", () => {
    const [q] = groupQuestions(
      [card({ playerIds: ["p9"], teamIds: ["t1"], items: [{ level: "check", kind: "careerGap", playerId: "p9", teamId: "t1" }] })],
      options,
    );
    expect(q.level).toBe("check");
    expect(q.kind).toBe("careerGap");
    expect(q.cards[0].detail).toEqual({ playerId: "p9", playerName: "Player p9", teamId: "t1", teamName: "Team t1" });
  });

  test("a kind this module has never heard of is asked per card, never dropped", () => {
    const odd = { level: "check", kind: "somethingNew" } as unknown as TidyAttentionItem;
    const questions = groupQuestions([card({ items: [odd] }), card({ items: [odd] })], options);
    expect(questions).toHaveLength(2);
    expect(questions[0].kind).toBe("somethingNew");
    expect(answersFor("somethingNew")).toEqual([]);
  });
});

describe("groupQuestions: waiting cards and order", () => {
  test("a card waiting on the team lookup asks nothing", () => {
    const questions = groupQuestions(
      [
        card({ awaitingTeamLookup: true, items: [playerName("Waiting Name")] }),
        card({ items: [playerName("Asked Name")] }),
      ],
      options,
    );
    expect(questions.map((q) => q.printed)).toEqual(["Asked Name"]);
  });

  test("questions on cards holding parallels sort first, then pink before blue, otherwise in first-asked order", () => {
    const questions = groupQuestions(
      [
        card({ items: [{ level: "check", kind: "variationOverLimit", length: 70 }] }),
        card({ items: [playerName("Second")] }),
        card({ items: [playerName("Third")], holdsParallels: true }),
        card({ items: [playerName("First")] }),
      ],
      options,
    );
    expect(questions.map((q) => q.printed ?? q.kind)).toEqual(["Third", "Second", "First", "variationOverLimit"]);
    expect(questions[0].holdsParallels).toBe(true);
  });
});

describe("groupQuestions: an unknown tag is one question across the call", () => {
  const tag = (...tokens: string[]): TidyAttentionItem => ({ level: "check", kind: "unknownTag", tokens });

  test("one token on 3 cards in 2 leaves is ONE question, spellings joined by the tag normalizer", () => {
    const questions = groupQuestions(
      [
        card({ items: [tag("Foo")] }),
        card({ items: [tag(" foo ")] }),
        card({ leafId: "leafB", items: [tag("FOO")] }),
      ],
      options,
    );
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({
      key: "unknownTag|FOO",
      kind: "unknownTag",
      level: "check",
      printed: "Foo",
      cardCount: 3,
      cardsMore: 0,
    });
    expect(questions[0].cards.map((c) => c.leafId)).toEqual(["leafA", "leafA", "leafB"]);
  });

  test("two tokens on one card are two questions, and the card is on both", () => {
    const one = card({ items: [tag("Foo", "Bar")] });
    const questions = groupQuestions([one, card({ items: [tag("Bar")] })], options);
    expect(questions.map((q) => [q.key, q.cardCount])).toEqual([
      ["unknownTag|FOO", 1],
      ["unknownTag|BAR", 2],
    ]);
    expect(questions[0].cards[0].cardId).toBe(one.cardId);
  });

  test("lists at most QUESTION_CARDS_MAX cards and counts the rest", () => {
    const cards = Array.from({ length: QUESTION_CARDS_MAX + 5 }, () => card({ items: [tag("Foo")] }));
    const [q] = groupQuestions(cards, options);
    expect(q.cards).toHaveLength(QUESTION_CARDS_MAX);
    expect(q).toMatchObject({ cardCount: QUESTION_CARDS_MAX + 5, cardsMore: 5 });
  });
});

describe("answersFor", () => {
  test("describes what PR 2 accepts for each kind, and never Drop Team, Drop Number or createTeam", () => {
    expect(answersFor("playerName").map((a) => a.kind)).toEqual(["linkPlayer", "createPlayer", "notEntity", "editNames"]);
    expect(answersFor("teamName").map((a) => a.kind)).toEqual(["linkTeam", "noTeam", "notEntity"]);
    expect(answersFor("noTeam").map((a) => a.kind)).toEqual(["setTeams", "noTeam"]);
    expect(answersFor("careerGap").map((a) => a.kind)).toEqual(["addStint", "addToCareer", "relink"]);
    expect(answersFor("titleCut").map((a) => a.kind)).toEqual(["setNameInTitles"]);
    const all = [
      "playerName", "teamName", "noTeam", "sourcesDisagree", "needsName", "autograph", "titleOverLimit",
      "captionOverLimit", "careerGap", "titleCut", "variationOverLimit", "printRun", "unknownTag",
    ].flatMap((k) => answersFor(k).map((a) => a.kind));
    expect(all.join(" ")).not.toMatch(/drop|createTeam/i);
    // NEO-1100: the search comes first, and the fallback is named as one.
    const autograph = answersFor("autograph")[0].note;
    expect(autograph).toMatch(/find it first/);
    expect(autograph).toMatch(/Sticker\/Label only when a source shows the card is signed and a real search finds nothing/);
    expect(autograph).toMatch(/say in your report that it was a fallback/);
    expect(autograph).toMatch(/never scope row when the row mixes formats or holds any card no source shows is signed/);
    for (const kind of ["titleOverLimit", "titleCut"]) {
      const setName = answersFor(kind).find((a) => a.kind === "setNameInTitles")!;
      expect(setName.note, kind).toMatch(/rebuilds every title in the row, hand-typed ones included/);
    }
  });

  test("every answer takes cardIds, and the fields match what production takes", () => {
    const kinds = [
      "playerName", "teamName", "noTeam", "sourcesDisagree", "needsName", "autograph", "titleOverLimit",
      "captionOverLimit", "careerGap", "titleCut", "variationOverLimit", "printRun", "unknownTag",
    ];
    for (const k of kinds) for (const a of answersFor(k)) expect(a.takes).toContain("cardIds");
    const take = (k: string, kind: string) => answersFor(k).find((a) => a.kind === kind)!.takes;
    expect(take("playerName", "createPlayer")).not.toContain("name?");
    expect(take("playerName", "createPlayer")).toEqual(
      expect.arrayContaining(["oneNamePlayer?", "excludedCareerTeamNames?", "stints?"]),
    );
    // production's create call never sends addSetSport; the link answer keeps it
    expect(take("playerName", "createPlayer")).not.toContain("addSetSport?");
    expect(take("playerName", "linkPlayer")).toContain("addSetSport?");
    expect(take("sourcesDisagree", "pickSource")).toEqual(["cardId", "field", "value", "cardIds"]);
    expect(take("titleOverLimit", "setNameInTitles")).toEqual(["leafId", "cardId", "listingShortName", "cardIds"]);
    expect(take("careerGap", "addToCareer")).toEqual(["cardId", "playerId", "teamId", "cardIds"]);
    expect(take("printRun", "usePrintRun")).toEqual(["cardIds"]);
  });

  test("an unknown tag is answered with one save: the token, and a chip and/or a name (NEO-915)", () => {
    expect(answersFor("unknownTag")).toEqual([
      {
        kind: "tag",
        takes: ["token", "chip?", "name?", "cardId?", "cardIds"],
        note: "chip is 1 to 4 characters; with neither chip nor name the tag is left out of listings",
      },
    ]);
  });
});

describe("compareQuestionCards: cards that share a number", () => {
  test("come as they were made, whatever their ids say", () => {
    const older = { cardNumber: "5", createdAt: 1, cardId: "z" };
    const newer = { cardNumber: "5", createdAt: 2, cardId: "a" };
    expect([newer, older].sort(compareQuestionCards)).toEqual([older, newer]);
    // The number still comes first.
    expect([{ ...older, cardNumber: "6" }, newer].sort(compareQuestionCards)[0]).toBe(newer);
  });

  test("a grouping keeps the place of the first card that asks, with its creation time", () => {
    const [q] = groupQuestions(
      [card({ cardId: "z", createdAt: 7, items: [playerName("Ty Cobb")] })],
      options,
    );
    expect(q.first).toMatchObject({ cardId: "z", createdAt: 7 });
  });
});
