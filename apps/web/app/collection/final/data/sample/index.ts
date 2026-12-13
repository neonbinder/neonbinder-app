/**
 * NEO-464 — the public demo's sample cards, added to its fake catalog and its
 * fake collector at load. Import it (for its effect) at the top of each demo
 * entry, before anything reads the catalog or seeds the demo store:
 *
 *   import "@/app/collection/final/data/sample";
 *
 * It is what makes the demo collector's story whole:
 * - the 1989 Score Football base set, all 330, in its own binder ("'89
 *   Score"), finished today (Barry Sanders #257 was the last card);
 * - real Reggie White cards across his career, for "All Reggie White";
 * - more cards for sale in the Show box, most priced, over five sets (and the
 *   cards the Sync status demo shows an error on, so each is owned).
 *
 * Signed-in pages never import it, so its checklists never reach their
 * chunks. Sample data from published checklists (see each file), not NB data.
 */

import {
  binders,
  cards,
  compareCards,
  extendCatalog,
  myCopies,
  refreshDataIndexes,
  type Brand,
  type Card,
  type CardId,
  type Copy,
  type CopyDetails,
  type SetId,
  type Team,
} from "@/app/collection/prototypes/_shared/data";
import { bulkCopyId, WANT_LIST_CARDS } from "./bulkBox";
import { REGGIE_WHITE_SETS } from "./reggie-white";
import { SCORE_1989_FOOTBALL, SCORE_1989_FOOTBALL_ID } from "./score-1989-football";

export { SCORE_1989_FOOTBALL_ID } from "./score-1989-football";
export { BULK_BOX_ID } from "./bulkBox";

/** The binder the finished 1989 Score set lives in, in number order. */
export const SCORE_1989_BINDER_ID = "binder-89-score";

/** The card that finished the 1989 Score set, today. */
export const SCORE_1989_LAST_CARD = "257";

/** Today's 1989 Score pulls, the last card first: the four that finished the set. */
export const SCORE_1989_TODAY = ["257", "270", "246", "92"];

/** The 1989 teams the catalog does not hold yet (its Rams are St. Louis, its Cardinals Arizona). Real colours of the day. */
const TEAMS: Team[] = [
  { id: "raiders-la", location: "Los Angeles", name: "Raiders", league: "NFL", primary: "#000000", secondary: "#A5ACAF" },
  { id: "rams-la", location: "Los Angeles", name: "Rams", league: "NFL", primary: "#003594", secondary: "#FFD100" },
  { id: "oilers", location: "Houston", name: "Oilers", league: "NFL", primary: "#4B92DB", secondary: "#C8102E" },
  { id: "cardinals-phx", location: "Phoenix", name: "Cardinals", league: "NFL", primary: "#97233F", secondary: "#000000" },
  { id: "redskins", location: "Washington", name: "Redskins", league: "NFL", primary: "#5A1414", secondary: "#FFB612" },
  { id: "chargers-sd", location: "San Diego", name: "Chargers", league: "NFL", primary: "#002A5E", secondary: "#FFC20E" },
  { id: "saints", location: "New Orleans", name: "Saints", league: "NFL", primary: "#D3BC8D", secondary: "#101820" },
];

const BRANDS: Brand[] = [
  { id: "brand-pro-set", name: "Pro Set" },
  { id: "brand-fleer", name: "Fleer" },
];

/** The one regular (no variation) base card at (set, number). Throws unless exactly one. */
function baseCard(setId: SetId, cardNumber: string): CardId {
  const matches = cards.filter(
    (c: Card) => c.setId === setId && c.variantPath.type === "Base" && c.cardNumber === cardNumber && c.variation === null,
  );
  if (matches.length !== 1) throw new Error(`demo sample: ${setId} #${cardNumber} matched ${matches.length} cards`);
  return matches[0].id;
}

/** The one regular (no variation) card at (set, variant name, number): a parallel's or an insert's, which `baseCard` leaves out. Throws unless exactly one. */
function variantCard(setId: SetId, variantName: string, cardNumber: string): CardId {
  const matches = cards.filter(
    (c: Card) => c.setId === setId && c.variantPath.name === variantName && c.cardNumber === cardNumber && c.variation === null,
  );
  if (matches.length !== 1) throw new Error(`demo sample: ${setId} ${variantName} #${cardNumber} matched ${matches.length} cards`);
  return matches[0].id;
}

/** Deterministic acquisition dates, spread over 2025, by index. */
function dayIn2025(index: number): string {
  return new Date(Date.UTC(2025, 0, 4) + ((index * 7) % 330) * 86_400_000).toISOString().slice(0, 10);
}

function own(id: string, cardId: CardId, details: Partial<CopyDetails>): void {
  myCopies.push({
    id,
    cardId,
    quantity: 1,
    acquiredAt: "2025-06-01",
    binderIds: [],
    notes: "",
    forSale: false,
    ...details,
  } satisfies Copy);
}

