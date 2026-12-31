// @vitest-environment node
/**
 * NEO-1150 — server logs are streamed to a third party, so no `console.*` line
 * in the files that handle credentials, addresses or marketplace bodies may
 * carry a caught value or its text unscrubbed. Read from source: most of these
 * lines sit on failure paths no test drives. It catches the known names and
 * shapes below, not every unscrubbed value: one held under another name passes.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const FILES = [
  "postage.ts",
  "credentials.ts",
  "selectorOptions.ts",
  "setReconciliation.ts",
  "mcpReport.ts",
  "adapters/buysportscards.ts",
  "adapters/sportlots.ts",
];

/** A buyer's address passes through here: an error's name only, scrubbed or not. */
const NAME_ONLY = new Set(["postage.ts"]);

const SCRUBBERS = new Set(["errorForLog", "scrubLogText", "classifyAdapterError"]);

/** What a caught value or its text is called, besides whatever a `catch` binds. */
const RAW_NAMES = [
  "err",
  "error",
  "e",
  "ex",
  "cause",
  "detail",
  "errText",
  "errorText",
  "lastErrorMsg",
  "msg",
  "message",
  "platformErrors",
  "body",
  "responseText",
  "res",
];

const RAW_PROPERTIES = new Set(["message", "reason", "error", "cause", "stack"]);

/** Our own fixed words, or an HTTP status number, not an error's text. */
const FIXED_TEXT = new Set(["valueCheck.reason", "renamePlan.reason", "p.reason", "res.status"]);

const COMPARISONS = new Set([
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

function scan(fileName: string, text: string): { calls: number; raw: string[] } {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const nameOnly = NAME_ONLY.has(fileName);
  const tainted = new Set(RAW_NAMES);

  const bind = (node: ts.Node) => {
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      tainted.add(node.variableDeclaration.name.getText());
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const handler =
        method === "catch" ? node.arguments[0] : method === "then" ? node.arguments[1] : undefined;
      if (
        handler &&
        (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) &&
        handler.parameters[0]
      ) {
        tainted.add(handler.parameters[0].name.getText());
      }
    }
    ts.forEachChild(node, bind);
  };
  bind(source);

  let calls = 0;
  const raw: string[] = [];
  const report = (node: ts.Node) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    raw.push(`${fileName}:${line + 1} ${node.getText()}`);
  };

  /** Walks one logged expression, stopping where what is under it is safe. */
  const logged = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && SCRUBBERS.has(node.expression.getText())) {
      if (nameOnly) report(node);
      return;
    }
    if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) return;
    if (ts.isConditionalExpression(node)) {
      logged(node.whenTrue);
      logged(node.whenFalse);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === "name" || FIXED_TEXT.has(node.getText())) return;
      if (RAW_PROPERTIES.has(node.name.text)) return report(node);
      return logged(node.expression);
    }
    if (ts.isPropertyAssignment(node)) return logged(node.initializer);
    if (ts.isShorthandPropertyAssignment(node) || ts.isIdentifier(node)) {
      if (tainted.has(node.getText())) report(node);
      return;
    }
    ts.forEachChild(node, logged);
  };

  const find = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText() === "console"
    ) {
      calls += 1;
      node.arguments.forEach(logged);
    }
    ts.forEachChild(node, find);
  };
  find(source);

  return { calls, raw };
}

describe("no raw caught error reaches a server log (NEO-1150)", () => {
  test.each(FILES)("%s", (file) => {
    const { calls, raw } = scan(file, readFileSync(join(__dirname, file), "utf8"));
    expect(calls).toBeGreaterThan(0);
    expect(raw).toEqual([]);
  });

  test.each([
    "console.error('x', error);",
    "try {} catch (boom) { console.error(`x ${boom}`); }",
    "p.catch((oops) => console.warn(String(oops)));",
    "console.error({ error });",
    "console.error(outcome.reason);",
    "console.log(res.message);",
    "console.log(e instanceof Error ? e.message : e);",
    "console.error(JSON.stringify({ error: err }));",
    "console.error(errText.slice(0, 300));",
    "console.log(`failed: ${detail}`);",
    "console.log(body);",
    "console.log(responseText);",
    "console.log(res);",
    "p.catch(function (oops) { console.warn(oops); });",
    "p.then(ok, (oops) => console.warn(oops));",
    "p.then(ok, function (oops) { console.warn(oops); });",
  ])("the scan catches %s", (snippet) => {
    expect(scan("sample.ts", snippet).raw).not.toEqual([]);
  });

  test.each([
    "console.error('x', errorForLog(error));",
    "console.log(scrubLogText(res.message));",
    "console.error(err instanceof Error ? err.name : 'unknown');",
  ])("the scan allows %s", (snippet) => {
    expect(scan("sample.ts", snippet).raw).toEqual([]);
  });

  test("postage.ts may log a name and nothing else", () => {
    expect(scan("postage.ts", "console.error(errorForLog(error));").raw).not.toEqual([]);
  });
});
