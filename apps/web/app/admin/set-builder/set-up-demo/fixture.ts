/**
 * NEO-681 — the Set Up wizard demo's one fixture (v2).
 *
 * Everything the demo shows is hard-coded here: a modern baseball set with 19
 * inserts and parallels (Base, ten inserts, six Base parallels and two
 * parallels of an insert), each with the checklist section it came from, the
 * BuySportsCards and SportLots sets it links, and what the build will do with
 * it. Players are invented. Nothing here reaches Convex: `demo-client.ts`
 * answers the real components from the store these rows seed.
 *
 * The seeds worth knowing before reading the page:
 *  - Spotlights has no SportLots id (a row either has marketplace ids or it
 *    does not; both behave the same).
 *  - Bowman Scouts Top 100: checklist 100, BuySportsCards 99. It needs Match Cards.
 *  - Base needs Match Cards too (the sources number a few cards differently).
 *  - Pitch Perfect fails its first build, so Try again has something to do.
 *  - The Blue Refractor line fails its first BuySportsCards fetch, so Retry has
 *    something to do.
 *  - Chrome Prospects Gold Refractor /50 is not grouped under its insert yet:
 *    Group Parallels has one thing to place.
 */

export const SET_NAME = "2026 Bowman Chrome";
export const SPORT = "Baseball";
export const YEAR = "2026";
export const MANUFACTURER = "Bowman";

export type RowKind = "base" | "insert" | "baseParallel" | "insertParallel";

export interface SourceSet {
  id: string;
  label: string;
  count: number;
}

export interface VariantRow {
  id: string;
  name: string;
  kind: RowKind;
  /** The variant type it lives under in NB. */
  variantType: "Base" | "Inserts" | "Parallels";
  /** The checklist section it came from, as printed. */
  section: string;
  sectionKey: string;
  checklistCount: number;
  bsc?: SourceSet;
  sl?: SourceSet;
  /** Base for a Base parallel, the insert for an insert's parallel (as grouped at the start). */
  parentId?: string;
  /** The build parks this row for Match Cards instead of building it. */
  matchCards?: boolean;
  /** The first build attempt fails, so Try again has something to do. */
  failsOnce?: boolean;
  /** The first BuySportsCards fetch fails, so Retry has something to do. */
  bscFailsOnce?: boolean;
  /** The card-number prefix the row's cards wear. */
  prefix?: string;
  /** Feature values the row stores itself (the rest copy down from the set). */
  features?: Record<string, string>;
}

const src = (id: string, label: string, count: number): SourceSet => ({ id, label, count });

