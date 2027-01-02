/**
 * NEO-312 — `linkCardsToSide`: which of the PARALLEL's fetched cards is each
 * of the INSERT's NB cards, on one marketplace side.
 *
 * Pure function, no database — plain unit tests over small fixtures, in the
 * style of `bscFacets.test.ts` / `marketplaceResolvability.test.ts`.
 */

import { describe, expect, test } from "vitest";
import fixtureJson from "./__fixtures__/parallel-number-endings.json";
import {
  cardKey as cardKeyWith,
  linkCardsToSide as linkCardsToSideWith,
  type FetchedParallelCard,
  type LinkableNbCard,
  type LinkOptions,
} from "./parallelCardLink";
import { STARTING_NAME_TAGS } from "../../lib/cards/staff-code-tokens";
import { preferCardNumber } from "../../lib/cards/card-number";

/**
 * NEO-915: the staff codes in force are a required option; these tests link with
 * the starting codes unless one says so.
 */
const linkCardsToSide = (
  nbCards: readonly LinkableNbCard[],
  fetchedCards: readonly FetchedParallelCard[],
  prefixes: { nb?: string; fetched?: string } = {},
  options: Partial<LinkOptions> = {},
) => linkCardsToSideWith(nbCards, fetchedCards, prefixes, { nameTags: STARTING_NAME_TAGS, ...options });
const cardKey = (card: Omit<LinkableNbCard, "id">, nameTags: ReadonlySet<string> = STARTING_NAME_TAGS) =>
  cardKeyWith(card, nameTags);

/** An NB card, with sensible defaults so a test states only what it means. */
function nb(opts: Partial<LinkableNbCard> & { id: string }): LinkableNbCard {
  return {
    cardNumber: "1",
    cardName: "Some Player",
    namesOnCard: ["Some Player"],
    isTeamCard: false,
    isVariation: false,
    ...opts,
  };
}

/** A fetched parallel card, with sensible defaults. */
function fetched(opts: Partial<FetchedParallelCard> & { ref: string }): FetchedParallelCard {
  return {
    cardNumber: "1",
    cardName: "Some Player",
    players: ["Some Player"],
    ...opts,
  };
}

describe("linkCardsToSide — the number key", () => {
  test("an exact number + name match links", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "10", cardName: "Ken Griffey" })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "10", cardName: "Ken Griffey" })];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "key" });
    expect(result.linked).toBe(1);
    expect(result.ambiguous).toBe(0);
    expect(result.none).toBe(0);
  });

  test("a prefix on one side only still matches once stripped", () => {
    // The insert's chain carries `RC-`, the parallel's fetch does not.
    const nbCards = [nb({ id: "n1", cardNumber: "RC-10", cardName: "Ken Griffey" })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "10", cardName: "Ken Griffey" })];
    const result = linkCardsToSide(nbCards, parallelCards, { nb: "RC-" });
    expect(result.outcomes.get("n1")?.kind).toBe("linked");
  });

  test("prefixes stripped on both sides independently", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "RC-10", cardName: "Ken Griffey" })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "GOLD-10", cardName: "Ken Griffey" })];
    const result = linkCardsToSide(nbCards, parallelCards, { nb: "RC-", fetched: "GOLD-" });
    expect(result.outcomes.get("n1")?.kind).toBe("linked");
  });

  test("a bare number and a prefixed one, neither prefix declared, pair when the player matches (Jason, 2026-11-24)", () => {
    // Was "never matches": a number that differs only in its prefix is the
    // same card of a parallel (NEO-616). Jason, 2026-11-24: "if just the prefix
    // varies then it is still a prallel and should keep its proper number".
    const nbCards = [nb({ id: "n1", cardNumber: "RC-10", cardName: "Ken Griffey" })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "10", cardName: "Ken Griffey" })];
    const result = linkCardsToSide(nbCards, parallelCards); // no prefixes given
    expect(result.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "prefix" });
  });

  test("a bare number and a prefixed one never pair when the player differs", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "RC-10", cardName: "Ken Griffey", namesOnCard: ["Ken Griffey"] })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "10", cardName: "Someone Else", players: ["Someone Else"] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "none" });
  });

  test("a variation's stem matches the other side's bare number — variations only", () => {
    const nbCards = [
      nb({
        id: "n1",
        cardNumber: "11b",
        cardName: "Ken Griffey",
        isVariation: true,
        cardVariation: "Action",
      }),
    ];
    const parallelCards = [
      fetched({
        ref: "p1",
        cardNumber: "11",
        cardName: "Ken Griffey",
        isVariation: true,
        cardVariation: "Action",
      }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")?.kind).toBe("linked");
  });

  test("stem matching never applies to a non-variation card", () => {
    // "11" on the NB side is NOT a variation; a fetched "11b" that is a
    // variation must not fall back to a stem match for it.
    const nbCards = [nb({ id: "n1", cardNumber: "11", cardName: "Ken Griffey" })];
    const parallelCards = [
      fetched({
        ref: "p1",
        cardNumber: "11b",
        cardName: "Ken Griffey",
        isVariation: true,
        cardVariation: "Action",
      }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "none" });
  });

  test("a later number tier never widens an earlier one that already found candidates", () => {
    // Two fetched rows share the exact number; a stripped/stem tier that would
    // otherwise find only one must not be consulted once the exact tier has
    // already produced (ambiguous) candidates.
    const nbCards = [nb({ id: "n1", cardNumber: "10", cardName: "Someone Else" })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "10", cardName: "Someone Else" }),
      fetched({ ref: "p2", cardNumber: "10", cardName: "Someone Else" }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "ambiguous" });
  });
});

describe("linkCardsToSide — who is on the card", () => {
  test("pendingPlayerNames count as names on the card", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "5", cardName: "Rookie Card", namesOnCard: ["Some Rookie"] }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "5", cardName: "Some Rookie", players: ["Some Rookie"] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")?.kind).toBe("linked");
  });

  test("a card with no fetched players falls back to the fetched cardName", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "5", cardName: "Ken Griffey", namesOnCard: ["Ken Griffey"] }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "5", cardName: "Ken Griffey", players: [] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")?.kind).toBe("linked");
  });

  test("a team card matches on number alone, ignoring name", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "7", cardName: "Yankees Team Card", namesOnCard: [], isTeamCard: true }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "7", cardName: "New York Yankees", players: [] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")?.kind).toBe("linked");
  });

  test("mismatched names on an otherwise-matching number leave the card unlinked", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "5", namesOnCard: ["Ken Griffey"] })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "5", cardName: "Someone Else", players: ["Someone Else"] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(result.none).toBe(1);
  });
});