/**
 * NEO-805 — the Bulk box's pulls, row by row (0-4): the set, the variant (null
 * is Base), every `every`th card of it in checklist order, at most `max`, and
 * the card numbers `left` out. A set stands as Base, an insert and a parallel
 * where the checklist has them, so Sort by set shows its dividers; the 1989
 * Score pull (every fourth card of the finished set build, its `dupes`) is the
 * longest row, so a row stacks at desktop width too.
 *
 * Every other pull takes only cards the collector owns nowhere yet, so a card's
 * checklist and drawer read as they did before the box; `left` keeps two such
 * cards back for the dashboard's scan hopper (a guess is only at a card not yet
 * owned). No pull takes a Want List card (`WANT_LIST_CARDS`), and the inserts
 * are plain ones: a box of commons and dupes holds no autographs or relics.
 */
const BULK_PULLS: [row: number, setId: SetId, variant: string | null, every: number, max: number, opts?: { dupes?: true; left?: string[] }][] = [
  [0, SCORE_1989_FOOTBALL_ID, null, 4, 110, { dupes: true }],
  [1, "2024-score-football", null, 1, 40],
  [1, "2024-score-football", "Gridiron Heritage", 1, 4, { left: ["3"] }],
  [1, "2024-score-football", "Red", 1, 4],
  [1, "2024-score-football", "Lava", 1, 4],
  [1, "2024-score-football", "Gold Zone", 1, 4],
  [2, "2024-topps-chrome-baseball", null, 1, 40],
  [2, "2024-topps-chrome-baseball", "Refractor", 1, 3],
  [2, "2024-topps-chrome-baseball", "Prism Refractor", 1, 3],
  [2, "2024-topps-chrome-baseball", "Aqua Refractor", 1, 3],
  [2, "2024-topps-chrome-baseball", "Negative Refractor", 1, 3],
  [2, "2024-topps-chrome-baseball", "Blue Refractor", 1, 3],
  [3, "1996-playoff-contenders", null, 1, 40],
  [3, "1996-playoff-contenders", "Pennant Flyers", 1, 6],
  [3, "1996-playoff-contenders", "Blue Foil", 1, 5],
  [3, "1996-97-upper-deck-hockey", null, 1, 30],
  [3, "1996-97-upper-deck-hockey", "Legends", 1, 4, { left: ["4"] }],
  [4, "1993-finest-baseball", null, 1, 33],
  [4, "1993-finest-baseball", "Refractor", 1, 10],
  [4, "2000-topps-football", null, 1, 27],
];

/** Bulk quantities by place in the pull: mostly one, a few doubles, the odd stack of commons. */
const BULK_BASE_QUANTITY = [1, 1, 1, 2, 1, 1, 3, 1, 1, 2, 1, 1, 4, 1];
/** A set build's dupes: mostly the one spare, a double now and then. */
const BULK_DUPE_QUANTITY = [1, 1, 2, 1, 1, 2, 1, 1, 1, 1, 1, 1, 1, 3];
/** Inserts and parallels are seldom doubled. */
const BULK_PREMIUM_QUANTITY = [1, 1, 1, 2];
const BULK_BASE_PRICE = [0.25, 0.25, 0.5, 0.25, 0.35, 0.5, 0.25, 1, 0.25, 0.5];
const BULK_INSERT_PRICE = [1.5, 2, 3, 2.5];
const BULK_PARALLEL_PRICE = [3, 4, 5, 6, 8];

/** The Bulk box (NEO-805): five rows of dupes, deterministic, from the catalog above. A card the Show box already holds is left out (the orders and counts built on it stay as they are), and so is any other the collector already owns, but the 1989 Score dupes. */
function loadBulkBox(): void {
  const held = new Set(myCopies.filter((c) => c.forSale).map((c) => c.cardId));
  const owned = new Set(myCopies.map((c) => c.cardId));
  const wanted = new Set(
    WANT_LIST_CARDS.flatMap(([setId, variant, cardNumber]) =>
      cards
        .filter((c: Card) => c.setId === setId && c.variantPath.name === variant && c.cardNumber === cardNumber && c.variation === null)
        .map((c) => c.id),
    ),
  );
  const nextInRow = [0, 0, 0, 0, 0];
  for (const [row, setId, variant, every, max, opts] of BULK_PULLS) {
    const taken = opts?.dupes ? held : owned;
    const pulled = cards
      .filter((c: Card) => c.setId === setId && c.variantPath.name === variant && c.variation === null)
      .sort(compareCards)
      .filter((c) => !taken.has(c.id) && !wanted.has(c.id) && !opts?.left?.includes(c.cardNumber))
      .filter((_, i) => i % every === 0)
      .slice(0, max);
    pulled.forEach((card, i) => {
      const quantities = variant !== null ? BULK_PREMIUM_QUANTITY : opts?.dupes ? BULK_DUPE_QUANTITY : BULK_BASE_QUANTITY;
      const prices = variant === null ? BULK_BASE_PRICE : card.variantPath.type === "Inserts" ? BULK_INSERT_PRICE : BULK_PARALLEL_PRICE;
      nextInRow[row] += 1;
      own(bulkCopyId(row, nextInRow[row]), card.id, {
        quantity: quantities[i % quantities.length],
        condition: i % 7 === 3 ? "Excellent" : "Near Mint",
        location: "Bulk box",
        forSale: true,
        minPrice: prices[i % prices.length],
        acquiredAt: dayIn2025(i + row * 5),
      });
    });
  }
}

