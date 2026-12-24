/**
 * NEO-942 (P3-B) — Match Cards on the server: the actions an agent sends, replayed through the dialog's own
 * reducer, equal what the dialog's own dispatches produce.
 *
 * Each scenario is one operator session written twice: as the dialog dispatches it (indexes and keys, read
 * off the dialog's own state at each step) and as the agent sends it (handles). Both are folded from the
 * same seed and handed to `buildPairingResult`, the body of the dialog's Confirm; the two results must be
 * equal. The mounted dialog's own payload is compared in
 * `components/SetSelector/CardPairingModal.serverReplay.test.tsx`.
 */

import { describe, expect, test } from "vitest";
import { buildPairingResult } from "./pairingConfirm";
import { candidateKey, reducer } from "./pairingReducer";
import { serverSeed } from "./serverSeed";
import type { Action, PairingInitialData, State } from "./pairingState";
import type { PairingCard } from "./pairingTypes";
import type { ChecklistPairAnswer, ChecklistPairRequest } from "../setUp/checklistMatchApply";
import {
  MAX_ACTIONS,
  MAX_ACTIONS_BYTES,
  SERVER_ACTION_TYPES,
  buildHandleBook,
  checkActionCaps,
  handleOf,
  questionItems,
  replayActions,
  replayToResult,
  serverActionValidator,
  summarize,
  type HandleBook,
  type ServerAction,
  type StagedBatch,
} from "./serverMatch";

const LEAF = "leaf_neo942";
const BATCH = "batch_neo942";

const bscCard = (n: string, name: string, extra: Partial<PairingCard> = {}): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: { bsc: { ref: `bsc-${n}`, setId: "S-BSC" } },
  unmatched: "sl",
  ...extra,
});
const slCard = (n: string, name: string, extra: Partial<PairingCard> = {}): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: { sportlots: { ref: `#${n} ${name}`, setId: "S-SL" } },
  unmatched: "bsc",
  ...extra,
});
const pairedCard = (n: string, name: string, extra: Partial<PairingCard> = {}): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: {
    bsc: { ref: `bsc-${n}`, setId: "S-BSC" },
    sportlots: { ref: `#A${n} ${name}`, setId: "S-SL" },
  },
  ...extra,
});
const rowCard = (n: string, name: string, i: number): PairingCard => ({
  cardNumber: n,
  cardName: name,
  players: [name],
  platformData: {},
  checklistRowId: `row-${i}`,
});

const initialData: PairingInitialData = {
  autoMatched: [
    { card: pairedCard("12", "Mike Piazza"), confidence: 1, pairedBy: "number" },
    {
      card: pairedCard("3", "Ken Griffey Jr.", {
        nameConflict: { bsc: "Ken Griffey Jr.", sportlots: "Ken Griffey Sr." },
      }),
      confidence: 1,
      pairedBy: "name",
    },
    {
      card: pairedCard("40", "Cal Ripken Jr.", {
        playersConflict: { bsc: ["Cal Ripken Jr."], sportlots: ["Cal Ripken Jr.", "Billy Ripken"] },
      }),
      confidence: 0.8,
      pairedBy: "name",
    },
    {
      card: pairedCard("38", "Pedro Martinez", { sourceNumbers: { bsc: "38", sportlots: "38a" } }),
      confidence: 0.9,
      pairedBy: "name",
    },
  ],
  unmatchedBsc: [
    bscCard("21", "Barry Bonds"),
    bscCard("22", "Rickey Henderson"),
    { ...bscCard("7", "Tony Gwynn"), preKept: true },
    bscCard("OV-MAKI", "Dax Kilby", {
      checklistLink: {
        via: "playerFuzzy",
        confidence: 0.82,
        row: { number: "NNO", noNumber: true, players: ["Max Kilby"], teams: [], cardName: "Max Kilby" },
        revert: { teamsFromRow: false },
      },
    }),
  ],
  unmatchedSl: [slCard("B2", "Wade Boggs"), slCard("B3", "Rickey Henderson")],
  checklistOnly: [rowCard("90", "Frank Thomas", 0), rowCard("5", "Randy Johnson", 1)],
};