describe("linkCardsToSide — several variations of one card, by variation name", () => {
  test("the variation's own name narrows several same-number candidates to one", () => {
    const nbCards = [
      nb({
        id: "n1",
        cardNumber: "11",
        cardName: "Ken Griffey",
        isVariation: true,
        cardVariation: "Team Color",
      }),
    ];
    const parallelCards = [
      fetched({
        ref: "p-action",
        cardNumber: "11",
        cardName: "Ken Griffey",
        isVariation: true,
        cardVariation: "Action",
      }),
      fetched({
        ref: "p-color",
        cardNumber: "11",
        cardName: "Ken Griffey",
        isVariation: true,
        cardVariation: "Team Color",
      }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({
      kind: "linked",
      card: parallelCards[1],
      via: "key",
    });
  });

  test("when the variation name still leaves more than one, the card is ambiguous", () => {
    const nbCards = [
      nb({
        id: "n1",
        cardNumber: "11",
        cardName: "Ken Griffey",
        isVariation: true,
        cardVariation: "Action",
      }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "11", cardName: "Ken Griffey", isVariation: true, cardVariation: "Action" }),
      fetched({ ref: "p2", cardNumber: "11", cardName: "Ken Griffey", isVariation: true, cardVariation: "Action" }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "ambiguous" });
  });
});

describe("linkCardsToSide — the several-variations tie-break reads names by their words (NEO-1107)", () => {
  test("\"Image Var.\" narrows two same-number variations to \"Image Variation\"", () => {
    const card = nb({ id: "n1", cardNumber: "38b", isVariation: true, cardVariation: "Image Var." });
    const rows = [
      // The blank name blocks neither, so both are candidates until the name narrows them.
      fetched({ ref: "p1", cardNumber: "38b", isVariation: true }),
      fetched({ ref: "p2", cardNumber: "38b", isVariation: true, cardVariation: "Image Variation" }),
    ];
    const result = linkCardsToSide([card], rows);
    expect(result.outcomes.get("n1")).toEqual({ kind: "linked", card: rows[1], via: "key" });
  });
});

describe("linkCardsToSide — the spelling fallback (number + shared surname)", () => {
  test("a differently-spelled name still links by number when a surname agrees", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "5", cardName: "Jose Ramirez Jr.", namesOnCard: ["Jose Ramirez Jr."] }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "5", cardName: "José Ramírez", players: ["José Ramírez"] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "number" });
  });

  test("a different player on the same number is never linked by the spelling fallback", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "5", cardName: "Ken Griffey", namesOnCard: ["Ken Griffey"] }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "5", cardName: "Someone Else", players: ["Someone Else"] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "none" });
  });

  test("the fallback never fires when the full key already found a candidate elsewhere", () => {
    // n1's full key is ambiguous (ties with n2); the number fallback must not
    // rescue it even though a surname would otherwise agree.
    const nbCards = [
      nb({ id: "n1", cardNumber: "5", cardName: "Ken Griffey", namesOnCard: ["Ken Griffey"] }),
      nb({ id: "n2", cardNumber: "5", cardName: "Ken Griffey Jr.", namesOnCard: ["Ken Griffey Jr."] }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "5", cardName: "Ken Griffey", players: ["Ken Griffey"] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    // n1 matches exactly by key (Ken Griffey == Ken Griffey) — fine, it links.
    // n2 has no full-key candidate, but the ref is already claimed via n1's
    // full key, so the fallback must not also propose it for n2.
    expect(result.outcomes.get("n1")?.kind).toBe("linked");
    expect(result.outcomes.get("n2")).toEqual({ kind: "none" });
  });
});

describe("linkCardsToSide — the earlier-link tiebreak", () => {
  test("an ambiguous card resolves to the ref its earlier link already held", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "10", namesOnCard: [], cardName: "Team Card", isTeamCard: true }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "10", cardName: "A" }),
      fetched({ ref: "p2", cardNumber: "10", cardName: "B" }),
    ];
    const earlierRefsByKey = new Map([
      [
        "10\u0000#team\u00000",
        new Set(["p2"]),
      ],
    ]);
    const result = linkCardsToSide(nbCards, parallelCards, {}, { earlierRefsByKey });
    expect(result.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[1], via: "earlierLink" });
  });

  test("two cards whose earlier links both point at the same ref both stay ambiguous", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "10", namesOnCard: [], cardName: "Team Card", isTeamCard: true }),
      nb({ id: "n2", cardNumber: "10", namesOnCard: [], cardName: "Team Card 2", isTeamCard: true }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "10", cardName: "A" }),
      fetched({ ref: "p2", cardNumber: "10", cardName: "B" }),
    ];
    // Both n1 and n2 key the same (identical isTeamCard cardKey), so both
    // propose the same earlier ref p2 — the proposal is refused for both.
    const earlierRefsByKey = new Map([["10\u0000#team\u00000", new Set(["p2"])]]);
    const result = linkCardsToSide(nbCards, parallelCards, {}, { earlierRefsByKey });
    expect(result.outcomes.get("n1")).toEqual({ kind: "ambiguous" });
    expect(result.outcomes.get("n2")).toEqual({ kind: "ambiguous" });
  });
});

describe("linkCardsToSide — unclaimed", () => {
  test("a fetched card no NB card ever proposed for is unclaimed", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "1", cardName: "A", namesOnCard: ["A"] })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "1", cardName: "A", players: ["A"] }),
      fetched({ ref: "p2", cardNumber: "2", cardName: "B", players: ["B"] }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.unclaimed).toEqual([parallelCards[1]]);
  });

  test("a fetched card that was a candidate but lost the guard is not unclaimed", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "10", namesOnCard: [], cardName: "Team Card", isTeamCard: true })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "10", cardName: "A" }),
      fetched({ ref: "p2", cardNumber: "10", cardName: "B" }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "ambiguous" });
    expect(result.unclaimed).toEqual([]);
  });
});

describe("linkCardsToSide — the guard (invariant 7)", () => {
  test("two candidates for one card leaves it ambiguous, not a guess", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "10", namesOnCard: [], cardName: "Team Card", isTeamCard: true })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "10", cardName: "A" }),
      fetched({ ref: "p2", cardNumber: "10", cardName: "B" }),
    ];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "ambiguous" });
    expect(result.ambiguous).toBe(1);
  });

  test("one fetched card two NB cards both want is claimed by neither", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "10", namesOnCard: [], cardName: "Team Card", isTeamCard: true }),
      nb({ id: "n2", cardNumber: "10", namesOnCard: [], cardName: "Team Card 2", isTeamCard: true }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "10", cardName: "Whatever" })];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "ambiguous" });
    expect(result.outcomes.get("n2")).toEqual({ kind: "ambiguous" });
    expect(result.ambiguous).toBe(2);
    expect(result.linked).toBe(0);
  });

  test("no candidate at all counts the card as none, not ambiguous", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "99", namesOnCard: ["Nobody Fetched"] })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "10", cardName: "Someone" })];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect(result.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(result.none).toBe(1);
    expect(result.ambiguous).toBe(0);
  });

  test("results carry one entry per NB card, in input order, for a mixed batch", () => {
    const nbCards = [
      nb({ id: "linked", cardNumber: "1", cardName: "A", namesOnCard: ["A"] }),
      nb({ id: "none", cardNumber: "2", cardName: "B", namesOnCard: ["B"] }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "1", cardName: "A", players: ["A"] })];
    const result = linkCardsToSide(nbCards, parallelCards);
    expect([...result.outcomes.keys()]).toEqual(["linked", "none"]);
    expect(result.linked).toBe(1);
    expect(result.none).toBe(1);
  });
});

