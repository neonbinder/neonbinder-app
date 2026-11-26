/**
 * NEO-681 — the Set Up wizard demo's one fixture.
 *
 * Everything the demo shows is hard-coded here: a modern baseball set with 14
 * variant types (Base, five inserts, six Base parallels and two parallels of an
 * insert), each with the checklist section it came from, the BuySportsCards and
 * SportLots sets it links, and what the build will do with it. Players are
 * invented. Nothing here reaches Convex; the page is a vision prototype.
 *
 * The seeds worth knowing before reading the page:
 *  - Spotlights has no SportLots id (a row either has marketplace ids or it
 *    does not; both behave the same).
 *  - Bowman Scouts Top 100: checklist 100, BuySportsCards 99. It parks.
 *  - Base parks too (the sources number its cards differently).
 *  - Pitch Perfect fails its first build, so Retry has something to do.
 *  - Chrome Prospects Gold Refractor /50 is not grouped under its insert yet:
 *    the one blocker on Review & Go.
 */

export const SET_TITLE = "2026 Bowman Chrome Baseball";
export const SET_SHORT = "2026 Bowman Chrome";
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
  /** Base for a Base parallel, the insert for an insert's parallel. */
  parentId?: string;
  /** Pink cards the build leaves on this row once it is built (after matching, if it parks). */
  pinks: number;
  /** The build parks this row for Match Cards instead of building it. */
  parks?: boolean;
  /** The first build attempt fails, so Retry has something to do. */
  failsOnce?: boolean;
}

const bsc = (id: string, label: string, count: number): SourceSet => ({ id, label, count });
const sl = (id: string, label: string, count: number): SourceSet => ({ id, label, count });