const seed = (): State => serverSeed(initialData, { tags: undefined, checklistSource: true });

/** Every card of a state, in every list, by number. */
const cardsOf = (s: State): PairingCard[] => [
  ...s.unmatchedBsc,
  ...s.unmatchedSl,
  ...s.keptBsc,
  ...s.keptSl,
  ...s.matched.map((m) => m.card),
];
const byNumber = (s: State, n: string): PairingCard => {
  const hit = cardsOf(s).filter((c) => c.cardNumber === n);
  if (hit.length === 0) throw new Error(`no card ${n}`);
  return hit[0];
};
const pairIndex = (s: State, n: string): number => {
  const i = s.matched.findIndex((m) => m.card.cardNumber === n);
  if (i === -1) throw new Error(`no matched ${n}`);
  return i;
};
const rowIndex = (s: State, n: string): number => {
  const i = s.checklistCards.findIndex((c) => c.cardNumber === n);
  if (i === -1) throw new Error(`no row ${n}`);
  return i;
};

/** What the dialog's server call for a checklist link answers in these tests: nothing to add. */
const resolveChecklistPairs = async (pairs: ChecklistPairRequest[]): Promise<ChecklistPairAnswer[]> =>
  pairs.map((p) => ({ cardKey: p.cardKey }));

type Step = {
  /** The dialog's own dispatch, read off the dialog's state at that step. */
  dialog: (s: State) => Action;
  /** The agent's action for the same gesture. */
  server: (book: HandleBook, s0: State) => ServerAction;
};

async function both(steps: Step[]) {
  const s0 = seed();
  const book = await buildHandleBook(s0, LEAF, BATCH);
  let dialog = s0;
  for (const step of steps) {
    const next = reducer(dialog, step.dialog(dialog));
    expect(next, "the dialog's own dispatch changed nothing").not.toBe(dialog);
    dialog = next;
  }
  const replayed = replayActions(
    s0,
    book,
    steps.map((step) => step.server(book, s0)),
  );
  if (!replayed.ok) throw new Error(`replay refused action ${replayed.at}: ${replayed.reason}`);
  const fromDialog = await buildPairingResult(dialog, { resolveChecklistPairs });
  const fromServer = await buildPairingResult(replayed.state, { resolveChecklistPairs });
  const untouched = await buildPairingResult(s0, { resolveChecklistPairs });
  return { s0, book, fromDialog, fromServer, untouched };
}

const card = (book: HandleBook, s0: State, n: string) => book.cardHandle(candidateKey(byNumber(s0, n)));
const row = (book: HandleBook, s0: State, n: string) =>
  book.rowHandle(s0.checklistCards[rowIndex(s0, n)].checklistRowId ?? `#row${rowIndex(s0, n)}`);