describe("linkCardsToSide — numbers read as printed (NEO-489)", () => {
  const who = (name: string) => ({ cardName: name, namesOnCard: [name] });
  const theirs = (name: string) => ({ cardName: name, players: [name] });

  test("1a and 1A on both sides each link to their own exact card", () => {
    const nbCards = [
      nb({ id: "lo", cardNumber: "1a", ...who("Low Player") }),
      nb({ id: "up", cardNumber: "1A", ...who("Up Player") }),
    ];
    const parallelCards = [
      fetched({ ref: "pLo", cardNumber: "1a", ...theirs("Low Player") }),
      fetched({ ref: "pUp", cardNumber: "1A", ...theirs("Up Player") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("lo")).toMatchObject({ kind: "linked", card: parallelCards[0] });
    expect(r.outcomes.get("up")).toMatchObject({ kind: "linked", card: parallelCards[1] });
  });

  test("with a case-only twin on the NB side, 1A links to 1A and 1a is left unlinked, not folded onto 1A", () => {
    const nbCards = [nb({ id: "up", cardNumber: "1A" }), nb({ id: "lo", cardNumber: "1a" })];
    const parallelCards = [fetched({ ref: "pUp", cardNumber: "1A" })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("up")).toMatchObject({ kind: "linked", card: parallelCards[0] });
    expect(r.outcomes.get("lo")).toEqual({ kind: "none" });
  });

  test("with a case-only twin on the fetched side, a differently-cased NB number does not fold onto either", () => {
    const nbCards = [nb({ id: "n", cardNumber: "x1a" })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "X1A" }),
      fetched({ ref: "p2", cardNumber: "X1a" }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n")).toEqual({ kind: "none" });
  });

  test("a twin also blocks the variation stem tier for that number", () => {
    const nbCards = [
      nb({ id: "a", cardNumber: "11B", isVariation: true }),
      nb({ id: "b", cardNumber: "11b", isVariation: true }),
    ];
    const parallelCards = [fetched({ ref: "p", cardNumber: "11" })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("a")).toEqual({ kind: "none" });
    expect(r.outcomes.get("b")).toEqual({ kind: "none" });
  });

  test("with no twin, a case-only difference still links through the folded tier", () => {
    const nbCards = [nb({ id: "n", cardNumber: "ppr-dla" })];
    const parallelCards = [fetched({ ref: "p", cardNumber: "PPR-DLA" })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n")).toMatchObject({ kind: "linked", card: parallelCards[0] });
  });

  test("a prefix strip keeps case: RC-10a links to 10a before any folding", () => {
    const nbCards = [nb({ id: "n", cardNumber: "RC-10a" })];
    const parallelCards = [fetched({ ref: "p", cardNumber: "10a" })];
    const r = linkCardsToSide(nbCards, parallelCards, { nb: "RC-" });
    expect(r.outcomes.get("n")).toMatchObject({ kind: "linked", card: parallelCards[0] });
  });

  test("cardKey keeps number case: 1a and 1A are different keys, spacing is still trimmed", () => {
    const base = { cardName: "P", namesOnCard: ["P"], isTeamCard: false, isVariation: false };
    expect(cardKey({ ...base, cardNumber: "1a" })).not.toBe(cardKey({ ...base, cardNumber: "1A" }));
    expect(cardKey({ ...base, cardNumber: " 1a " })).toBe(cardKey({ ...base, cardNumber: "1a" }));
  });
});

describe("linkCardsToSide — a number that differs only in its prefix (NEO-616)", () => {
  // Jason, 2026-11-24: "this should have nothing to do with mini, sometimes
  // parallels just have a different prefix. ... If the remainder of the number
  // & player don't match the base then it is a seperate insert not a parallel,
  // but if just the prefix varies then it is still a prallel and should keep
  // its proper number not reuse the base".
  const who = (name: string) => ({ cardName: name, namesOnCard: [name] });
  const theirs = (name: string) => ({ cardName: name, players: [name] });

  test("89B-1 pairs with 89M-1, and carries via prefix", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "89B-1", ...who("Joe Montana") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "89M-1", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "prefix" });
    expect(r.linked).toBe(1);
    expect(r.unclaimed).toEqual([]);
  });

  test("12 pairs with T88-12", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "12", ...who("Joe Montana") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "T88-12", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "prefix" });
  });

  test("the same prefix difference with a different player is a separate card: none", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "89B-1", ...who("Joe Montana") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "89M-1", ...theirs("Jerry Rice") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
  });

  test("a multi-player card needs every name to agree", () => {
    const nbCards = [
      nb({
        id: "n1",
        cardNumber: "89B-1",
        cardName: "Joe Montana / Jerry Rice",
        namesOnCard: ["Joe Montana", "Jerry Rice"],
      }),
    ];
    const both = [
      fetched({
        ref: "both",
        cardNumber: "89M-1",
        cardName: "Joe Montana / Jerry Rice",
        players: ["Jerry Rice", "Joe Montana"],
      }),
    ];
    expect(linkCardsToSide(nbCards, both).outcomes.get("n1")).toMatchObject({
      kind: "linked",
      via: "prefix",
    });
    const one = [
      fetched({ ref: "one", cardNumber: "89M-1", cardName: "Joe Montana", players: ["Joe Montana"] }),
    ];
    expect(linkCardsToSide(nbCards, one).outcomes.get("n1")).toEqual({ kind: "none" });
  });

  test("a different remainder (89M-2 against 89B-1) never pairs", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "89B-1", ...who("Joe Montana") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "89M-2", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(r.unclaimed).toEqual(parallelCards);
  });

  test("two fetched candidates for one card is a tie: none, never the first", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "89B-1", ...who("Joe Montana") })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "89M-1", ...theirs("Joe Montana") }),
      fetched({ ref: "p2", cardNumber: "89X-1", ...theirs("Joe Montana") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
  });

  test("two NB cards that want one fetched card is a tie: neither links", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "89B-1", ...who("Joe Montana") }),
      nb({ id: "n2", cardNumber: "89C-1", ...who("Joe Montana") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "89M-1", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(r.outcomes.get("n2")).toEqual({ kind: "none" });
  });

  test("a fetched card another card's full key already wants is not reused", () => {
    // n1 links to 89M-1 by its exact number; n2 (89B-1, same player) would
    // pair to the same card by prefix, but it is taken.
    const nbCards = [
      nb({ id: "n1", cardNumber: "89M-1", ...who("Joe Montana") }),
      nb({ id: "n2", cardNumber: "89B-1", ...who("Joe Montana") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "89M-1", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "key" });
    expect(r.outcomes.get("n2")).toEqual({ kind: "none" });
  });

  test("a case-only twin is never paired onto its claimed twin", () => {
    // x-1A links to X-1A (case-folded tier is blocked by the twin, so exact);
    // y-1a differs from it by prefix AND case of the remainder: not the same
    // number, so it stays unlinked.
    const nbCards = [
      nb({ id: "up", cardNumber: "x-1A", ...who("Joe Montana") }),
      nb({ id: "lo", cardNumber: "y-1a", ...who("Joe Montana") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "x-1A", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("up")).toMatchObject({ kind: "linked", via: "key" });
    expect(r.outcomes.get("lo")).toEqual({ kind: "none" });
  });

  test("1a and 1A under a new prefix each pair with their own spelling only", () => {
    const nbCards = [
      nb({ id: "lo", cardNumber: "89B-1a", ...who("Joe Montana") }),
      nb({ id: "up", cardNumber: "89B-1A", ...who("Joe Montana") }),
    ];
    const parallelCards = [fetched({ ref: "pUp", cardNumber: "89M-1A", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("up")).toMatchObject({ kind: "linked", card: parallelCards[0], via: "prefix" });
    expect(r.outcomes.get("lo")).toEqual({ kind: "none" });
  });

  test("the prefix tier never cancels a link the number tier makes", () => {
    // A (T88-12, name spelled loosely) links to the fetched T88-12 by its
    // number. B (12, same player) would prefix-propose the same card: it sits
    // out, and A keeps the link it has without B.
    const nbCards = [
      nb({ id: "a", cardNumber: "T88-12", cardName: "Jon Smith", namesOnCard: ["Jon Smith"] }),
      nb({ id: "b", cardNumber: "12", ...who("John Smith") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "T88-12", ...theirs("John Smith") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", card: parallelCards[0], via: "number" });
    expect(r.outcomes.get("b")).toEqual({ kind: "none" });
    const alone = linkCardsToSide([nbCards[0]], parallelCards);
    expect(alone.outcomes.get("a")).toMatchObject({ kind: "linked", via: "number" });
  });

  test("an ambiguous card that is as good a prefix candidate blocks the pair: a tie", () => {
    // y (12a) is ambiguous: two fetched 12A cards fit it by its case-folded
    // number. It is also a prefix candidate of T88-12a, as x (89B-12a) is, so
    // x is not that card's only taker: the pair is a tie and stays unmatched.
    const nbCards = [
      nb({ id: "x", cardNumber: "89B-12a", ...who("John Smith") }),
      nb({ id: "y", cardNumber: "12a", ...who("John Smith") }),
    ];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "T88-12a", ...theirs("John Smith") }),
      fetched({ ref: "p2", cardNumber: "12A", ...theirs("John Smith") }),
      fetched({ ref: "p3", cardNumber: "12A", ...theirs("John Smith") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("y")).toEqual({ kind: "ambiguous" });
    expect(r.outcomes.get("x")).toEqual({ kind: "none" });
    // Without y in the way, x is the only taker and pairs by prefix.
    const alone = linkCardsToSide([nbCards[0]], parallelCards);
    expect(alone.outcomes.get("x")).toMatchObject({ kind: "linked", card: parallelCards[0], via: "prefix" });
  });

  test("a variation only pairs with a variation", () => {
    const nbCards = [
      nb({ id: "n1", cardNumber: "89B-1", ...who("Joe Montana"), isVariation: true, cardVariation: "Action" }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "89M-1", ...theirs("Joe Montana") })];
    expect(linkCardsToSide(nbCards, parallelCards).outcomes.get("n1")).toEqual({ kind: "none" });
  });
});

describe("linkCardsToSide — an insert saved with its staff codes (NEO-871)", () => {
  test.each([
    ["Brett Kennedy PC", ["Brett Kennedy PC"], "Brett Kennedy"],
    ["Jacoby Dale HC / TA", ["Jacoby Dale HC", "TA"], "Jacoby Dale"],
    ["Brett Kennedy PC", [], "Brett Kennedy"],
  ])("%j links by the full key to the clean name its parallel fetches", (cardName, namesOnCard, clean) => {
    const card = nb({ id: "a", cardNumber: "31", cardName, namesOnCard });
    const row = fetched({ ref: "r", cardNumber: "31", cardName: clean, players: [clean] });
    expect(linkCardsToSide([card], [row]).outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });

  test("a name that kept its code on both sides still links to itself", () => {
    const name = "Brian Pozos HC";
    const card = nb({ id: "a", cardNumber: "31", cardName: name, namesOnCard: [name] });
    for (const players of [[name], undefined]) {
      const row = fetched({ ref: "r", cardNumber: "31", cardName: name, players });
      expect(linkCardsToSide([card], [row]).outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
    }
  });

  test("a different person on the same number still never links", () => {
    const card = nb({ id: "a", cardNumber: "31", cardName: "Brett Kennedy PC", namesOnCard: ["Brett Kennedy PC"] });
    const row = fetched({ ref: "r", cardNumber: "31", cardName: "Jacoby Dale", players: ["Jacoby Dale"] });
    expect(linkCardsToSide([card], [row]).outcomes.get("a")).toEqual({ kind: "none" });
  });
});

describe("linkCardsToSide — a number that differs only in its ending (NEO-917)", () => {
  // Jason, 2026-12-19: "Match on a different ending: same player, one number is
  // the other plus extra letters, and exactly one possible match each way. The
  // card keeps its own printed number."
  const who = (name: string) => ({ cardName: name, namesOnCard: [name] });
  const theirs = (name: string) => ({ cardName: name, players: [name] });

  test("SSSb1-AB pairs with SSSb1-ABA, and carries via ending", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "SSSb1-AB", ...who("Adrian Beltre") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "SSSb1-ABA", ...theirs("Adrian Beltre") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "ending" });
    expect(r.unclaimed).toEqual([]);
    expect(r.tied).toEqual([]);
  });

  test("the other way round too: the card carries the extra letters", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "SSSb1-ABA", ...who("Adrian Beltre") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "SSSb1-AB", ...theirs("Adrian Beltre") })];
    expect(linkCardsToSide(nbCards, parallelCards).outcomes.get("n1")).toMatchObject({
      kind: "linked",
      via: "ending",
    });
  });

  test("a different player on the extended number is no link: the card stays unclaimed", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "SSSb1-PM", ...who("Paul Molitor") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "SSSb1-PMA", ...theirs("Pedro Martinez") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(r.unclaimed).toEqual(parallelCards);
    expect(r.tied).toEqual([]);
  });

  test("two players sharing a number and its ending each take their own card", () => {
    const nbCards = [
      nb({ id: "molitor", cardNumber: "SSSb1-PM", ...who("Paul Molitor") }),
      nb({ id: "martinez", cardNumber: "SSSb1-PM", ...who("Pedro Martinez") }),
    ];
    const parallelCards = [
      fetched({ ref: "pm-martinez", cardNumber: "SSSb1-PMA", ...theirs("Pedro Martinez") }),
      fetched({ ref: "pm-molitor", cardNumber: "SSSb1-PMA", ...theirs("Paul Molitor") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("molitor")).toEqual({ kind: "linked", card: parallelCards[1], via: "ending" });
    expect(r.outcomes.get("martinez")).toEqual({ kind: "linked", card: parallelCards[0], via: "ending" });
  });

  test.each([
    ["38", "38b"],
    ["38b", "38"],
    ["38", "38a"],
    ["38a", "38"],
    ["38a", "38b"],
  ])("%s against %s is a variation letter, never an ending", (nbNumber, theirNumber) => {
    const nbCards = [nb({ id: "n1", cardNumber: nbNumber, ...who("Ken Griffey") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: theirNumber, ...theirs("Ken Griffey") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")?.kind).not.toBe("linked");
    expect(r.unclaimed).toEqual(parallelCards);
  });

  test("a number that already ends in the letter links by its key; the extended one is a new card", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "SSSb2-IIA", ...who("Ike Irish") })];
    const parallelCards = [
      fetched({ ref: "same", cardNumber: "SSSb2-IIA", ...theirs("Ike Irish") }),
      fetched({ ref: "longer", cardNumber: "SSSb2-IIAA", ...theirs("Ike Irish") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "key" });
    // The longer one is no tie of a card that was already linked.
    expect(r.unclaimed).toEqual([parallelCards[1]]);
  });

  test("two candidates leave the card unlinked and both fetched cards a tie, not new cards", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "SSSb1-AB", ...who("Adrian Beltre") })];
    const parallelCards = [
      fetched({ ref: "a", cardNumber: "SSSb1-ABA", ...theirs("Adrian Beltre") }),
      fetched({ ref: "b", cardNumber: "SSSb1-ABX", ...theirs("Adrian Beltre") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(r.tied).toEqual(parallelCards);
    expect(r.unclaimed).toEqual([]);
  });

  test("two cards reaching one fetched card leave it unlinked: a tie, never first-wins", () => {
    const nbCards = [
      nb({ id: "short", cardNumber: "SSS-A", ...who("Adrian Beltre") }),
      nb({ id: "long", cardNumber: "SSS-AB", ...who("Adrian Beltre") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "SSS-ABA", ...theirs("Adrian Beltre") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("short")).toEqual({ kind: "none" });
    expect(r.outcomes.get("long")).toEqual({ kind: "none" });
    expect(r.tied).toEqual(parallelCards);
  });

  test("the prefix tier settles first: a card with a prefix candidate never reaches the ending tier (RC-10 Trout)", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "RC-10", ...who("Mike Trout") })];
    const parallelCards = [
      fetched({ ref: "by-prefix", cardNumber: "T88-10", ...theirs("Mike Trout") }),
      fetched({ ref: "au", cardNumber: "RC-10AU", ...theirs("Mike Trout") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "linked", card: parallelCards[0], via: "prefix" });
    // The extra-letters row is no tie of anything: it stays a card of its own.
    expect(r.unclaimed).toEqual([parallelCards[1]]);
    expect(r.tied).toEqual([]);
  });

  test("a fetched card that is a prefix candidate is not the ending tier's to give away (89B-1 / 89M-1AU)", () => {
    const nbCards = [
      nb({ id: "b", cardNumber: "89B-1", ...who("Joe Montana") }),
      nb({ id: "m", cardNumber: "89M-1AU", ...who("Joe Montana") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "89M-1", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("b")).toEqual({ kind: "linked", card: parallelCards[0], via: "prefix" });
    expect(r.outcomes.get("m")).toEqual({ kind: "none" });
  });

  test("a prefix tie is left alone by the ending tier too: a card with two prefix candidates links to neither", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "89B-1", ...who("Joe Montana") })];
    const parallelCards = [
      fetched({ ref: "a", cardNumber: "89M-1", ...theirs("Joe Montana") }),
      fetched({ ref: "b", cardNumber: "T88-1", ...theirs("Joe Montana") }),
    ];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
  });

  test("an ending proposal keeps its own reach: two cards reaching one fetched card by ending are a tie", () => {
    const nbCards = [
      nb({ id: "x", cardNumber: "SSS-A", ...who("Joe Montana") }),
      nb({ id: "y", cardNumber: "SSS-AB", ...who("Joe Montana") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "SSS-ABA", ...theirs("Joe Montana") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("x")).toEqual({ kind: "none" });
    expect(r.outcomes.get("y")).toEqual({ kind: "none" });
    expect(r.tied).toEqual(parallelCards);
  });

  test("a team card, keyed on its number alone, never takes an ending (TC-LA / TC-LAD)", () => {
    const nbCards = [nb({ id: "t", cardNumber: "TC-LA", cardName: "Angels Team", namesOnCard: [], isTeamCard: true })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "TC-LAD", ...theirs("Shohei Ohtani") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("t")).toEqual({ kind: "none" });
    expect(r.unclaimed).toEqual(parallelCards);
    expect(r.tied).toEqual([]);
  });

  test("a number past MAX_CARD_NUMBER_LENGTH takes no part in the ending tier", () => {
    const stem = "S".repeat(31);
    const nbCards = [nb({ id: "n1", cardNumber: `${stem}-A`, ...who("Adrian Beltre") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: `${stem}-AB`, ...theirs("Adrian Beltre") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(r.unclaimed).toEqual(parallelCards);
    // The same pair, short enough, does link.
    const short = [nb({ id: "n2", cardNumber: "S-A", ...who("Adrian Beltre") })];
    const shortFetched = [fetched({ ref: "p2", cardNumber: "S-AB", ...theirs("Adrian Beltre") })];
    expect(linkCardsToSide(short, shortFetched).outcomes.get("n2")).toMatchObject({ kind: "linked", via: "ending" });
  });

  test("noEndingFor: a card named there neither links by an ending nor ties the fetched card", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "S-AB", ...who("Mike Trout") })];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "S-ABA", ...theirs("Mike Trout") })];
    const r = linkCardsToSide(nbCards, parallelCards, {}, { noEndingFor: new Set(["n1"]) });
    expect(r.outcomes.get("n1")).toEqual({ kind: "none" });
    expect(r.unclaimed).toEqual(parallelCards);
    expect(r.tied).toEqual([]);
  });

  test("a fetched card a card's full key wants is never given to the ending tier", () => {
    const nbCards = [
      nb({ id: "plain", cardNumber: "X-1", ...who("Adrian Beltre") }),
      nb({ id: "ending", cardNumber: "X-1A", ...who("Adrian Beltre") }),
    ];
    const parallelCards = [fetched({ ref: "p1", cardNumber: "X-1A", ...theirs("Adrian Beltre") })];
    const r = linkCardsToSide(nbCards, parallelCards);
    expect(r.outcomes.get("ending")).toMatchObject({ kind: "linked", via: "key" });
    expect(r.outcomes.get("plain")).toEqual({ kind: "none" });
  });

  test("case is kept: a lower-case tail extends the number as printed, a lower-case stem does not", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "X-AB", ...who("Adrian Beltre") })];
    const same = [fetched({ ref: "p1", cardNumber: "X-ABa", ...theirs("Adrian Beltre") })];
    expect(linkCardsToSide(nbCards, same).outcomes.get("n1")).toMatchObject({ kind: "linked", via: "ending" });
    const other = [fetched({ ref: "p2", cardNumber: "X-abA", ...theirs("Adrian Beltre") })];
    expect(linkCardsToSide(nbCards, other).outcomes.get("n1")?.kind).not.toBe("linked");
  });

  test("a variation never pairs with a base card by ending", () => {
    const nbCards = [nb({ id: "n1", cardNumber: "X-AB", ...who("Adrian Beltre") })];
    const parallelCards = [
      fetched({ ref: "p1", cardNumber: "X-ABA", ...theirs("Adrian Beltre"), isVariation: true, cardVariation: "Photo" }),
    ];
    expect(linkCardsToSide(nbCards, parallelCards).outcomes.get("n1")).toEqual({ kind: "none" });
  });
});