export const ROWS: readonly VariantRow[] = [
  {
    id: "base",
    name: "Base",
    kind: "base",
    variantType: "Base",
    section: "Base Set",
    sectionKey: "s-base",
    checklistCount: 100,
    bsc: bsc("7311204", "2026 Bowman Chrome Baseball", 100),
    sl: sl("481202", "2026 Bowman Chrome", 100),
    pinks: 7,
    parks: true,
  },
  {
    id: "prospects",
    name: "Chrome Prospects",
    kind: "insert",
    variantType: "Inserts",
    section: "Chrome Prospects",
    sectionKey: "s-prospects",
    checklistCount: 150,
    bsc: bsc("7311207", "2026 Bowman Chrome Prospects", 150),
    sl: sl("481206", "2026 Bowman Chrome Prospects", 150),
    pinks: 2,
  },
  {
    id: "autos",
    name: "Chrome Prospect Autographs",
    kind: "insert",
    variantType: "Inserts",
    section: "Chrome Prospect Autographs",
    sectionKey: "s-autos",
    checklistCount: 60,
    bsc: bsc("7311211", "2026 Bowman Chrome Prospect Autographs", 60),
    sl: sl("481210", "2026 Bowman Chrome Prospect Autographs", 60),
    pinks: 3,
  },
  {
    id: "spotlights",
    name: "Spotlights",
    kind: "insert",
    variantType: "Inserts",
    section: "Spotlights",
    sectionKey: "s-spotlights",
    checklistCount: 25,
    bsc: bsc("7311215", "2026 Bowman Chrome Spotlights", 25),
    pinks: 0,
  },
  {
    id: "pitch",
    name: "Pitch Perfect",
    kind: "insert",
    variantType: "Inserts",
    section: "Pitch Perfect",
    sectionKey: "s-pitch",
    checklistCount: 30,
    bsc: bsc("7311219", "2026 Bowman Chrome Pitch Perfect", 30),
    sl: sl("481214", "2026 Bowman Chrome Pitch Perfect", 30),
    pinks: 0,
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
    bsc: bsc("7311223", "2026 Bowman Chrome Scouts Top 100", 99),
    sl: sl("481218", "2026 Bowman Chrome Scouts Top 100", 100),
    pinks: 0,
    parks: true,
  },
  {
    id: "refractor",
    name: "Refractor",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Refractor",
    sectionKey: "s-refractor",
    checklistCount: 100,
    bsc: bsc("7311301", "2026 Bowman Chrome Refractor", 100),
    sl: sl("481301", "2026 Bowman Chrome Refractor", 100),
    parentId: "base",
    pinks: 0,
  },
  {
    id: "blue",
    name: "Blue Refractor /150",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Blue Refractor /150",
    sectionKey: "s-blue",
    checklistCount: 100,
    bsc: bsc("7311302", "2026 Bowman Chrome Blue Refractor", 100),
    sl: sl("481302", "2026 Bowman Chrome Blue Refractor", 100),
    parentId: "base",
    pinks: 0,
  },
  {
    id: "green",
    name: "Green Refractor /99",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Green Refractor /99",
    sectionKey: "s-green",
    checklistCount: 100,
    bsc: bsc("7311303", "2026 Bowman Chrome Green Refractor", 100),
    sl: sl("481303", "2026 Bowman Chrome Green Refractor", 100),
    parentId: "base",
    pinks: 0,
  },
  {
    id: "gold",
    name: "Gold Refractor /50",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Gold Refractor /50",
    sectionKey: "s-gold",
    checklistCount: 100,
    bsc: bsc("7311304", "2026 Bowman Chrome Gold Refractor", 100),
    sl: sl("481304", "2026 Bowman Chrome Gold Refractor", 100),
    parentId: "base",
    pinks: 0,
  },
  {
    id: "orange",
    name: "Orange Refractor /25",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Orange Refractor /25",
    sectionKey: "s-orange",
    checklistCount: 100,
    bsc: bsc("7311305", "2026 Bowman Chrome Orange Refractor", 100),
    sl: sl("481305", "2026 Bowman Chrome Orange Refractor", 100),
    parentId: "base",
    pinks: 0,
  },
  {
    id: "red",
    name: "Red Refractor /5",
    kind: "baseParallel",
    variantType: "Parallels",
    section: "Base Red Refractor /5",
    sectionKey: "s-red",
    checklistCount: 100,
    bsc: bsc("7311306", "2026 Bowman Chrome Red Refractor", 100),
    sl: sl("481306", "2026 Bowman Chrome Red Refractor", 100),
    parentId: "base",
    pinks: 0,
  },
  {
    id: "prospects-refractor",
    name: "Chrome Prospects Refractor",
    kind: "insertParallel",
    variantType: "Inserts",
    section: "Chrome Prospects Refractor",
    sectionKey: "s-prospects-refractor",
    checklistCount: 150,
    bsc: bsc("7311401", "2026 Bowman Chrome Prospects Refractor", 150),
    sl: sl("481401", "2026 Bowman Chrome Prospects Refractor", 150),
    parentId: "prospects",
    pinks: 0,
  },
  {
    id: "prospects-gold",
    name: "Chrome Prospects Gold Refractor /50",
    kind: "insertParallel",
    variantType: "Inserts",
    section: "Chrome Prospects Gold Refractor /50",
    sectionKey: "s-prospects-gold",
    checklistCount: 150,
    bsc: bsc("7311402", "2026 Bowman Chrome Prospects Gold Refractor", 150),
    sl: sl("481402", "2026 Bowman Chrome Prospects Gold Refractor", 150),
    parentId: "prospects",
    pinks: 0,
  },
];

export const ROW_BY_ID: ReadonlyMap<string, VariantRow> = new Map(ROWS.map((r) => [r.id, r]));

export function rowName(id: string): string {
  return ROW_BY_ID.get(id)?.name ?? id;
}

/** The inserts a parallel may be grouped under (Group Parallels' right pane). */
export const INSERT_PARENTS: readonly VariantRow[] = ROWS.filter((r) => r.kind === "insert");