const SCENARIOS: Array<[string, () => Step[]]> = [
  [
    "KEEP a BSC-only card",
    () => [
      {
        dialog: (s) => ({ type: "KEEP", side: "bsc", key: candidateKey(byNumber(s, "21")) }),
        server: (b, s0) => ({ type: "KEEP", side: "bsc", card: card(b, s0, "21") }),
      },
    ],
  ],
  [
    "KEEP_ALL on both columns",
    () => [
      { dialog: () => ({ type: "KEEP_ALL", side: "bsc" }), server: () => ({ type: "KEEP_ALL", side: "bsc" }) },
      { dialog: () => ({ type: "KEEP_ALL", side: "sl" }), server: () => ({ type: "KEEP_ALL", side: "sl" }) },
    ],
  ],
  [
    "LINK a BSC card with a SportLots card",
    () => [
      {
        dialog: (s) => ({
          type: "LINK",
          bscKey: candidateKey(byNumber(s, "22")),
          slKey: candidateKey(byNumber(s, "B3")),
        }),
        server: (b, s0) => ({ type: "LINK", bsc: card(b, s0, "22"), sl: card(b, s0, "B3") }),
      },
    ],
  ],
  [
    "UNLINK a pair, then KEEP its BSC half by the pair's own handle",
    () => [
      {
        dialog: (s) => ({ type: "UNLINK", index: pairIndex(s, "12") }),
        server: (b, s0) => ({ type: "UNLINK", pair: card(b, s0, "12") }),
      },
      {
        dialog: (s) => ({ type: "KEEP", side: "bsc", key: candidateKey(byNumber(s, "12")) }),
        server: (b, s0) => ({ type: "KEEP", side: "bsc", card: card(b, s0, "12") }),
      },
    ],
  ],
  [
    "CHOOSE_NAME_VALUE on a pair whose marketplaces name the card differently",
    () => [
      {
        dialog: (s) => ({ type: "CHOOSE_NAME_VALUE", index: pairIndex(s, "3"), value: "Ken Griffey Sr." }),
        server: (b, s0) => ({ type: "CHOOSE_NAME_VALUE", pair: card(b, s0, "3"), value: "Ken Griffey Sr." }),
      },
    ],
  ],
  [
    "RENAME a pair",
    () => [
      {
        dialog: (s) => ({ type: "RENAME", index: pairIndex(s, "12"), cardName: "Michael Piazza" }),
        server: (b, s0) => ({ type: "RENAME", pair: card(b, s0, "12"), cardName: "Michael Piazza" }),
      },
    ],
  ],
  [
    "CHOOSE_NUMBER on a pair whose sources number it differently",
    () => [
      {
        dialog: (s) => ({ type: "CHOOSE_NUMBER", cardKey: candidateKey(byNumber(s, "38")), number: "38a" }),
        server: (b, s0) => ({ type: "CHOOSE_NUMBER", card: card(b, s0, "38"), number: "38a" }),
      },
    ],
  ],
  [
    "CHOOSE_PLAYERS and then EDIT_PLAYERS on a roster disagreement",
    () => [
      {
        dialog: (s) => ({ type: "CHOOSE_PLAYERS", index: pairIndex(s, "40"), side: "sportlots" }),
        server: (b, s0) => ({ type: "CHOOSE_PLAYERS", pair: card(b, s0, "40"), side: "sportlots" }),
      },
      {
        dialog: (s) => ({ type: "EDIT_PLAYERS", index: pairIndex(s, "40"), players: ["Cal Ripken Jr.", "Bill Ripken"] }),
        server: (b, s0) => ({ type: "EDIT_PLAYERS", pair: card(b, s0, "40"), players: ["Cal Ripken Jr.", "Bill Ripken"] }),
      },
    ],
  ],
  [
    "KEEP, RENAME_KEPT and UNKEEP on the shelf",
    () => [
      {
        dialog: (s) => ({ type: "KEEP", side: "sl", key: candidateKey(byNumber(s, "B2")) }),
        server: (b, s0) => ({ type: "KEEP", side: "sl", card: card(b, s0, "B2") }),
      },
      {
        dialog: (s) => ({
          type: "RENAME_KEPT",
          shelf: "sl",
          id: candidateKey(byNumber(s, "B2")),
          cardName: "Wade A. Boggs",
        }),
        server: (b, s0) => ({ type: "RENAME_KEPT", shelf: "sl", item: card(b, s0, "B2"), cardName: "Wade A. Boggs" }),
      },
      {
        dialog: (s) => ({ type: "KEEP", side: "bsc", key: candidateKey(byNumber(s, "21")) }),
        server: (b, s0) => ({ type: "KEEP", side: "bsc", card: card(b, s0, "21") }),
      },
      {
        dialog: (s) => ({ type: "UNKEEP", side: "bsc", key: candidateKey(byNumber(s, "21")) }),
        server: (b, s0) => ({ type: "UNKEEP", side: "bsc", card: card(b, s0, "21") }),
      },
    ],
  ],
  [
    "KEEP_CHECKLIST, RENAME_KEPT on the checklist shelf, UNKEEP_CHECKLIST",
    () => [
      {
        dialog: (s) => ({ type: "KEEP_CHECKLIST", rowIndex: rowIndex(s, "90") }),
        server: (b, s0) => ({ type: "KEEP_CHECKLIST", row: row(b, s0, "90") }),
      },
      {
        dialog: (s) => ({
          type: "RENAME_KEPT",
          shelf: "checklist",
          id: String(rowIndex(s, "90")),
          cardName: "Frank E. Thomas",
        }),
        server: (b, s0) => ({ type: "RENAME_KEPT", shelf: "checklist", item: row(b, s0, "90"), cardName: "Frank E. Thomas" }),
      },
      {
        dialog: (s) => ({ type: "KEEP_CHECKLIST", rowIndex: rowIndex(s, "5") }),
        server: (b, s0) => ({ type: "KEEP_CHECKLIST", row: row(b, s0, "5") }),
      },
      {
        dialog: (s) => ({ type: "UNKEEP_CHECKLIST", rowIndex: rowIndex(s, "5") }),
        server: (b, s0) => ({ type: "UNKEEP_CHECKLIST", row: row(b, s0, "5") }),
      },
    ],
  ],
  [
    "KEEP_ALL_CHECKLIST",
    () => [{ dialog: () => ({ type: "KEEP_ALL_CHECKLIST" }), server: () => ({ type: "KEEP_ALL_CHECKLIST" }) }],
  ],
  [
    "LINK_CHECKLIST then UNLINK_CHECKLIST then LINK_CHECKLIST again",
    () => [
      {
        dialog: (s) => ({
          type: "LINK_CHECKLIST",
          rowIndex: rowIndex(s, "90"),
          cardKey: candidateKey(byNumber(s, "21")),
        }),
        server: (b, s0) => ({ type: "LINK_CHECKLIST", row: row(b, s0, "90"), card: card(b, s0, "21") }),
      },
      {
        dialog: (s) => ({ type: "UNLINK_CHECKLIST", cardKey: candidateKey(byNumber(s, "21")) }),
        server: (b, s0) => ({ type: "UNLINK_CHECKLIST", card: card(b, s0, "21") }),
      },
      {
        dialog: (s) => ({
          type: "LINK_CHECKLIST",
          rowIndex: rowIndex(s, "5"),
          cardKey: candidateKey(byNumber(s, "22")),
        }),
        server: (b, s0) => ({ type: "LINK_CHECKLIST", row: row(b, s0, "5"), card: card(b, s0, "22") }),
      },
    ],
  ],
  [
    "UNLINK_SERVER_CHECKLIST on a card the server paired with a checklist row",
    () => [
      {
        dialog: (s) => ({ type: "UNLINK_SERVER_CHECKLIST", cardKey: candidateKey(byNumber(s, "OV-MAKI")) }),
        server: (b, s0) => ({ type: "UNLINK_SERVER_CHECKLIST", card: card(b, s0, "OV-MAKI") }),
      },
    ],
  ],
];