let loaded = false;

function load(): void {
  if (loaded) return;
  loaded = true;
  extendCatalog({ teams: TEAMS, brands: BRANDS, sets: [SCORE_1989_FOOTBALL, ...REGGIE_WHITE_SETS] });
  refreshDataIndexes();

  // --- 1989 Score: every card, in its binder, in number order --------------
  binders.push({
    id: SCORE_1989_BINDER_ID,
    kind: "manual",
    name: "'89 Score",
    description: "The whole 1989 Score set, 1 to 330.",
  });
  const today = new Set(SCORE_1989_TODAY);
  for (let n = 1; n <= 330; n++) {
    own(`copy-s89-${String(n).padStart(3, "0")}`, baseCard(SCORE_1989_FOOTBALL_ID, String(n)), {
      condition: "Near Mint",
      location: "Binder shelf",
      binderIds: [SCORE_1989_BINDER_ID],
      acquiredAt: today.has(String(n)) ? "2026-11-08" : dayIn2025(n),
      ...(n === 257 ? { costBasis: 18 } : n === 270 ? { costBasis: 14 } : {}),
    });
  }

  // --- Reggie White, across his career (Main; the rookie in the Slab case) --
  REGGIE_WHITE_SETS.forEach((def, i) => {
    const [number] = def.base[0];
    const rookie = def.set.year === 1986;
    own(`copy-rw-${String(i + 1).padStart(2, "0")}`, baseCard(def.set.id, String(number)), {
      ...(rookie
        ? { graded: { grader: "PSA", grade: "8", cert: "51077342" }, costBasis: 60, binderIds: ["binder-slab-case"] }
        : { condition: "Near Mint", costBasis: 1 }),
      acquiredAt: dayIn2025(40 + i * 3),
      location: rookie ? "Slab case" : "Binder shelf",
    });
  });

  // --- For sale in the Show box: priced dupes over five sets ---------------
  // (With the seed's Yzerman stack, Score Artist's Proof and Skenes auto.)
  const forSale = (id: string, cardId: CardId, minPrice: number | undefined, details: Partial<CopyDetails> = {}) =>
    own(id, cardId, {
      condition: "Near Mint",
      location: "Show box",
      forSale: true,
      acquiredAt: "2026-11-09",
      ...details,
      ...(minPrice === undefined ? {} : { minPrice }),
    });
  forSale("copy-box-01", baseCard(SCORE_1989_FOOTBALL_ID, "270"), 12, { notes: "Dupe from the set build." });
  forSale("copy-box-02", baseCard(SCORE_1989_FOOTBALL_ID, "257"), 15, { notes: "Dupe from the set build." });
  forSale("copy-box-03", baseCard(SCORE_1989_FOOTBALL_ID, "211"), 4, { quantity: 2 });
  forSale("copy-box-04", baseCard("1993-finest-baseball", "2"), 8);
  // No price yet: the sync holds it back until it has one.
  forSale("copy-box-05", baseCard("1993-finest-baseball", "5"), undefined, { condition: "Excellent", acquiredAt: "2026-11-10" });
  // The Finest build's dupes, boxed for eBay a week back: some still need a
  // price, the priced ones a photo, so the dashboard's Sync status holds more
  // of one set back than it shows before "Show all".
  const finestDupes: [string, string, number | undefined][] = [
    ["copy-box-06", "1", undefined],
    ["copy-box-07", "4", 3],
    ["copy-box-08", "6", undefined],
    ["copy-box-09", "7", 3],
    ["copy-box-10", "8", 2],
    ["copy-box-11", "9", undefined],
    ["copy-box-12", "10", 4],
  ];
  for (const [id, n, price] of finestDupes) {
    forSale(id, baseCard("1993-finest-baseball", n), price, { acquiredAt: "2026-11-03" });
  }
  // NEO-759: the cards the Sync status tab's demo shows an error on, each owned (a Show box dupe), so its card panel shows the copy and not "Need it".
  forSale("copy-box-13", variantCard("2024-score-football", "Gold Zone", "301"), 6);
  forSale("copy-box-14", variantCard("2024-topps-chrome-baseball", "Chrome Rookie Autographs", "RA-JH"), 25);
  forSale("copy-box-15", variantCard("1993-finest-baseball", "Refractor", "5"), 9);

  loadBulkBox();
}

load();
