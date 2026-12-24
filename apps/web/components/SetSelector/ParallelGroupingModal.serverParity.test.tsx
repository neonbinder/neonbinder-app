/**
 * NEO-941 — Group Parallels: the dialog's Suggested rows equal what the MCP's `setUpGroup.options` lists
 * for the same set.
 *
 * `convex/setUpGroup.test.ts` rebuilds the dialog's starting state by hand and so only proves the server
 * calls `buildInitialState`. This renders the real `ParallelGroupingModal` on the tree and counts read from
 * a seeded set (the way `GroupStep` hands them in: strict, settled), and asks the same set of
 * `setUpGroup.options`; the parent each Suggested row sits under must agree, row by row.
 */
import { act, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { insertTreeOf } from "../../convex/selectorOptions";
import { loadRowCardCounts } from "../../convex/lib/rowCardCounts";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../../convex/**/*.*s");

const treeFor = vi.hoisted(() => ({ tree: undefined as unknown }));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  return {
    useMutation: () => vi.fn().mockResolvedValue(undefined),
    useQuery: (ref: never) => (nameOf(ref) === "selectorOptions:getInsertTreeByVariantType" ? treeFor.tree : undefined),
  };
});

import ParallelGroupingModal from "./ParallelGroupingModal";

type SO = Id<"selectorOptions">;
const ADMIN = { subject: "admin_neo941_group_parity", role: "admin" };
const NOW = 1_700_000_000_000;

async function seed(t: ReturnType<typeof convexTest>, counts: Record<string, number>, names: string[]) {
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
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0 });
    const inserts = await row("variantType", "Inserts", set);
    const ids: Record<string, SO> = {};
    for (const name of names) {
      ids[name] = await row("insert", name, inserts, { platformData: { sportlots: { s1: `sl-${name}` } } });
    }
    // Stars already holds a parallel: it is a fixed parent, never itself Suggested.
    ids["Stars Blue"] = await row("parallel", "Stars Blue", ids["Stars"]);
    await ctx.db.patch(ids["Stars"], { children: [ids["Stars Blue"]] });
    await ctx.db.patch(inserts, { children: names.map((n) => ids[n]) });
    await ctx.db.patch(set, { children: [inserts] });
    for (const [name, rowCount] of Object.entries(counts)) {
      await ctx.db.insert("marketplaceFetchCache", {
        setId: set,
        side: "sportlots",
        kind: "checklist",
        requestKey: `{"v":"${name}"}`,
        domain: "deployment",
        platformValue: `sl-${name}`,
        status: "ok",
        generation: 0,
        rowCount,
        createdByUserId: ADMIN.subject,
      });
    }
    return { set, inserts, ids };
  });
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
});

const NAMES = ["Stars", "Stars Gold", "Stars Red", "Aces", "Rookies", "Rookies Gold", "Rookies Autographs"];

const CASES: Array<{ name: string; counts: Record<string, number>; suggested: Record<string, string> }> = [
  {
    name: "equal counts suggest a parallel; a count that differs, or is missing, suggests nothing",
    // Stars Red is 90 against Stars' 100; Rookies Autographs has no count.
    counts: { Stars: 100, "Stars Gold": 100, "Stars Red": 90, Rookies: 50, "Rookies Gold": 50 },
    suggested: { "Stars Gold": "Stars", "Rookies Gold": "Rookies" },
  },
  {
    name: "no counts read at all: nothing is suggested (strict)",
    counts: {},
    suggested: {},
  },
];

describe("Group Parallels: the dialog's Suggested rows equal the server's options", () => {
  test.each(CASES)("$name", async ({ counts, suggested }) => {
    const t = convexTest(schema, modules);
    const w = await seed(t, counts, NAMES);

    // The server's answer.
    const out = await t.withIdentity(ADMIN).query(api.setUpGroup.options, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    const nameOfId = new Map(out.inserts.map((i) => [i.rowId as string, i.name]));
    const serverSuggested = Object.fromEntries(
      out.inserts
        .filter((i) => i.suggestedParentRowId !== undefined)
        .map((i) => [i.name, nameOfId.get(i.suggestedParentRowId as string)]),
    );

    // What the step hands the dialog: the tree, and the counts it read.
    const { tree, entries } = await t.run(async (ctx) => {
      const tree = await insertTreeOf(ctx, w.inserts);
      const read = await loadRowCardCounts(ctx, w.set, Date.now());
      const entries: Array<[string, number]> = [];
      for (const { insert, parallels } of tree) {
        for (const r of [insert, ...parallels]) {
          const c = read(r);
          if (c !== undefined) entries.push([r._id, c]);
        }
      }
      return { tree, entries };
    });
    const cardCounts = new Map(entries);
    treeFor.tree = tree;
    expect(getFunctionName(api.selectorOptions.getInsertTreeByVariantType)).toBe(
      "selectorOptions:getInsertTreeByVariantType",
    );

    render(
      <Theme>
        <ParallelGroupingModal
          isOpen
          presentation="embedded"
          variantTypeId={w.inserts}
          cardCounts={cardCounts}
          countCheck={{ mode: "strict", counts: cardCounts, settled: true }}
          onClose={vi.fn()}
        />
      </Theme>,
    );

    // The dialog's answer: the Suggested badge on a row, read from the box it sits in.
    const dialogSuggested: Record<string, string> = {};
    for (const parent of tree) {
      // A row filed under another has no box of its own on screen.
      const box = screen.queryByRole("group", { name: `Parallels of "${parent.insert.value}"` });
      if (!box) continue;
      for (const badge of within(box).queryAllByText("Suggested")) {
        const name = badge.parentElement?.querySelector("span[id]")?.textContent;
        if (name) dialogSuggested[name] = parent.insert.value;
      }
    }

    expect(dialogSuggested).toEqual(serverSuggested);
    // And the case itself says what that is, so two empty answers cannot pass vacuously.
    expect(serverSuggested).toEqual(suggested);
  });
});