export const ROWS: readonly VariantRow[] = [
  {
    id: "base",
    name: "Base",
    kind: "base",
    variantType: "Base",
    section: "Base Set",
    sectionKey: "s-base",
    checklistCount: 100,
    bsc: src("7311204", "2026 Bowman Chrome Baseball", 100),
    sl: src("481202", "2026 Bowman Chrome", 100),
    matchCards: true,
  },
  {
    id: "prospects",
    name: "Chrome Prospects",
    kind: "insert",
    variantType: "Inserts",
    section: "Chrome Prospects",
    sectionKey: "s-prospects",
    checklistCount: 150,
    bsc: src("7311207", "2026 Bowman Chrome Prospects", 150),
    sl: src("481206", "2026 Bowman Chrome Prospects", 150),
    prefix: "BCP-",
    features: { isProspect: "true" },
  },
  {
    id: "autos",
    name: "Chrome Prospect Autographs",
    kind: "insert",
    variantType: "Inserts",
    section: "Chrome Prospect Autographs",
    sectionKey: "s-autos",
    checklistCount: 60,
    bsc: src("7311211", "2026 Bowman Chrome Prospect Autographs", 60),
    sl: src("481210", "2026 Bowman Chrome Prospect Autographs", 60),
    prefix: "CPA-",
    features: { isProspect: "true", autographed: "On Card", autographFormat: "On Card" },
  },
  {
    id: "spotlights",
    name: "Spotlights",
    kind: "insert",
    variantType: "Inserts",
    section: "Spotlights",
    sectionKey: "s-spotlights",
    checklistCount: 25,
    bsc: src("7311215", "2026 Bowman Chrome Spotlights", 25),
    prefix: "SP-",
  },
  {
    id: "pitch",
    name: "Pitch Perfect",
    kind: "insert",
    variantType: "Inserts",
    section: "Pitch Perfect",
    sectionKey: "s-pitch",
    checklistCount: 30,
    bsc: src("7311219", "2026 Bowman Chrome Pitch Perfect", 30),
    sl: src("481214", "2026 Bowman Chrome Pitch Perfect", 30),
    prefix: "PP-",
    failsOnce: true,
  },
  {
    id: "scouts",
    name: "Bowman Scouts Top 100",
    kind: "insert",
    variantType: "Inserts",
    section: "Bowman Scouts Top 100",
    sectionKey: "s-scouts",
    checklistCount: 100,
    bsc: src("7311223", "2026 Bowman Chrome Scouts Top 100", 99),
    sl: src("481218", "2026 Bowman Chrome Scouts Top 100", 100),
    prefix: "BTP-",
    matchCards: true,
  },
  {
    id: "retro",
    name: "Retro Futures",
    kind: "insert",
    variantType: "Inserts",
    section: "Retro Futures",
    sectionKey: "s-retro",
    checklistCount: 25,
    bsc: src("7311227", "2026 Bowman Chrome Retro Futures", 25),
    sl: src("481222", "2026 Bowman Chrome Retro Futures", 25),
    prefix: "RF-",
  },
  {
    id: "heroes",
    name: "Home Field Heroes",
    kind: "insert",
    variantType: "Inserts",
    section: "Home Field Heroes",
    sectionKey: "s-heroes",
    checklistCount: 30,
    bsc: src("7311231", "2026 Bowman Chrome Home Field Heroes", 30),
    sl: src("481226", "2026 Bowman Chrome Home Field Heroes", 30),
    prefix: "HFH-",
  },
  {
    id: "reports",
    name: "Scouting Reports",
    kind: "insert",
    variantType: "Inserts",
    section: "Scouting Reports",
    sectionKey: "s-reports",
    checklistCount: 40,
    bsc: src("7311235", "2026 Bowman Chrome Scouting Reports", 40),
    sl: src("481230", "2026 Bowman Chrome Scouting Reports", 40),
    prefix: "SR-",
  },
  {
    id: "draft",
    name: "Draft Night",
    kind: "insert",
    variantType: "Inserts",
    section: "Draft Night",
    sectionKey: "s-draft",
    checklistCount: 20,
    bsc: src("7311239", "2026 Bowman Chrome Draft Night", 20),
    sl: src("481234", "2026 Bowman Chrome Draft Night", 20),
    prefix: "DN-",
  },
  {
    id: "lights",
    name: "Under the Lights",
    kind: "insert",
    variantType: "Inserts",
    section: "Under the Lights",
    sectionKey: "s-lights",
    checklistCount: 50,
    bsc: src("7311243", "2026 Bowman Chrome Under the Lights", 50),
    sl: src("481238", "2026 Bowman Chrome Under the Lights", 50),
    prefix: "UTL-",
  },
  {
    id: "refractor",
    name: "Refractor",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Refractor",
    sectionKey: "s-refractor",
    checklistCount: 100,
    bsc: src("7311301", "2026 Bowman Chrome Refractor", 100),
    sl: src("481301", "2026 Bowman Chrome Refractor", 100),
    parentId: "base",
  },
  {
    id: "blue",
    name: "Blue Refractor /150",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Blue Refractor /150",
    sectionKey: "s-blue",
    checklistCount: 100,
    bsc: src("7311302", "2026 Bowman Chrome Blue Refractor", 100),
    sl: src("481302", "2026 Bowman Chrome Blue Refractor", 100),
    parentId: "base",
    bscFailsOnce: true,
  },
  {
    id: "green",
    name: "Green Refractor /99",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Green Refractor /99",
    sectionKey: "s-green",
    checklistCount: 100,
    bsc: src("7311303", "2026 Bowman Chrome Green Refractor", 100),
    sl: src("481303", "2026 Bowman Chrome Green Refractor", 100),
    parentId: "base",
  },
  {
    id: "gold",
    name: "Gold Refractor /50",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Gold Refractor /50",
    sectionKey: "s-gold",
    checklistCount: 100,
    bsc: src("7311304", "2026 Bowman Chrome Gold Refractor", 100),
    sl: src("481304", "2026 Bowman Chrome Gold Refractor", 100),
    parentId: "base",
  },
  {
    id: "orange",
    name: "Orange Refractor /25",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Orange Refractor /25",
    sectionKey: "s-orange",
    checklistCount: 100,
    bsc: src("7311305", "2026 Bowman Chrome Orange Refractor", 100),
    sl: src("481305", "2026 Bowman Chrome Orange Refractor", 100),
    parentId: "base",
  },
  {
    id: "red",
    name: "Red Refractor /5",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Red Refractor /5",
    sectionKey: "s-red",
    checklistCount: 100,
    bsc: src("7311306", "2026 Bowman Chrome Red Refractor", 100),
    sl: src("481306", "2026 Bowman Chrome Red Refractor", 100),
    parentId: "base",
  },
  {
    id: "prospects-refractor",
    name: "Chrome Prospects Refractor",
    kind: "insertParallel",
    variantType: "Inserts",
    section: "Chrome Prospects Refractor",
    sectionKey: "s-prospects-refractor",
    checklistCount: 150,
    bsc: src("7311401", "2026 Bowman Chrome Prospects Refractor", 150),
    sl: src("481401", "2026 Bowman Chrome Prospects Refractor", 150),
    parentId: "prospects",
    prefix: "BCP-",
    features: { isProspect: "true" },
  },
  {
    id: "prospects-gold",
    name: "Chrome Prospects Gold Refractor /50",
    kind: "insertParallel",
    variantType: "Inserts",
    section: "Chrome Prospects Gold Refractor /50",
    sectionKey: "s-prospects-gold",
    checklistCount: 150,
    bsc: src("7311402", "2026 Bowman Chrome Prospects Gold Refractor", 150),
    sl: src("481402", "2026 Bowman Chrome Prospects Gold Refractor", 150),
    parentId: "prospects",
    prefix: "BCP-",
    features: { isProspect: "true" },
  },
];