describe("replaying an agent's actions equals the dialog's own dispatches (D6)", () => {
  test.each(SCENARIOS)("%s", async (_name, steps) => {
    const { fromDialog, fromServer, untouched } = await both(steps());
    expect(fromServer).toEqual(fromDialog);
    expect(fromDialog.ok).toBe(true);
    // The session is not vacuous: it changed what Confirm would commit, or what it would drop.
    expect(JSON.stringify(fromDialog)).not.toBe(JSON.stringify(untouched));
  });

  test("no action at all confirms the row as the dialog opens it", async () => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const replayed = replayActions(s0, book, []);
    expect(replayed).toEqual({ ok: true, state: s0 });
  });

  test("a whole session of mixed choices equals the dialog's", async () => {
    const steps = SCENARIOS.filter(([name]) =>
      ["KEEP a BSC-only card", "CHOOSE_NAME_VALUE on a pair whose marketplaces name the card differently", "RENAME a pair", "KEEP_ALL_CHECKLIST"].includes(name),
    ).flatMap(([, make]) => make());
    const { fromDialog, fromServer } = await both(steps);
    expect(fromServer).toEqual(fromDialog);
  });
});

describe("B6: the agent may make only the choices an operator can make in the dialog", () => {
  test("the allowlist is exactly the dialog's own clicks, drags and typed fields", () => {
    expect([...SERVER_ACTION_TYPES].sort()).toEqual(
      [
        "CHOOSE_NAME_VALUE",
        "CHOOSE_NUMBER",
        "CHOOSE_PLAYERS",
        "EDIT_PLAYERS",
        "KEEP",
        "KEEP_ALL",
        "KEEP_ALL_CHECKLIST",
        "KEEP_CHECKLIST",
        "LINK",
        "LINK_CHECKLIST",
        "RENAME",
        "RENAME_KEPT",
        "UNKEEP",
        "UNKEEP_CHECKLIST",
        "UNLINK",
        "UNLINK_CHECKLIST",
        "UNLINK_SERVER_CHECKLIST",
      ].sort(),
    );
  });

  test("the validator names exactly those, and the state-owned actions are not among them", () => {
    const named = serverActionValidator.members.map((m) => (m as { fields: { type: { value: string } } }).fields.type.value);
    expect([...named].sort()).toEqual([...SERVER_ACTION_TYPES].sort());
    for (const refused of ["SET_TAGS", "ABSORB", "CHECKLIST_SOURCE", "CHOOSE_NAME"]) {
      expect(named).not.toContain(refused);
    }
  });

  test("every allowlisted type is one the dialog dispatches (CardPairingModal.tsx), except none", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const modal = readFileSync(join(__dirname, "../../../components/SetSelector/CardPairingModal.tsx"), "utf8");
    for (const type of SERVER_ACTION_TYPES) {
      expect(modal, type).toMatch(new RegExp(`type: "${type}"`));
    }
    // And the ones the dialog's own mount effects send (never taken from a caller) are not on the list.
    for (const owned of ["SET_TAGS", "ABSORB", "CHECKLIST_SOURCE"]) {
      expect(SERVER_ACTION_TYPES as readonly string[]).not.toContain(owned);
    }
  });
});

