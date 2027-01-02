// @vitest-environment node
/**
 * NEO-939 — `cardMatchKeys` stays in step with the cards.
 *
 * The rows are derived from a card's players, number and row. A write of any
 * of those that skips the hook leaves a card the wide-pick find cannot see,
 * with nothing to say so. Two halves, as `cardPlayerLinks.pin.test.ts`:
 *
 *  - one module writes the table;
 *  - every write of a card that could touch those facts is listed here with
 *    the call that reaches the hook. The list is found by the type checker
 *    (any `db` write whose id is a card's), so a NEW write site fails until
 *    it is added with its hook.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, test } from "vitest";

const CONVEX_DIR = __dirname;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "_generated" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

const read = (name: string) => readFileSync(join(CONVEX_DIR, name), "utf8");
const isFile = (file: string, name: string) => file === join(CONVEX_DIR, name);

function body(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  const end = src.indexOf(to, start + from.length);
  expect(end, to).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("NEO-939: one writer for cardMatchKeys", () => {
  test("only cardMatchKeys.ts writes or reads the table, beside the reset drain", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(CONVEX_DIR)) {
      if (isFile(file, "cardMatchKeys.ts")) continue;
      const src = readFileSync(file, "utf8");
      if (/\.insert\(\s*"cardMatchKeys"/.test(src)) offenders.push(`${file}: insert`);
      const queries = src.match(/query\(\s*"cardMatchKeys"/g) ?? [];
      if (queries.length === 0) continue;
      const drain = src.indexOf("export const resetCardMatchKeysBatch");
      if (
        isFile(file, "selectorOptions.ts") &&
        drain !== -1 &&
        queries.length === 1 &&
        src.indexOf('query("cardMatchKeys"') > drain
      ) {
        continue;
      }
      offenders.push(`${file}: query`);
    }
    expect(offenders).toEqual([]);
  });

  test("the player-links helpers carry the hook", () => {
    const src = read("cardPlayerLinks.ts");
    const sync = body(
      src,
      "export async function syncCardPlayerLinks",
      "export async function deleteCardPlayerLinks",
    );
    const hook = sync.indexOf("await syncCardMatchKeys(ctx, card,");
    const gone = sync.indexOf("await deleteCardMatchKeys(ctx, cardId)");
    expect(hook).toBeGreaterThan(-1);
    expect(gone).toBeGreaterThan(-1);
    // Ahead of the no-sport return, so an orphaned chain cannot skip it.
    expect(hook).toBeLessThan(sync.indexOf("if (!sportId) {"));
    expect(body(src, "export async function deleteCardPlayerLinks", "\n}\n")).toContain(
      "deleteCardMatchKeys(ctx, cardId)",
    );
  });
});

/** Card facts the rows are built from, besides the card existing at all. */
const KEYED_FIELDS = ["cardNumber", "playerIds", "selectorOptionId"];

/**
 * Every `db` write of a `cardChecklist` document that can touch a key, as
 * "file#declaration op what". `what` is the keyed fields the call names
 * outright, or "maybe" when only the value's type allows them.
 */