describe("linkCardsToSide — a real parallel whose numbers all end in an extra A (NEO-917)", () => {
  // BSC's answers for a rainbow parallel and its autograph parallel, cut to
  // [cardNumber, cardName]: the parent's SSSb1-AB is the autograph's SSSb1-ABA.
  // Only the 12 numbers that print the same on both were built before.
  type Pair = [string, string];
  const data = fixtureJson as unknown as Record<"rb" | "bn", { parent: Pair[]; auto: Pair[] }>;
  const parents = (set: "rb" | "bn") =>
    data[set].parent.map(([cardNumber, cardName], i) =>
      nb({ id: `n${i}`, cardNumber, cardName, namesOnCard: [cardName] }),
    );
  const autos = (set: "rb" | "bn") =>
    data[set].auto.map(([cardNumber, cardName], i) =>
      fetched({ ref: `r${i}`, cardNumber, cardName, players: [cardName] }),
    );
  const viaCounts = (set: "rb" | "bn") => {
    const r = linkCardsToSide(parents(set), autos(set));
    const counts: Record<string, number> = {};
    for (const outcome of r.outcomes.values()) {
      const k = outcome.kind === "linked" ? outcome.via : outcome.kind;
      counts[k] = (counts[k] ?? 0) + 1;
    }
    return { r, counts };
  };

  test("rainbow: 12 of 180 link by their identical number, and the other 168 by their ending", () => {
    const { r, counts } = viaCounts("rb");
    expect(counts).toEqual({ key: 12, ending: 168 });
    expect(r.linked).toBe(180);
    expect(r.ambiguous).toBe(0);
    expect(r.none).toBe(0);
    expect(r.unclaimed).toEqual([]);
    expect(r.tied).toEqual([]);
  });

  test("rainbow: the card with a longer ending than the others (DV / DVAA) links as well", () => {
    const { r } = viaCounts("rb");
    const dv = parents("rb").find((c) => c.cardNumber === "SSSb2-DV")!;
    expect(r.outcomes.get(dv.id)).toMatchObject({
      kind: "linked",
      via: "ending",
      card: { cardNumber: "SSSb2-DVAA" },
    });
  });

  test("night game: two parent numbers already end in the extra A; all 180 still link, none twice", () => {
    const { r, counts } = viaCounts("bn");
    expect(counts).toEqual({ key: 14, ending: 166 });
    expect(r.linked).toBe(180);
    const refs = [...r.outcomes.values()].flatMap((o) => (o.kind === "linked" ? [o.card.ref] : []));
    expect(new Set(refs).size).toBe(180);
    expect(r.unclaimed).toEqual([]);
    expect(r.tied).toEqual([]);
  });

  test("every pair keeps the player: nothing links across two people", () => {
    for (const set of ["rb", "bn"] as const) {
      const { r } = viaCounts(set);
      const byId = new Map(parents(set).map((c) => [c.id, c]));
      for (const [id, outcome] of r.outcomes) {
        if (outcome.kind !== "linked") continue;
        expect(outcome.card.cardName).toBe(byId.get(id)!.cardName);
      }
    }
  });
});