export const ROW_BY_ID: ReadonlyMap<string, VariantRow> = new Map(ROWS.map((r) => [r.id, r]));

export function rowName(id: string): string {
  return ROW_BY_ID.get(id)?.name ?? id;
}

/** The rows that build: Base, the inserts and every parallel. */
export const BUILD_ROWS: readonly VariantRow[] = ROWS;

/** The Reconcile Inserts dialog's rows: inserts, and the parallels of an insert before they are grouped. */
export const INSERT_SIDE_ROWS: readonly VariantRow[] = ROWS.filter(
  (r) => r.kind === "insert" || r.kind === "insertParallel",
);

/** The Reconcile Parallels dialog's rows: the parallels of Base. */
export const PARALLEL_SIDE_ROWS: readonly VariantRow[] = ROWS.filter((r) => r.kind === "baseParallel");

/** The parallels of an insert that Group Parallels places; Gold starts top-level. */
export const INITIALLY_GROUPED: Readonly<Record<string, string | null>> = {
  "prospects-refractor": "prospects",
  "prospects-gold": null,
};

export const CHECKLIST_FILE = {
  fileName: "2026-bowman-chrome-checklist.xlsx",
  sectionCount: ROWS.length,
  rowCount: ROWS.reduce((sum, r) => sum + r.checklistCount, 0),
  byteSize: 214_000,
};