function cardWriteSites(): Map<string, string> {
  const configPath = join(CONVEX_DIR, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile).config;
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dirname(configPath));
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const checker = program.getTypeChecker();
  const sites = new Map<string, string>();

  for (const sourceFile of program.getSourceFiles()) {
    const file = relative(CONVEX_DIR, sourceFile.fileName);
    if (file.startsWith("..") || file.startsWith("_generated") || file.endsWith(".test.ts")) {
      continue;
    }

    /** What a written value can carry: named keys, and whether it is opaque. */
    const look = (value: ts.Expression, named: Set<string>, state: { maybe: boolean }) => {
      if (ts.isParenthesizedExpression(value)) return look(value.expression, named, state);
      if (ts.isConditionalExpression(value)) {
        look(value.whenTrue, named, state);
        look(value.whenFalse, named, state);
        return;
      }
      if (ts.isObjectLiteralExpression(value)) {
        for (const property of value.properties) {
          if (ts.isSpreadAssignment(property)) look(property.expression, named, state);
          else if (property.name && KEYED_FIELDS.includes(property.name.getText(sourceFile))) {
            named.add(property.name.getText(sourceFile));
          }
        }
        return;
      }
      const type = checker.getTypeAtLocation(value);
      for (const part of type.isUnion() ? type.types : [type]) {
        if (part.flags & ts.TypeFlags.Undefined) continue;
        const properties = part.getProperties().map((p) => p.name);
        if (
          part.flags & ts.TypeFlags.Any ||
          part.getStringIndexType() ||
          properties.length === 0 ||
          KEYED_FIELDS.some((key) => properties.includes(key))
        ) {
          state.maybe = true;
        }
      }
    };

    const record = (call: ts.CallExpression, op: string) => {
      const args = [...call.arguments];
      // The table-named form, `db.patch("cardChecklist", id, value)`.
      const first = args[0];
      if (op !== "insert" && first && ts.isStringLiteral(first)) {
        if (first.text !== "cardChecklist") return;
        args.shift();
      }
      let what = "";
      if (op === "insert") {
        const table = args[0];
        const name = ts.isStringLiteral(table)
          ? table.text
          : checker.typeToString(checker.getTypeAtLocation(table));
        if (name !== "cardChecklist" && !/string|TableNames|cardChecklist/.test(name)) return;
      } else {
        const id = checker.typeToString(
          checker.getTypeAtLocation(args[0]),
          undefined,
          ts.TypeFormatFlags.NoTruncation,
        );
        // Another table's id cannot be a card; an untyped one might be.
        if (id.includes('Id<"') && !id.includes('"cardChecklist"')) return;
        if (op !== "delete") {
          const named = new Set<string>();
          const state = { maybe: false };
          look(args[1], named, state);
          what = named.size ? [...named].sort().join("+") : state.maybe ? "maybe" : "";
          if (!what) return;
        }
      }
      let top: ts.Node = call;
      while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
      const declaration = ts.isFunctionDeclaration(top)
        ? top.name?.text
        : ts.isVariableStatement(top)
          ? top.declarationList.declarations[0].name.getText(sourceFile)
          : "?";
      sites.set(`${file}#${declaration} ${op}${what ? ` ${what}` : ""}`, top.getText(sourceFile));
    };

    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const op = node.expression.name.text;
        const target = node.expression.expression.getText(sourceFile);
        if (["insert", "patch", "replace", "delete"].includes(op) && /(^|\.)db$/.test(target)) {
          record(node, op);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return sites;
}

/**
 * Site → the calls in that declaration that reach the key writer. An empty
 * list is a write that touches no keyed field (checked below).
 */
const EXPECTED: Record<string, string[]> = {
  // Created. `syncCardPlayerLinks` carries the hook.
  "cardRowCreate.ts#insertCardRow insert": ["syncCardPlayerLinks("],
  "selectorOptions.ts#addCustomCard insert": ["syncCardPlayerLinks("],
  // Deleted.
  "cardRowDelete.ts#removeCardRow delete": ["deleteCardPlayerLinks("],
  // The E2E reset: its list drains cardMatchKeys before the cards.
  "selectorOptions.ts#resetCardChecklistBatch delete": [],
  // Players, and the one stored-number write.
  "selectorOptions.ts#updateCardImpl patch maybe": [
    "syncCardPlayerLinks(",
    "syncCardMatchKeysById(ctx, id)",
  ],
  "selectorOptions.ts#commitCardChecklistChunk patch maybe": ["syncCardPlayerLinks("],
  "cardPlayersBulk.ts#putPlayerOnCard patch playerIds": ["syncCardPlayerLinks("],
  "playerMerge.ts#moveCardPlayer patch playerIds": ["syncCardPlayerLinks("],
  "tidyCardWrites.ts#writeNameChange patch maybe": ["syncCardPlayerLinks("],
  "tidyPickSource.ts#applyPickToCard patch maybe": ["writeNameChange("],
  // Moved to another row.
  "setShapeMove.ts#moveCards patch selectorOptionId": ["syncMovedCardMatchKeys("],
  // Teams, chips, print run, listing text: no keyed field.
  "attributeTags.ts#retitleCardForTag patch maybe": [],
  "cardChecklist.ts#backfillTeamToOnCardIds patch maybe": [],
  "cardChecklist.ts#applyBscAttributeFill patch maybe": [],
  "cardChecklist.ts#confirmCardNoTeamImpl patch maybe": [],
  "cardFeaturesResolve.ts#runUpdateCardsPage patch maybe": [],
  "selectorOptions.ts#setCardFeatureImpl patch maybe": [],
  "backfillAutographChips.ts#backfillAutographChipsPage patch maybe": [],
  "backfillNoNumberTitles.ts#writeCard patch maybe": [],
  "tidyCards.ts#usePrintRunImpl patch maybe": [],
  "tidyCards.ts#writeVariation patch maybe": [],
  "tidyCards.ts#retitleCardForSetName patch maybe": [],
  "tidyListingText.ts#regenerateListingNow patch maybe": [],
};

describe("NEO-939: every card write reaches the match keys", () => {
  let sites: Map<string, string>;
  beforeAll(() => {
    sites = cardWriteSites();
  }, 120_000);

  test("the write sites are exactly these", () => {
    // A new entry here needs its hook: see the module note on cardMatchKeys.ts.
    expect([...sites.keys()].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  test("each reaches the hook, or writes no keyed field", () => {
    for (const [site, hooks] of Object.entries(EXPECTED)) {
      const source = sites.get(site) ?? "";
      for (const hook of hooks) expect(source, `${site} → ${hook}`).toContain(hook);
      if (hooks.length === 0) {
        expect(source, site).not.toMatch(/\.(cardNumber|playerIds|selectorOptionId)\s*=[^=]/);
      }
    }
  });
});
