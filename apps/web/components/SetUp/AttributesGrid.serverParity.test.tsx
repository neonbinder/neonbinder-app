/**
 * NEO-941 — the Attributes grid's visible cells equal `setUpAttributes.grid`'s for the same set.
 *
 * The grid imports `fieldApplies` and its feature columns from `convex/lib/attributeFields.ts`, and reads
 * its rows through `attributesRowsOf`, the same list the server reads; this renders the real grid on a
 * seeded set (its queries answered from the same database) and asks the server for the same set, then
 * compares, row by row and in order, which cells a row has and what each holds. Rows: the set, the Base,
 * an insert with parallels, a bare insert, a self-titled insert, and a Base parallel.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { insertTreeOf, readSelectorOptionRows } from "../../convex/selectorOptions";
import AttributesGrid from "./AttributesGrid";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../../convex/**/*.*s");

const answers = vi.hoisted(() => ({
  byId: {} as Record<string, unknown>,
  chain: [] as unknown[],
  tree: [] as unknown[],
  baseParallels: [] as unknown[],
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  return {
    useQuery: (ref: never, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      switch (nameOf(ref)) {
        case "selectorOptions:getSelectorOptionById":
          return answers.byId[args.id as string];
        case "selectorOptions:getAncestorChain":
          return answers.chain;
        case "selectorOptions:getInsertTreeByVariantType":
          return answers.tree;
        case "selectorOptions:getSelectorOptions":
          return answers.baseParallels;
        default:
          return undefined;
      }
    },
    useMutation: () => () => Promise.resolve(null),
  };
});

type SO = Id<"selectorOptions">;
const ADMIN = { subject: "admin_neo941_attr_parity", role: "admin" };
const NOW = 1_700_000_000_000;

async function seed(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const row = async (
      level: "sport" | "year" | "setName" | "variantType" | "insert" | "parallel",
      value: string,
      parentId?: SO,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0, features: { league: "MLB" } });
    const base = await row("variantType", "Base", set);
    const insertType = await row("variantType", "Inserts", set);
    const parallelType = await row("variantType", "Parallels", set);
    const gold = await row("insert", "Gold Foil", parallelType, { features: { defaultPrintRun: "50" } });
    const rookies = await row("insert", "Rookies", insertType, {
      metadata: { listingShortName: "Rookie Class" },
      features: { defaultPrintRun: "99", autographFormat: "On Card" },
    });
    const refractor = await row("parallel", "Refractor", rookies, { features: { autographFormat: "On Card" } });
    const aces = await row("insert", "Aces", insertType);
    const legends = await row("insert", "Legends", insertType, { metadata: { parallelsNameThemselves: true } });
    await ctx.db.patch(set, { children: [base, insertType, parallelType] });
    await ctx.db.patch(parallelType, { children: [gold] });
    await ctx.db.patch(insertType, { children: [rookies, aces, legends] });
    await ctx.db.patch(rookies, { children: [refractor] });

    // What the grid's own queries answer, from the same rows.
    const byId: Record<string, unknown> = {};
    for (const id of [set, base, insertType, parallelType]) byId[id] = await ctx.db.get(id);
    return {
      ids: { set, base, insertType, parallelType },
      byId,
      chain: [await ctx.db.get(sport), await ctx.db.get(year), await ctx.db.get(set)],
      tree: await insertTreeOf(ctx, insertType),
      baseParallels: await readSelectorOptionRows(ctx, { level: "insert", parentId: parallelType }),
    };
  });
}

type Cells = {
  shortName?: string;
  parallelTitles?: boolean;
  autographFormat?: string;
  printRun?: string;
};

/** The grid as the dialog draws it: for each row in order, the cells present and what they hold. */
function domCells(): Array<[string, Cells]> {
  const labels = screen.getAllByRole("button", { name: /^Edit attributes for / }).map((b) => b.getAttribute("aria-label")!);
  return labels.map((label) => {
    const name = label.replace(/^Edit attributes for /, "");
    const cells: Cells = {};
    const short = screen.queryByRole("textbox", { name: `Set name in titles for ${name}` }) as HTMLInputElement | null;
    if (short) cells.shortName = short.value;
    const titles = screen.queryByRole("button", { name: `Self Titled Parallels for ${name}` });
    if (titles) cells.parallelTitles = titles.getAttribute("aria-pressed") === "true";
    const format = screen.queryByRole("radiogroup", { name: `Autograph format for ${name}` });
    if (format) {
      const checked = Array.from(format.querySelectorAll('[role="radio"]')).find((r) => r.getAttribute("aria-checked") === "true");
      cells.autographFormat = checked
        ? checked.getAttribute("aria-label")!.replace(/^Autograph format /, "").replace(` for ${name}`, "")
        : "";
    }
    const printRun = screen.queryByRole("textbox", { name: `Print run for ${name}` }) as HTMLInputElement | null;
    if (printRun) cells.printRun = printRun.value;
    return [name, cells] as [string, Cells];
  });
}

describe("Attributes: the grid's visible cells equal the server's", () => {
  test("the set, the Base, an insert with parallels, a bare insert, a self-titled insert and a Base parallel", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const out = await t.withIdentity(ADMIN).query(api.setUpAttributes.grid, { setId: w.ids.set });
    if (!out.ok) throw new Error(out.message);

    const serverCells = out.rows.map((r): [string, Cells] => {
      const cells: Cells = { shortName: r.shortName };
      if (r.parallelTitles !== undefined) cells.parallelTitles = r.parallelTitles;
      if (r.autographFormat !== undefined) cells.autographFormat = r.autographFormat;
      if (!r.fieldsOff.includes("feature:defaultPrintRun")) cells.printRun = r.features.defaultPrintRun ?? "";
      return [r.role === "set" ? "the whole set" : r.name, cells];
    });

    answers.byId = w.byId;
    answers.chain = w.chain;
    answers.tree = w.tree;
    answers.baseParallels = w.baseParallels;
    render(
      <AttributesGrid
        setId={w.ids.set}
        baseId={w.ids.base}
        insertTypeId={w.ids.insertType}
        parallelTypeId={w.ids.parallelType}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show all parallels" }));

    expect(domCells()).toEqual(serverCells);
    // Not vacuous: both sides say the five kinds of row differ.
    const by = Object.fromEntries(serverCells);
    expect(by["the whole set"]).toEqual({ shortName: "" });
    expect(by["Rookies"]).toEqual({ shortName: "Rookie Class", parallelTitles: false, autographFormat: "On Card", printRun: "99" });
    expect(by["Aces"]).toEqual({ shortName: "", autographFormat: "", printRun: "" });
    expect(by["Legends"]).toEqual({ shortName: "", parallelTitles: true, autographFormat: "", printRun: "" });
  });
});
