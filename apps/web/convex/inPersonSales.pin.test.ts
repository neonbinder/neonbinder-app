/**
 * NEO-831 — single writers. An "inPerson" sale is a buyer's pending tap or the
 * seller's own: only `inPersonSales.ts` may insert one (the cart idempotency,
 * the waiting cap, the expiry job and the no-PII shape all live there). A
 * sticker row is the seller's printed key: only `saleStickers.ts` may insert
 * one (it is idempotent on owner + card + cert and never rewrites a token).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

const CONVEX_DIR = __dirname;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "_generated" || entry.name === "node_modules" || entry.name === "__fixtures__") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const SOURCES = sourceFiles(CONVEX_DIR).map((file) => ({ name: relative(CONVEX_DIR, file), text: readFileSync(file, "utf8") }));

/** Files that insert into `table`, comments stripped so a mention does not count. */
function insertersOf(table: string): string[] {
  const call = new RegExp(`\\.insert\\(\\s*"${table}"`);
  return SOURCES.filter((f) => call.test(f.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""))).map((f) => f.name).sort();
}

describe("NEO-831: single writers", () => {
  test("only inPersonSales.ts inserts an in-person sale", () => {
    const sales = SOURCES.filter((f) => /platform:\s*"inPerson"/.test(f.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")))
      .filter((f) => insertersOf("marketplaceSales").includes(f.name))
      .map((f) => f.name);
    expect(sales).toEqual(["inPersonSales.ts"]);
  });

  test("only saleStickers.ts inserts a sticker", () => {
    expect(insertersOf("saleStickers")).toEqual(["saleStickers.ts"]);
  });

  test("control: the scan reaches the writers and the other sale writers", () => {
    expect(SOURCES.length).toBeGreaterThan(50);
    expect(insertersOf("marketplaceSales")).toEqual(expect.arrayContaining(["inPersonSales.ts", "listingSales.ts"]));
  });
});