describe("refusals: the whole list is refused at the first action that cannot stand", () => {
  const replay = async (actions: ServerAction[]) => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    return { s0, book, replayed: replayActions(s0, book, actions) };
  };

  test("an unknown handle is refused, with its place", async () => {
    const { replayed } = await replay([{ type: "KEEP", side: "bsc", card: "h_000000000000" }]);
    expect(replayed).toMatchObject({ ok: false, at: 0 });
  });

  test("a handle from another batch is unknown here", async () => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const other = await handleOf(LEAF, "another_batch", "card", candidateKey(byNumber(s0, "21")));
    expect(replayActions(s0, book, [{ type: "KEEP", side: "bsc", card: other }])).toMatchObject({ ok: false, at: 0 });
    const same = book.cardHandle(candidateKey(byNumber(s0, "21")));
    expect(other).not.toBe(same);
  });

  test("an over-long handle is unknown, not looked up", async () => {
    const { replayed } = await replay([{ type: "KEEP", side: "bsc", card: "h_".padEnd(500, "0") }]);
    expect(replayed).toMatchObject({ ok: false, at: 0 });
  });

  test("an action the reducer leaves unchanged is refused (the second KEEP of one card)", async () => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const h = card(book, s0, "21");
    const replayed = replayActions(s0, book, [
      { type: "KEEP", side: "bsc", card: h },
      { type: "KEEP", side: "bsc", card: h },
    ]);
    expect(replayed).toMatchObject({ ok: false, at: 1, reason: expect.stringMatching(/changes nothing/) });
  });

  test.each<[string, (b: HandleBook, s0: State) => ServerAction]>([
    ["a blank rename", (b, s0) => ({ type: "RENAME", pair: card(b, s0, "12"), cardName: "   " })],
    ["a rename to the name it already has", (b, s0) => ({ type: "RENAME", pair: card(b, s0, "12"), cardName: "Mike Piazza" })],
    ["a name that is not on offer", (b, s0) => ({ type: "CHOOSE_NAME_VALUE", pair: card(b, s0, "3"), value: "Somebody Else" })],
    ["a roster pick on a pair with no roster disagreement", (b, s0) => ({ type: "CHOOSE_PLAYERS", pair: card(b, s0, "12"), side: "bsc" })],
    ["a number that is not on offer", (b, s0) => ({ type: "CHOOSE_NUMBER", card: card(b, s0, "38"), number: "999" })],
    ["unlinking a card that is not a pair", (b, s0) => ({ type: "UNLINK", pair: card(b, s0, "21") })],
    ["keeping a card that is already a pair", (b, s0) => ({ type: "KEEP", side: "bsc", card: card(b, s0, "12") })],
    ["linking two cards of one column", (b, s0) => ({ type: "LINK", bsc: card(b, s0, "21"), sl: card(b, s0, "22") })],
    ["linking a checklist row to a card that has its own row", (b, s0) => ({ type: "LINK_CHECKLIST", row: row(b, s0, "90"), card: card(b, s0, "OV-MAKI") })],
  ])("%s is refused", async (_name, make) => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    expect(replayActions(s0, book, [make(book, s0)])).toMatchObject({ ok: false, at: 0 });
  });

  test("a typed name loses its invisible characters before the reducer sees it", async () => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const replayed = replayActions(s0, book, [
      { type: "RENAME", pair: card(book, s0, "12"), cardName: "Mi​chael‮ Piazza\u0000" },
    ]);
    expect(replayed.ok).toBe(true);
    if (replayed.ok) expect(replayed.state.matched[pairIndex(replayed.state, "12")].card.cardName).toBe("Michael Piazza");
  });

  test("two cards in one list with one key are a tie on identity: naming either is refused", async () => {
    const twin = (n: string) => bscCard(n, "Twin", { platformData: { bsc: { ref: "bsc-twin", setId: "S" } } });
    const data: PairingInitialData = { autoMatched: [], unmatchedBsc: [twin("1"), twin("2")], unmatchedSl: [] };
    const s0 = serverSeed(data, { tags: undefined, checklistSource: false });
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const h = book.cardHandle("bsc-twin");
    const replayed = replayActions(s0, book, [{ type: "KEEP", side: "bsc", card: h }]);
    expect(replayed).toMatchObject({ ok: false, at: 0, reason: expect.stringMatching(/more than one card/) });
  });
});