/** The set's own stored features: what every row copies down at creation. */
export const SET_FEATURES: Readonly<Record<string, string>> = {
  era: "Modern",
  season: "2026",
  releaseDate: "Jul 15, 2026",
};

// ---------------------------------------------------------------------------
// The marketplaces' cards (the real CardPairingModal's input)
// ---------------------------------------------------------------------------

const FIRST = [
  "Mason", "Dario", "Tobias", "Rafael", "Elias", "Jun", "Corey", "Nolan", "Isaiah", "Pedro",
  "Anders", "Luther", "Wyatt", "Kenji", "Silas", "Mateo", "Hollis", "Jonah", "Emilio", "Thaddeus",
  "Cormac", "Leif", "Ansel", "Dominic", "Rowan", "Beckett", "Calvin", "Desmond", "Everett", "Felix",
];
const LAST = [
  "Okafor", "Venn", "Lindqvist", "Quintero", "Whitcomb", "Takahashi", "Bellamy", "Fairweather",
  "Montrose", "Valenzuela", "Fiske", "Brandt", "Delacroix", "Moriyama", "Abernathy", "Salcedo",
  "Granger", "Whitlock", "Aldana", "Kowalczyk", "Brennan", "Halvorsen", "Pemberton", "Castellano",
  "Rutherford", "Nakamura", "Oyelaran", "Santangelo", "Ferreira", "Hargrove",
];

/** The nth invented player: 30 firsts against 30 lasts, no repeats under 900. */
export function playerName(n: number): string {
  return `${FIRST[n % FIRST.length]} ${LAST[(n * 7 + Math.floor(n / FIRST.length)) % LAST.length]}`;
}

export interface PairCardSeed {
  n: string;
  name: string;
  /** Both marketplaces carry it. */
  confidence?: number;
  /** The sources number it differently (BSC / SportLots). */
  numbers?: { bsc: string; sportlots: string };
  /** Only one marketplace has it. */
  only?: "bsc" | "sl";
}

/**
 * The cards Match Cards pairs for a row that needs it. Base: 100 on each side,
 * 92 paired (4 of them with numbers that differ), 8 left on each. Scouts: 99
 * on BuySportsCards, 100 on SportLots.
 */
export function matchSeeds(rowId: string): readonly PairCardSeed[] {
  if (rowId === "base") {
    const seeds: PairCardSeed[] = [];
    const loose = new Set([34, 57, 63, 80]);
    for (let n = 1; n <= 92; n += 1) {
      const name = playerName(n);
      if (loose.has(n)) {
        seeds.push({
          n: String(n),
          name,
          confidence: 0.82,
          numbers: { bsc: `BC-${n}`, sportlots: n === 57 ? "57a" : String(n) },
        });
      } else seeds.push({ n: String(n), name });
    }
    // Each source lists eight cards the other does not: 100 on each side.
    for (let n = 93; n <= 100; n += 1) {
      seeds.push({ n: String(n), name: playerName(n + 100), only: "bsc" });
      seeds.push({ n: String(n), name: playerName(n + 200), only: "sl" });
    }
    return seeds;
  }
  if (rowId === "scouts") {
    const seeds: PairCardSeed[] = [];
    for (let n = 1; n <= 94; n += 1) seeds.push({ n: `BTP-${n}`, name: playerName(n + 40) });
    for (let n = 95; n <= 99; n += 1) seeds.push({ n: `BTP-${n}`, name: playerName(n + 300), only: "bsc" });
    for (let n = 95; n <= 100; n += 1) seeds.push({ n: `BTP-${n}`, name: playerName(n + 400), only: "sl" });
    return seeds;
  }
  return [];
}
