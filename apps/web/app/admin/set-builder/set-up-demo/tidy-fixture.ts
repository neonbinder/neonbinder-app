import type { Id } from "@/convex/_generated/dataModel";
import type { CardChecklistRow } from "@/components/SetSelector/card-checklist-row";
import { optionId } from "./ids";
import { PLAYER_BY_ID, playerId, teamId } from "./people";

/**
 * NEO-681 — the cards Tidy Up walks, by leaf. They are the ones the build
 * stops on:
 *
 *  - Base: six cards with no team yet. The players' own careers decide what
 *    pre-fills: one team in the window answers itself, a trade in the window
 *    is the operator's pick.
 *  - Chrome Prospect Autographs: four cards that say AU and have no autograph
 *    format yet (one question, answered once for the insert).
 *
 * The rest of each leaf is already fine and is not listed: Tidy Up walks only
 * what needs a person.
 */

const cardId = (leaf: string, n: string) => `cc_${leaf}_${n}` as Id<"cardChecklist">;
const BSC_DONE = 1_780_000_000_000;

function teamless(leaf: string, n: string, slug: string): CardChecklistRow {
  const player = PLAYER_BY_ID.get(playerId(slug))!;
  return {
    _id: cardId(leaf, n),
    cardNumber: n,
    cardName: player.name,
    playerIds: [player.id],
    playerLinks: [{ playerId: player.id, nameOnCard: player.name }],
    teamOnCardIds: [],
    listingTitle: `2026 Bowman Chrome #${n} ${player.name}`,
    teamCheckDoneAt: BSC_DONE,
    teamCheckOutcome: "answered",
    platformData: { bsc: { ref: `bsc-${n}` }, sportlots: { ref: `sl-${n}` } },
  };
}

function autographed(leaf: string, n: string, slug: string, team: string): CardChecklistRow {
  const player = PLAYER_BY_ID.get(playerId(slug))!;
  return {
    _id: cardId(leaf, n),
    cardNumber: n,
    cardName: player.name,
    playerIds: [player.id],
    playerLinks: [{ playerId: player.id, nameOnCard: player.name }],
    teamOnCardIds: [teamId(team)],
    teamCheckDoneAt: BSC_DONE,
    teamCheckOutcome: "answered",
    attributes: ["AU"],
    listingTitle: `2026 Bowman Chrome Prospect Autographs #${n} ${player.name} AU`,
    platformData: { bsc: { ref: `bsc-${n}` }, sportlots: { ref: `sl-${n}` } },
  };
}

export function seedCards(): Record<string, CardChecklistRow[]> {
  const base = optionId("base");
  const autos = optionId("autos");
  return {
    [base]: [
      teamless("base", "12", "whitlock"),
      teamless("base", "29", "granger"),
      teamless("base", "45", "valenzuela"),
      teamless("base", "52", "ferreira"),
      teamless("base", "66", "fairweather"),
      teamless("base", "77", "rutherford"),
    ],
    [autos]: [
      autographed("autos", "CPA-3", "whitlock", "padres"),
      autographed("autos", "CPA-9", "valenzuela", "dodgers"),
      autographed("autos", "CPA-14", "rutherford", "dodgers"),
      autographed("autos", "CPA-21", "ferreira", "padres"),
    ],
  };
}