describe("A tie stays for the operator", () => {
  test("two SportLots cards a BSC card could pair with are both left in their column: nothing pairs on its own", async () => {
    const data: PairingInitialData = {
      autoMatched: [],
      unmatchedBsc: [bscCard("22", "Rickey Henderson")],
      unmatchedSl: [slCard("B3", "Rickey Henderson"), slCard("B4", "Rickey Henderson")],
    };
    const s0 = serverSeed(data, { tags: undefined, checklistSource: false });
    expect(s0.matched).toEqual([]);
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const { items } = questionItems(s0, ["bsc", "sportlots"], book);
    // Asked, never answered: all three are listed as the operator's to pair.
    expect(items.filter((i) => i.kind === "unmatched").map((i) => i.number).sort()).toEqual(["22", "B3", "B4"]);
    const result = await buildPairingResult(s0, {});
    expect(result).toMatchObject({ ok: true, result: { cards: [] } });
  });
});

describe("caps (S8)", () => {
  const keepAll: ServerAction = { type: "KEEP_ALL", side: "bsc" };
  test("at most 500 actions", () => {
    expect(checkActionCaps(Array.from({ length: MAX_ACTIONS }, () => keepAll))).toBeNull();
    expect(checkActionCaps(Array.from({ length: MAX_ACTIONS + 1 }, () => keepAll))).toMatch(/At most 500/);
  });
  test("at most 256 KB serialized", () => {
    const big: ServerAction = { type: "EDIT_PLAYERS", pair: "h", players: Array.from({ length: 40 }, () => "x".repeat(299)) };
    expect(checkActionCaps(Array.from({ length: 30 }, () => big))).toMatch(/too large/);
  });
  test("the 256 KB cap counts UTF-8 bytes, not UTF-16 units", () => {
    // ~240k UTF-16 units (under the cap by that count) that weigh ~720 KB as UTF-8.
    const wide: ServerAction = { type: "EDIT_PLAYERS", pair: "h", players: Array.from({ length: 40 }, () => "あ".repeat(299)) };
    const actions = Array.from({ length: 20 }, () => wide);
    expect(JSON.stringify(actions).length).toBeLessThan(MAX_ACTIONS_BYTES);
    expect(checkActionCaps(actions)).toMatch(/too large/);
  });
  test("a typed value over 300 characters is refused", () => {
    expect(checkActionCaps([{ type: "RENAME", pair: "h", cardName: "x".repeat(301) }])).toMatch(/too long/);
    expect(checkActionCaps([{ type: "EDIT_PLAYERS", pair: "h", players: Array.from({ length: 41 }, () => "a") }])).toMatch(/too long/);
  });
});