/** Insert-level rows the Group Parallels step places: grouped under an insert, or top-level. */
export const INSERT_PARALLELS: readonly VariantRow[] = ROWS.filter((r) => r.kind === "insertParallel");

/** Where each insert's parallel sits when the demo opens: Gold is still top-level. */
export const INITIAL_GROUPING: Readonly<Record<string, string | null>> = {
  "prospects-refractor": "prospects",
  "prospects-gold": null,
};

export const CHECKLIST_FILE = {
  fileName: "2026-bowman-chrome-checklist.xlsx",
  uploaded: "Uploaded Nov 18, 2026",
};

/** Total checklist rows across every section. */
export const CHECKLIST_ROWS = ROWS.reduce((sum, r) => sum + r.checklistCount, 0);

// ---------------------------------------------------------------------------
// Attributes
// ---------------------------------------------------------------------------

/**
 * The columns the grid shows: the attributes SetAttributesPanel edits at a set
 * or a variant (Team, Player on every card, No Team for new cards here, Card
 * prefix, the Features grid's autograph, short print, prospect, relic, release
 * date and total cards). Print run is a card-level field there, so it is not a
 * column.
 */
export type AttrKey =
  | "team"
  | "player"
  | "noTeam"
  | "prefix"
  | "autographed"
  | "autographFormat"
  | "shortPrint"
  | "prospect"
  | "relic"
  | "releaseDate"
  | "totalCards";

export type AttrValue = string | boolean;
export type AttrValues = Partial<Record<AttrKey, AttrValue>>;

export interface AttrColumn {
  key: AttrKey;
  /** The panel's own label. */
  label: string;
  kind: "text" | "toggle" | "choice";
  options?: readonly string[];
}

export const ATTR_COLUMNS: readonly AttrColumn[] = [
  { key: "team", label: "Team", kind: "text" },
  { key: "player", label: "Player on every card", kind: "text" },
  { key: "noTeam", label: "No Team for new cards here", kind: "toggle" },
  { key: "prefix", label: "Card prefix", kind: "text" },
  { key: "autographed", label: "Autographed", kind: "choice", options: ["None", "On Card", "Sticker/Label"] },
  { key: "autographFormat", label: "Autograph format", kind: "choice", options: ["", "On Card", "Sticker/Label"] },
  { key: "shortPrint", label: "Short Print", kind: "choice", options: ["None", "SP", "SSP"] },
  { key: "prospect", label: "Prospect Card", kind: "toggle" },
  { key: "relic", label: "Memorabilia Relic", kind: "toggle" },
  { key: "releaseDate", label: "Release Date", kind: "text" },
  { key: "totalCards", label: "Total Cards", kind: "text" },
];

export const SET_ATTRS: AttrValues = {
  team: "",
  player: "",
  noTeam: false,
  prefix: "",
  autographed: "None",
  autographFormat: "",
  shortPrint: "None",
  prospect: false,
  relic: false,
  releaseDate: "Jul 15, 2026",
  totalCards: "",
};

/** What each row stores itself; everything else it takes from its parent, then the set. */
export const ROW_ATTRS: Readonly<Record<string, AttrValues>> = {
  prospects: { prefix: "BCP-", prospect: true },
  autos: { prefix: "CPA-", prospect: true, autographed: "On Card", autographFormat: "On Card" },
  spotlights: { prefix: "SP-" },
  pitch: { prefix: "PP-" },
  scouts: { prefix: "BTP-" },
  orange: { shortPrint: "SSP" },
  red: { shortPrint: "SSP" },
};

// ---------------------------------------------------------------------------
// Match Cards (the real CardPairingModal's hard-coded cards)
// ---------------------------------------------------------------------------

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