describe("linkCardsToSide — the codes in force are the ones passed in (NEO-915)", () => {
  const card = nb({ id: "a", cardNumber: "31", cardName: "Pat Smith TRAINR", namesOnCard: ["Pat Smith TRAINR"] });
  const row = fetched({ ref: "r", cardNumber: "31", cardName: "Pat Smith", players: ["Pat Smith"] });

  test("an added code comes off both sides, so the saved name links to the clean one", () => {
    const added = new Set([...STARTING_NAME_TAGS, "TRAINR"]);
    expect(linkCardsToSide([card], [row], {}, { nameTags: added }).outcomes.get("a")).toMatchObject({
      kind: "linked",
      via: "key",
    });
    expect(cardKey(card, added)).toBe(cardKey({ ...card, cardName: "Pat Smith", namesOnCard: ["Pat Smith"] }, added));
    // Not on the list: the saved name still carries it and does not link.
    expect(linkCardsToSide([card], [row]).outcomes.get("a")).toEqual({ kind: "none" });
  });

  test("a removed code stays on the name", () => {
    const withoutPc = new Set([...STARTING_NAME_TAGS].filter((c) => c !== "PC"));
    const saved = nb({ id: "a", cardNumber: "31", cardName: "Brett Kennedy PC", namesOnCard: ["Brett Kennedy PC"] });
    const clean = fetched({ ref: "r", cardNumber: "31", cardName: "Brett Kennedy", players: ["Brett Kennedy"] });
    expect(linkCardsToSide([saved], [clean]).outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
    expect(linkCardsToSide([saved], [clean], {}, { nameTags: withoutPc }).outcomes.get("a")).toEqual({ kind: "none" });
  });

  test("MGR always comes off a saved name", () => {
    const saved = nb({ id: "a", cardNumber: "31", cardName: "Pete Rose MGR", namesOnCard: ["Pete Rose MGR"] });
    const clean = fetched({ ref: "r", cardNumber: "31", cardName: "Pete Rose", players: ["Pete Rose"] });
    expect(linkCardsToSide([saved], [clean]).outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });
});

const nbWho = (name: string) => ({ cardName: name, namesOnCard: [name] });
const rowWho = (name: string) => ({ cardName: name, players: [name] });

describe("linkCardsToSide — cards with no number (NEO-1107)", () => {
  const team = (id: string, cardName: string, attributes?: string[]) =>
    nb({ id, cardNumber: "NNO", cardName, namesOnCard: [], isTeamCard: true, ...(attributes ? { attributes } : {}) });
  const row = (ref: string, cardName: string, attributes?: string[]) =>
    fetched({ ref, cardNumber: "NNO", cardName, players: [], ...(attributes ? { attributes } : {}) });

  test("a team card with no number is read by its title and claims no other row", () => {
    const nbCards = [
      team("car", "Test Racer Car"),
      nb({ id: "a", cardNumber: "NNO", cardName: "Player A", namesOnCard: ["Player A"] }),
    ];
    const rows = [row("r1", "Test Racer Car"), fetched({ ref: "r2", cardNumber: "NNO", cardName: "Player A", players: ["Player A"] })];
    const r = linkCardsToSide(nbCards, rows);
    expect(r.outcomes.get("car")).toMatchObject({ kind: "linked", card: rows[0] });
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", card: rows[1] });
  });

  test("two team cards with no number and different titles are two keys", () => {
    expect(cardKey(team("a", "Car One"))).not.toBe(cardKey(team("b", "Car Two")));
  });

  test("blank and NNO are both no number, and neither pairs a numbered row by number", () => {
    const nbCards = [nb({ id: "a", cardNumber: "", cardName: "Player A", namesOnCard: ["Player A"] })];
    const rows = [fetched({ ref: "r1", cardNumber: "NNO", cardName: "Player A", players: ["Player A"] })];
    expect(linkCardsToSide(nbCards, rows).outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });
});

describe("linkCardsToSide — tags break a tie (NEO-1107)", () => {
  const card = (id: string, attributes: string[]) =>
    nb({ id, cardNumber: "NNO", cardName: "Player A", namesOnCard: ["Player A"], attributes });
  const row = (ref: string, attributes?: string[]) =>
    fetched({ ref, cardNumber: "NNO", cardName: "Player A", players: ["Player A"], ...(attributes ? { attributes } : {}) });

  test("equal tag sets settle two cards over two rows, ignoring the printing's chips", () => {
    const rows = [row("plain", ["NUM"]), row("tagged", ["BTS", "NUM"])];
    const r = linkCardsToSide([card("t", ["bts", "RC"]), card("p", ["SP", "unmatched-sl", "ref-collision"])], rows);
    expect(r.outcomes.get("t")).toMatchObject({ kind: "linked", card: rows[1] });
    expect(r.outcomes.get("p")).toMatchObject({ kind: "linked", card: rows[0] });
    expect(r.contested).toEqual([]);
  });

  test("a side that sends no tag cannot settle a tie on tags", () => {
    for (const tags of [undefined, ["SP", "RC", "unmatched-sl"]]) {
      const rows = [row("r", tags)];
      const r = linkCardsToSide([card("t", ["BTS"]), card("p", [])], rows);
      expect(r.linked).toBe(0);
      expect(r.outcomes.get("p")).toEqual({ kind: "ambiguous" });
      expect(r.contested).toEqual(rows);
    }
  });

  test("tags never block an exactly-one match", () => {
    const r = linkCardsToSide([card("t", ["BTS"])], [row("r", ["IH"])]);
    expect(r.outcomes.get("t")).toMatchObject({ kind: "linked" });
  });

  test("a tie tags cannot settle stays contested, in neither unclaimed nor tied", () => {
    const rows = [row("r1", ["IH"]), row("r2", ["IH"])];
    const r = linkCardsToSide([card("a", ["IH"]), card("b", ["IH"])], rows);
    expect(r.linked).toBe(0);
    expect(r.contested).toEqual(rows);
    expect(r.unclaimed).toEqual([]);
    expect(r.tied).toEqual([]);
  });

  test("a row one card wins on tags leaves the other card without it", () => {
    const rows = [row("r", ["BTS"])];
    const r = linkCardsToSide([card("t", ["BTS"]), card("p", [])], rows);
    expect(r.outcomes.get("t")).toMatchObject({ kind: "linked" });
    expect(r.outcomes.get("p")).toEqual({ kind: "ambiguous" });
  });

  test("a tie is not settled by elimination onto a row with other tags", () => {
    const rows = [row("plain"), row("other", ["IH"])];
    const r = linkCardsToSide([card("t", ["BTS"]), card("p", [])], rows);
    expect(r.outcomes.get("p")).toMatchObject({ kind: "linked", card: rows[0] });
    expect(r.outcomes.get("t")).toEqual({ kind: "ambiguous" });
    expect(r.contested).toEqual([rows[1]]);
  });
});

describe("linkCardsToSide — the variation's name is the key (NEO-1107)", () => {
  const base = (id: string, cardNumber: string, cardVariation: string) =>
    nb({ id, cardNumber, ...nbWho("Player A"), isVariation: true, cardVariation });
  const row = (ref: string, cardNumber: string, cardVariation?: string) =>
    fetched({ ref, cardNumber, ...rowWho("Player A"), isVariation: true, ...(cardVariation ? { cardVariation } : {}) });

  test("letters shifted: each card takes the row of its own variation name", () => {
    const rows = [row("image", "38b", "Image Variation")];
    const r = linkCardsToSide([base("etch", "38b", "Etch Variation"), base("image", "38c", "Image Variation")], rows);
    expect(r.outcomes.get("image")).toMatchObject({ kind: "linked", card: rows[0] });
    expect(r.outcomes.get("etch")).toEqual({ kind: "none" });
    expect(r.ownNumbers.get("image")).toBe("38b");
    expect(r.contested).toEqual([]);
  });

  test("the same letter with a different name never links", () => {
    const r = linkCardsToSide([base("a", "38b", "Etch Variation")], [row("r", "38b", "Image Variation")]);
    expect(r.outcomes.get("a")).toEqual({ kind: "none" });
    expect(r.unclaimed).toHaveLength(1);
  });

  test("a bare number links on the name and hands back the bare number", () => {
    const r = linkCardsToSide([base("a", "38c", "Image Variation")], [row("r", "38", "Image Variation")]);
    expect(r.ownNumbers.get("a")).toBe("38");
    expect(preferCardNumber(r.ownNumbers.get("a")!, "38c")).toBe("38c");
  });

  test("another letter needs the names equal, not only contained", () => {
    const r = linkCardsToSide([base("a", "38c", "Image")], [row("r", "38b", "Throwback Image")]);
    expect(r.outcomes.get("a")).toEqual({ kind: "none" });
  });

  test.each([
    ["Image Variation", "Gold Wave Image Var."],
    ["Image", "Image Variation"],
    ["Etch Variations", "Etch VAR"],
    ["Variation", "Image Variation"],
  ])("the generic word says nothing: %s against %s is one variation", (mine, theirs) => {
    const r = linkCardsToSide([base("a", "38b", mine)], [row("r", "38b", theirs)]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });

  test("equal once the generic word is gone settles another letter", () => {
    const r = linkCardsToSide([base("a", "38c", "Image Var.")], [row("r", "38b", "Image Variation")]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });

  test.each([
    ["Award Winner", "Etch Variation"],
    ["Art Variation", "Heart Image Variation"],
  ])("%s against %s differs: containment is by whole words", (mine, theirs) => {
    const r = linkCardsToSide([base("a", "38b", mine)], [row("r", "38b", theirs)]);
    expect(r.outcomes.get("a")).toEqual({ kind: "none" });
    expect(r.unclaimed).toHaveLength(1);
  });

  test("a blank name does not block the same number", () => {
    const r = linkCardsToSide([base("a", "38b", "Etch Variation")], [row("r", "38b")]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });
});

describe("linkCardsToSide — the source's own reading (NEO-1107)", () => {
  const listed = (cardNumber: string, name: string) => ({ cardNumber, cardName: name, players: [name] });

  test("a name corrected in NB links by what the marketplace calls the card", () => {
    const card = nb({ id: "a", cardNumber: "4", ...nbWho("Player Corrected"), asListed: listed("4", "Plyer Typo") });
    const r = linkCardsToSide([card], [fetched({ ref: "r", cardNumber: "4", ...rowWho("Plyer Typo") })]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
    expect(r.ownNumbers.size).toBe(0);
  });

  test("a number the side also lists for the source card is not the copy's own, prefix link or not", () => {
    const card = nb({ id: "a", cardNumber: "AB-X1", ...nbWho("Player A"), asListed: listed("AB--X1", "Player A") });
    const r = linkCardsToSide([card], [fetched({ ref: "r", cardNumber: "AB--X1", ...rowWho("Player A") })]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked" });
    expect(r.ownNumbers.size).toBe(0);
  });

  test("NB's strings are tried when the listed reading finds nothing", () => {
    const card = nb({ id: "a", cardNumber: "4", ...nbWho("Player A"), asListed: listed("9", "Somebody Else") });
    const r = linkCardsToSide([card], [fetched({ ref: "r", cardNumber: "4", ...rowWho("Player A") })]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });
});

describe("linkCardsToSide — the name tier (NEO-1107)", () => {
  const card = (id: string, cardNumber: string) => nb({ id, cardNumber, ...nbWho("Player A") });
  const row = (ref: string, cardNumber: string) => fetched({ ref, cardNumber, ...rowWho("Player A") });

  test("22 pairs with DOM-AB by name, and hands back the letters", () => {
    const r = linkCardsToSide([card("a", "22")], [row("r", "DOM-AB")]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "name" });
    expect(r.ownNumbers.get("a")).toBe("DOM-AB");
  });

  test.each([
    ["DK-38", "DK-38b", { nb: "DK-" }],
    ["38b", "DK-38", { fetched: "DK-" }],
  ])("%s against %s is one stem once the set's prefix is off, never by name", (mine, theirs, prefixes) => {
    const r = linkCardsToSide([card("a", mine)], [row("r", theirs)], prefixes);
    expect(r.outcomes.get("a")?.kind).not.toBe("linked");
  });

  test("two numbers of one kind never pair by name", () => {
    expect(linkCardsToSide([card("a", "38")], [row("r", "250")]).outcomes.get("a")).toEqual({ kind: "none" });
  });

  test("two cards of the player on either side is a tie", () => {
    expect(linkCardsToSide([card("a", "22"), card("b", "23")], [row("r", "DOM-AB")]).linked).toBe(0);
    expect(linkCardsToSide([card("a", "22")], [row("r", "DOM-AB"), row("s", "DOM-CD")]).linked).toBe(0);
  });
});

describe("linkCardsToSide — a partial list has no name tier (NEO-1107)", () => {
  test("partialList leaves a name-only pair across two kinds of number unlinked", () => {
    const nbCards = [nb({ id: "a", cardNumber: "22", ...nbWho("Player A") })];
    const rows = [fetched({ ref: "r", cardNumber: "DOM-AB", ...rowWho("Player A") })];
    const r = linkCardsToSideWith(nbCards, rows, {}, { nameTags: STARTING_NAME_TAGS, partialList: true });
    expect(r.outcomes.get("a")).toEqual({ kind: "none" });
    expect(r.unclaimed).toEqual(rows);
  });
});

describe("linkCardsToSide — variation names as production's containment reads them (NEO-1107)", () => {
  const base = (id: string, cardNumber: string, cardVariation: string) =>
    nb({ id, cardNumber, ...nbWho("Player A"), isVariation: true, cardVariation });
  const row = (ref: string, cardNumber: string, cardVariation?: string) =>
    fetched({ ref, cardNumber, ...rowWho("Player A"), isVariation: true, ...(cardVariation ? { cardVariation } : {}) });

  test("one label inside the other, mid-word, is one variation", () => {
    const r = linkCardsToSide([base("a", "38b", "Throwback Uniform")], [row("r", "38b", "Throwback Uniforms")]);
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });

  test("two plain Variation labels are equal, so they break a tie", () => {
    const rows = [row("blank", "38b"), row("plain", "38b", "Variation")];
    const r = linkCardsToSide([base("a", "38b", "Variation")], rows);
    expect(r.outcomes.get("a")).toEqual({ kind: "linked", card: rows[1], via: "key" });
  });
});

describe("linkCardsToSide — variation names bind only a card named by this marketplace (NEO-1107)", () => {
  const card = nb({ id: "a", cardNumber: "38b", ...nbWho("Player A"), isVariation: true, cardVariation: "Photo Variation" });
  const rows = [
    fetched({ ref: "r", cardNumber: "38b", ...rowWho("Player A"), isVariation: true, cardVariation: "Image Variation" }),
  ];

  test("a card not named by this marketplace links on number and player, as main", () => {
    const r = linkCardsToSideWith([card], rows, {}, { nameTags: STARTING_NAME_TAGS, variationNamesFrom: new Set() });
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
  });

  test("a card named by this marketplace does not", () => {
    const r = linkCardsToSideWith([card], rows, {}, { nameTags: STARTING_NAME_TAGS, variationNamesFrom: new Set(["a"]) });
    expect(r.outcomes.get("a")).toEqual({ kind: "none" });
  });

  const shifted = [
    fetched({ ref: "r", cardNumber: "38c", ...rowWho("Player A"), isVariation: true, cardVariation: "Image Variation" }),
  ];

  test("a card not named by this marketplace crosses two letters, as main", () => {
    const r = linkCardsToSideWith([card], shifted, {}, { nameTags: STARTING_NAME_TAGS, variationNamesFrom: new Set() });
    expect(r.outcomes.get("a")).toMatchObject({ kind: "linked", via: "key" });
    expect(r.ownNumbers.get("a")).toBe("38c");
  });

  test("a card named by this marketplace needs equal names to cross letters", () => {
    const r = linkCardsToSideWith([card], shifted, {}, { nameTags: STARTING_NAME_TAGS, variationNamesFrom: new Set(["a"]) });
    expect(r.outcomes.get("a")).toEqual({ kind: "none" });
  });
});

describe("linkCardsToSide — NEO-1109: a tag written after a comma on the fetched name", () => {
  test("a card known by its card name links the fetched \"Mike Trout, ERR\"", () => {
    const fetchedCards = [fetched({ ref: "p1", cardName: "Mike Trout, ERR", players: [] })];
    const result = linkCardsToSide(
      [nb({ id: "n1", cardName: "Mike Trout", namesOnCard: [] })],
      fetchedCards,
    );
    expect(result.outcomes.get("n1")).toEqual({ kind: "linked", card: fetchedCards[0], via: "key" });
  });

  test("a card known by its player links the fetched player \"Mike Trout, ERR\"", () => {
    const fetchedCards = [
      fetched({ ref: "p1", cardName: "Mike Trout, ERR", players: ["Mike Trout, ERR"] }),
    ];
    const result = linkCardsToSide(
      [nb({ id: "n1", cardName: "Mike Trout", namesOnCard: ["Mike Trout"] })],
      fetchedCards,
    );
    expect(result.outcomes.get("n1")).toEqual({ kind: "linked", card: fetchedCards[0], via: "key" });
  });
});

describe("linkCardsToSide — NEO-1107: numbers that differ only in capitals", () => {
  const link = (cards: LinkableNbCard[], rows: FetchedParallelCard[]) => {
    const { outcomes } = linkCardsToSide(cards, rows);
    return cards.map((c) => {
      const outcome = outcomes.get(c.id);
      return outcome?.kind === "linked" ? outcome.card.ref : outcome?.kind;
    });
  };
  const card = (id: string, cardNumber: string, who: string, isVariation = false) =>
    nb({ id, cardNumber, cardName: who, namesOnCard: [who], isVariation });
  const listedRow = (ref: string, cardNumber: string, who: string, isVariation = false) =>
    fetched({ ref, cardNumber, cardName: who, players: [who], isVariation });

  test("a regular card's number is not its variation's twin", () => {
    expect(
      link(
        [card("n1", "Ab-402", "Bo Baker"), card("n2", "AB-402", "Bo Baker", true)],
        [listedRow("o1", "AB-402", "Bo Baker")],
      ),
    ).toEqual(["o1", "none"]);
  });

  test("two players on twin numbers each take their own row, whatever its capitals", () => {
    expect(
      link(
        [card("n1", "SA-JD", "Jo Dane"), card("n2", "SA-Jd", "Jim Dodd")],
        [listedRow("o1", "SA-JD", "Jo Dane"), listedRow("o2", "SA-JD", "Jim Dodd")],
      ),
    ).toEqual(["o1", "o2"]);
  });

  test("one player's cards 1a and 1A are never folded together", () => {
    const both = [card("n1", "1a", "Bo Baker"), card("n2", "1A", "Bo Baker")];

    expect(link(both, [listedRow("o1", "1A", "Bo Baker")])).toEqual(["none", "o1"]);
    expect(
      link([both[1]], [listedRow("o1", "1a", "Bo Baker"), listedRow("o2", "1A", "Jo Dane")]),
    ).toEqual(["none"]);
  });

  test("one player's two variations on a twin number pair by name", () => {
    const named = (id: string, name: string) => ({
      ...card(id, "Ab-402", "Bo Baker", true),
      cardVariation: name,
    });
    const rowNamed = (ref: string, name: string) => ({
      ...listedRow(ref, "AB-402", "Bo Baker", true),
      cardVariation: name,
    });
    const cards = [
      named("n1", "Sepia"),
      named("n2", "Image"),
      card("n3", "AB-402", "Jo Dane", true),
    ];

    expect(link(cards, [rowNamed("o1", "Image"), rowNamed("o2", "Sepia")])).toEqual([
      "o2",
      "o1",
      "none",
    ]);
  });

  test("a card takes neither of its player's two twin rows", () => {
    expect(
      link(
        [card("n1", "Ab-1", "Bo Baker")],
        [listedRow("o1", "AB-1", "Bo Baker"), listedRow("o2", "aB-1", "Bo Baker")],
      ),
    ).toEqual(["none"]);
  });
});