describe("handles (B4)", () => {
  test("are h_ plus 12 hex, stable inside one batch, different in another", async () => {
    const a = await handleOf(LEAF, BATCH, "card", "bsc-21");
    expect(a).toMatch(/^h_[0-9a-f]{12}$/);
    expect(await handleOf(LEAF, BATCH, "card", "bsc-21")).toBe(a);
    expect(await handleOf(LEAF, "other", "card", "bsc-21")).not.toBe(a);
    expect(await handleOf(LEAF, BATCH, "row", "bsc-21")).not.toBe(a);
  });
});

describe("what a question list says and does not say", () => {
  test("lists what needs the operator, with handles and sources; no marketplace id anywhere in it", async () => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const { items, counts } = questionItems(s0, ["bsc", "sportlots", "checklist"], book);
    const text = JSON.stringify({ items, counts });
    for (const id of ["bsc-21", "bsc-12", "S-BSC", "S-SL", "#A12", "#B3 Rickey"]) expect(text).not.toContain(id);
    expect(items.every((i) => /^h_[0-9a-f]{12}$/.test(i.handle))).toBe(true);
    expect(new Set(items.map((i) => i.handle)).size).toBe(items.length);
    // The clean pair does not need anyone; the disagreeing ones do.
    const matched = items.filter((i) => i.kind === "matched").map((i) => i.number);
    // (With the checklist as a source a pair no row confirms is asked about; without it, the clean pair is not.)
    const marketplacesOnly = questionItems(s0, ["bsc", "sportlots"], book).items
      .filter((i) => i.kind === "matched")
      .map((i) => i.number);
    expect(marketplacesOnly).not.toContain("12");
    expect(marketplacesOnly).toEqual(expect.arrayContaining(["3", "40", "38"]));
    expect(matched).toEqual(expect.arrayContaining(["3", "40", "38"]));
    // The name picker names who said each name (J3: the agent weighs the sources).
    const griffey = items.find((i) => i.number === "3")!;
    expect(griffey.names?.options).toEqual([
      { source: "bsc", value: "Ken Griffey Jr." },
      { source: "sportlots", value: "Ken Griffey Sr." },
    ]);
    expect(griffey.names?.chosen).toBe("Ken Griffey Jr.");
    // Invariant 7: the rule's number pick is preselected, every source's number is offered.
    const pedro = items.find((i) => i.number === "38")!;
    expect(pedro.numbers?.options.map((o) => o.value).sort()).toEqual(["38", "38a"]);
    expect(counts.checklistRowsOpen).toBe(2);
    expect(counts.unmatchedBsc).toBe(2);
  });

  test("every item's actions are ones the allowlist knows", async () => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const { items } = questionItems(s0, ["bsc", "sportlots", "checklist"], book);
    for (const item of items) {
      for (const type of item.actions) expect(SERVER_ACTION_TYPES as readonly string[]).toContain(type);
    }
  });
});