export const MATCH_SEEDS: Readonly<Record<string, readonly PairCardSeed[]>> = {
  base: [
    { n: "1", name: "Mason Okafor" },
    { n: "2", name: "Dario Venn" },
    { n: "3", name: "Tobias Lindqvist" },
    { n: "4", name: "Rafael Quintero" },
    { n: "5", name: "Elias Whitcomb" },
    { n: "6", name: "Jun Takahashi" },
    { n: "34", name: "Corey Bellamy", confidence: 0.82, numbers: { bsc: "BC-34", sportlots: "34" } },
    { n: "57", name: "Nolan Fairweather", confidence: 0.82, numbers: { bsc: "BC-57", sportlots: "57a" } },
    { n: "71", name: "Isaiah Montrose", only: "bsc" },
    { n: "88", name: "Pedro Valenzuela", only: "bsc" },
    { n: "OV-ANFI", name: "Anders Fiske", only: "sl" },
    { n: "92", name: "Luther Brandt", only: "sl" },
  ],
  scouts: [
    { n: "1", name: "Wyatt Delacroix" },
    { n: "2", name: "Kenji Moriyama" },
    { n: "3", name: "Silas Abernathy" },
    { n: "4", name: "Mateo Salcedo" },
    { n: "99", name: "Hollis Granger", only: "sl" },
    { n: "100", name: "Jonah Whitlock", only: "sl" },
  ],
};

// ---------------------------------------------------------------------------
// Tidy Up (the stand-in walk)
// ---------------------------------------------------------------------------

export interface TidyCard {
  id: string;
  line: string;
  note: string;
}

export interface TidyStep {
  key: string;
  subtitle: string;
  question: string;
  cards: readonly TidyCard[];
  choices: readonly string[];
}

export const TIDY_STEPS: readonly TidyStep[] = [
  {
    key: "no-team",
    subtitle: "Cards with no team",
    question: "Which team does each card wear?",
    choices: ["Padres", "Tigers", "Mariners", "No Team"],
    cards: [
      { id: "t1", line: "#71 Isaiah Montrose", note: "Chrome Prospects. Listed as: San Diego" },
      { id: "t2", line: "#88 Pedro Valenzuela", note: "Base. Played for Detroit 2023 to 2026" },
      { id: "t3", line: "#CP-14 Tobias Lindqvist", note: "Chrome Prospects. Seattle farm system" },
      { id: "t4", line: "#CPA-9 Jun Takahashi", note: "Prospect Autographs. No team named" },
      { id: "t5", line: "#CPA-22 Elias Whitcomb", note: "Prospect Autographs. No team named" },
    ],
  },
  {
    key: "new-team",
    subtitle: "New team",
    question: "Add Hartford Yard Goats to NeonBinder?",
    choices: ["Add team", "Leave off the cards"],
    cards: [
      { id: "n1", line: "#CP-31 Rafael Quintero", note: "Chrome Prospects. Team printed: Hartford Yard Goats" },
      { id: "n2", line: "#CPA-4 Dario Venn", note: "Prospect Autographs. Team printed: Hartford Yard Goats" },
    ],
  },
  {
    key: "same-name",
    subtitle: "Same-name player",
    question: "Which Will Smith is on these cards?",
    choices: ["Will Smith (C, Dodgers)", "Will Smith (P, Braves)"],
    cards: [
      { id: "s1", line: "#57 Will Smith", note: "Base. Catcher on the checklist" },
      { id: "s2", line: "#BCP-77 Will Smith", note: "Chrome Prospects. Position not printed" },
    ],
  },
  {
    key: "checklist",
    subtitle: "Checklist says otherwise",
    question: "Keep the marketplace name or the checklist's?",
    choices: ["Marketplace name", "Checklist name"],
    cards: [
      { id: "c1", line: "#34 Corey Bellamy", note: "Checklist reads Cory Bellamy" },
      { id: "c2", line: "#CPA-18 Anders Fiske", note: "Checklist reads Anders Fisk" },
      { id: "c3", line: "#CP-60 Luther Brandt", note: "Checklist adds a second player" },
    ],
  },
];

export const TIDY_TOTAL_CARDS = TIDY_STEPS.reduce((sum, s) => sum + s.cards.length, 0);