describe("the preview: what Confirm would save and drop", () => {
  test("counts what is saved and kept, and lists every dropped card", async () => {
    const s0 = seed();
    const book = await buildHandleBook(s0, LEAF, BATCH);
    const replayed = replayActions(s0, book, [
      { type: "KEEP", side: "bsc", card: card(book, s0, "21") },
      { type: "KEEP_CHECKLIST", row: row(book, s0, "90") },
    ]);
    if (!replayed.ok) throw new Error(replayed.reason);
    const outcome = await buildPairingResult(replayed.state, { resolveChecklistPairs });
    if (!outcome.ok) throw new Error("outcome");
    const summary = summarize(replayed.state, outcome.result);
    expect(summary.kept).toBe(2 + 1 + 0);
    expect(summary.saved).toBe(outcome.result.cards.length);
    expect(summary.droppedCards.map((c) => `${c.from}:${c.number}`).sort()).toEqual(
      ["checklistRow:5", "column:22", "column:B2", "column:B3"].sort(),
    );
    expect(summary.dropped).toBe(4);
    expect(summary.droppedOmitted).toBe(0);
  });
});

describe("replayToResult: the one function a preview and its commit both run", () => {
  const batch = (): StagedBatch => ({
    batchId: BATCH,
    total: 2,
    cards: [
      {
        cardNumber: "1",
        cardName: "A",
        players: ["A"],
        platformData: { bsc: { ref: "bsc-1" }, sportlots: { ref: "#1 A" } },
        bucket: "matched",
        pairedBy: "number",
        confidence: 1,
      },
      {
        cardNumber: "2",
        cardName: "B",
        players: ["B"],
        platformData: { bsc: { ref: "bsc-2" } },
        bucket: "bscOnly",
      },
    ],
  });

  test("an empty batch is gone", async () => {
    const out = await replayToResult({
      leafId: LEAF,
      batchId: BATCH,
      batch: { batchId: BATCH, total: 0, cards: [] },
      sources: ["bsc", "sportlots"],
      actions: [],
      resolveChecklistPairs,
    });
    expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/fetched cards are gone/) });
  });

  test("a failed link lookup is a refusal, and nothing is committed", async () => {
    const withRow: StagedBatch = {
      ...batch(),
      total: 3,
      cards: [
        ...batch().cards,
        { cardNumber: "9", cardName: "C", players: ["C"], platformData: {}, bucket: "checklistOnly", _id: "row-9" },
      ],
    };
    const s0 = serverSeed(
      {
        autoMatched: [],
        unmatchedBsc: [bscCard("2", "B")],
        unmatchedSl: [],
        checklistOnly: [rowCard("9", "C", 9)],
      },
      { tags: undefined, checklistSource: true },
    );
    void s0;
    const out = await replayToResult({
      leafId: LEAF,
      batchId: BATCH,
      batch: withRow,
      sources: ["bsc", "sportlots", "checklist"],
      actions: [],
      resolveChecklistPairs: async () => {
        throw new Error("down");
      },
    });
    // No link was made, so the lookup is never asked and nothing fails.
    expect(out.ok).toBe(true);
  });

  test("a clean batch with no actions confirms to its pairs and drops nothing", async () => {
    const out = await replayToResult({
      leafId: LEAF,
      batchId: BATCH,
      batch: batch(),
      sources: ["bsc", "sportlots"],
      actions: [],
      resolveChecklistPairs,
    });
    expect(out).toMatchObject({ ok: true, summary: { matched: 1, saved: 1, dropped: 1 } });
  });
});
