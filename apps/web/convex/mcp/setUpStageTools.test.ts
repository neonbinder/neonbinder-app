/**
 * NEO-941 (P2-D) — the Set Up stage tools before Build: `set_checklist_preview`, `set_checklist_import`,
 * `set_base_options`, `set_base_map`, `set_reconcile_options`, `set_reconcile_preview`,
 * `set_reconcile_save`, `set_group_options`, `set_group_save`, `set_attributes`, `set_attributes_save`.
 *
 * What this file proves, beside `server.test.ts` (which proves each row reaches its Convex function with
 * the right arguments under the caller's session):
 *   - the registry rows: scope, read or write, hints, and the order;
 *   - the zod inputs mirror the Convex validators, in both directions, on every action kind;
 *   - no marketplace id, session or credential is an input of any of them, and one sent anyway is dropped;
 *   - the guide names every one of them, each stage's refusals, and J3 as Jason said it;
 *   - the tools run against the REAL functions (convex-test), and what comes out carries no marketplace id.
 */
import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { CHECKLIST_ALREADY_THERE } from "../publishedChecklists";
import { PASTE_THE_TEXT } from "../lib/checklistUrlHosts";
import {
  ACCEPT_NEEDS_OPEN_MESSAGE,
  ACTIONS_NEED_STORE_MESSAGE,
  BOTH_ASKED_MESSAGE,
  MAX_ACTIONS,
  NOTHING_ASKED_MESSAGE,
  SAVED_SET_MESSAGE,
  TOO_MANY_ACTIONS_MESSAGE,
  UNFINISHED_MESSAGE,
  UNLINK_REFUSED_MESSAGE,
  UNKNOWN_HANDLE_MESSAGE as RECONCILE_UNKNOWN_HANDLE_MESSAGE,
} from "../setUpReconcile";
import {
  baseLinkedMessage,
  NO_BASE_MESSAGE,
  PICK_A_SET_MESSAGE,
  UNKNOWN_HANDLE_MESSAGE as BASE_UNKNOWN_HANDLE_MESSAGE,
} from "../setUpBase";
import { NO_INSERTS_MESSAGE, ONLY_PROMOTIONS_MESSAGE } from "../setUpGroup";
import { DOES_NOT_APPLY_MESSAGE, NOT_A_ROW_MESSAGE } from "../setUpAttributes";
import { addTeam } from "../../lib/testing/tidy-world";
import { mcpGuide } from "./guide";
import {
  CHECKLIST_TEXT_MAX,
  MCP_TOOLS,
  toolByName,
  type McpToolRow,
  type WriteClient,
  type WriteToolContext,
} from "./registry";

import { MAX_SET_LEAGUES } from "../leagues";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

const ADMIN = { subject: "admin_neo941_stage_tools", role: "admin" };
const NOW = 1_700_000_000_000;
const PLATFORM_SENTINEL = "PLATFORM_SENTINEL_b7e1";

const STAGE_TOOLS = [
  "set_checklist_preview",
  "set_checklist_import",
  "set_base_options",
  "set_base_map",
  "set_reconcile_options",
  "set_reconcile_preview",
  "set_reconcile_save",
  "set_group_options",
  "set_group_save",
  "set_attributes",
  "set_attributes_save",
] as const;
const STAGE_WRITES = [
  "set_checklist_import",
  "set_base_map",
  "set_reconcile_save",
  "set_group_save",
  "set_attributes_save",
];

function newT() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}
type T = ReturnType<typeof newT>;
type SO = Id<"selectorOptions">;

/** A set with a Base (carrying marketplace ids that must never come out), two inserts and a parallel. */
async function seed(t: T) {
  return t.run(async (ctx) => {
    const row = (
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
    const base = await row("variantType", "Base", set, {
      platformData: { bsc: { b1: PLATFORM_SENTINEL }, sportlots: { s1: PLATFORM_SENTINEL } },
    });
    const inserts = await row("variantType", "Inserts", set);
    const aces = await row("insert", "Aces", inserts);
    const zeds = await row("insert", "Zeds", inserts);
    await ctx.db.patch(set, { children: [base, inserts] });
    return { sport, year, set, base, inserts, aces, zeds };
  });
}

/** A set with no variant types at all: every stage function refuses it by sentence. */
async function seedBare(t: T) {
  return t.run(async (ctx) => {
    const row = (level: "sport" | "year" | "setName", value: string, parentId?: SO) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    return { sport, year, set: await row("setName", "Pulse", year) };
  });
}

function contextFor(t: T): WriteToolContext {
  const client = t.withIdentity(ADMIN) as unknown as WriteClient;
  return { feedbackOffered: false, convex: async () => client };
}
const runTool = async (t: T, name: string, args: Record<string, unknown>) => {
  const row = toolByName(name)!;
  // The server parses the arguments with the row's own schema before the row runs.
  const parsed = z.object(row.inputSchema).parse(args) as Record<string, unknown>;
  const out = await row.run(parsed, contextFor(t));
  return { text: out.text, structured: out.structured as Record<string, unknown> };
};

// ---------------------------------------------------------------------------
// The registry rows
// ---------------------------------------------------------------------------

describe("the registry rows for the Set Up stages", () => {
  const rows = STAGE_TOOLS.map((name) => toolByName(name)) as McpToolRow[];

  test("all eleven are listed, in stage order, right after the Set Up tools", () => {
    expect(rows.every(Boolean)).toBe(true);
    const names = MCP_TOOLS.map((tool) => tool.name);
    const first = names.indexOf("set_checklist_preview");
    expect(names.slice(first, first + STAGE_TOOLS.length)).toEqual([...STAGE_TOOLS]);
    expect(names.indexOf("set_build_job")).toBeLessThan(first);
  });

  test("the five writes are sets:build with no readOnlyHint; the six reads are sets:read with it", () => {
    for (const row of rows) {
      if (STAGE_WRITES.includes(row.name)) {
        expect(row.writes, row.name).toBe(true);
        expect(row.scope, row.name).toBe("sets:build");
        expect(row.annotations.readOnlyHint, row.name).toBeUndefined();
      } else {
        expect(row.writes, row.name).toBe(false);
        expect(row.scope, row.name).toBe("sets:read");
        expect(row.annotations.readOnlyHint, row.name).toBe(true);
        expect(row.annotations.destructiveHint, row.name).toBe(false);
      }
      expect(row.role, row.name).toBe("admin");
    }
  });

  test("set_checklist_import is open-world (it can take a link) and is not destructive: it never replaces", () => {
    const row = toolByName("set_checklist_import")!;
    expect(row.annotations.openWorldHint).toBe(true);
    expect(row.annotations.destructiveHint).toBe(false);
    // A preview only reads what it is given: no link, no outside call.
    expect(toolByName("set_checklist_preview")!.annotations.openWorldHint).toBe(false);
    expect(Object.keys(toolByName("set_checklist_preview")!.inputSchema)).not.toContain("url");
  });

  test("piece is one of first, next, last on the preview and the import, and optional (a whole checklist sends none)", () => {
    const setId = "k1set0000000000000000000000000";
    for (const name of ["set_checklist_preview", "set_checklist_import"]) {
      const schema = z.object(toolByName(name)!.inputSchema);
      for (const piece of ["first", "next", "last"]) {
        expect(schema.safeParse({ setId, text: "x", piece }).success, `${name} ${piece}`).toBe(true);
      }
      expect(schema.safeParse({ setId, text: "x" }).success, name).toBe(true);
      expect(schema.safeParse({ setId, text: "x", piece: "middle" }).success, name).toBe(false);
    }
    for (const name of STAGE_TOOLS.filter((n) => !n.startsWith("set_checklist_"))) {
      expect(Object.keys(toolByName(name)!.inputSchema), name).not.toContain("piece");
    }
  });

  test("set_reconcile_preview is the dry run: a read row marked dryRun, with no way to turn it off", () => {
    const preview = toolByName("set_reconcile_preview")!;
    expect(preview.dryRun).toBe(true);
    expect(preview.writes).toBe(false);
    expect(Object.keys(preview.inputSchema)).not.toContain("dryRun");
    expect(Object.keys(toolByName("set_reconcile_save")!.inputSchema)).not.toContain("dryRun");
    // Every other stage row reports no dry run.
    for (const row of rows) if (row.name !== "set_reconcile_preview") expect(row.dryRun, row.name).toBeUndefined();
  });

  test("the destructive hint is true exactly where a save changes a value, a title or a place in the tree", () => {
    const destructive = rows.filter((row) => row.annotations.destructiveHint === true).map((row) => row.name);
    expect(destructive).toEqual(["set_reconcile_save", "set_group_save", "set_attributes_save"]);
  });

  test("a checklist's text is capped under the endpoint's request body", () => {
    const schema = z.object(toolByName("set_checklist_import")!.inputSchema);
    const setId = "k1set0000000000000000000000000";
    expect(schema.safeParse({ setId, text: "x".repeat(CHECKLIST_TEXT_MAX) }).success).toBe(true);
    expect(schema.safeParse({ setId, text: "x".repeat(CHECKLIST_TEXT_MAX + 1) }).success).toBe(false);
    expect(schema.safeParse({ setId, text: "" }).success).toBe(false);
    expect(CHECKLIST_TEXT_MAX).toBeLessThan(64 * 1024);
  });
});

// ---------------------------------------------------------------------------
// No marketplace id, session or credential in any input
// ---------------------------------------------------------------------------

/** Every property name anywhere in a JSON Schema. */
function propertyNames(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) propertyNames(item, found);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "properties" && value && typeof value === "object") {
        for (const name of Object.keys(value)) found.add(name);
      }
      propertyNames(value, found);
    }
  }
  return found;
}

describe("no marketplace id, session or credential is an input", () => {
  const FORBIDDEN =
    /platform|marketplace|bscId|bsc_id|sportlotsId|sportlots_id|slId|sessionId|session|token|jwt|secret|password|credential|userId|actor|clerk|apiKey/i;

  test.each(STAGE_TOOLS)("%s: no input property anywhere is named for one", (name) => {
    const row = toolByName(name)!;
    const jsonSchema = z.toJSONSchema(z.object(row.inputSchema));
    const names = [...propertyNames(jsonSchema)];
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n) => FORBIDDEN.test(n)), name).toEqual([]);
  });

  test("a marketplace row or set is named only by a handle: the Base's picks and the reconcile items", () => {
    expect(Object.keys(toolByName("set_base_map")!.inputSchema).sort()).toEqual(
      ["bsc", "sectionKeys", "setId", "sportlots"].sort(),
    );
    const handleBy = z.object(toolByName("set_base_map")!.inputSchema);
    const setId = "k1set0000000000000000000000000";
    // A handle is short and opaque; a long marketplace id or a name is not one.
    expect(handleBy.safeParse({ setId, bsc: "h_0123456789ab" }).success).toBe(true);
    expect(handleBy.safeParse({ setId, bsc: "x".repeat(41) }).success).toBe(false);
  });

  test("an argument the row does not take is dropped before the function is called, never passed on", () => {
    for (const name of STAGE_TOOLS) {
      const row = toolByName(name)!;
      const sent = {
        setId: "k1set0000000000000000000000000",
        which: "inserts",
        text: "x",
        changes: [{ rowId: "k1row00000000000000000000000000", field: "shortName", value: "x" }],
        platformValue: "BSC-123",
        sessionId: "sess_x",
        token: "t",
        userId: "user_x",
      };
      const parsed = z.object(row.inputSchema).safeParse(sent);
      if (!parsed.success) continue;
      expect(Object.keys(parsed.data), name).not.toEqual(expect.arrayContaining(["platformValue"]));
      expect(Object.keys(parsed.data), name).not.toEqual(expect.arrayContaining(["sessionId"]));
      expect(Object.keys(parsed.data), name).not.toEqual(expect.arrayContaining(["userId"]));
    }
  });
});

// ---------------------------------------------------------------------------
// The zod inputs mirror the Convex validators, both ways
// ---------------------------------------------------------------------------

const H1 = "h_0123456789ab";
const H2 = "h_ba9876543210";
const item = (source: "bsc" | "sportlots" | "checklist", handle: string) => ({ source, handle });

/** One sample of every reconcile action kind, as the dialog's reducer takes them. */
const RECONCILE_ACTIONS: Array<Record<string, unknown>> = [
  { type: "PROMOTE_PAIR", a: item("bsc", H1), b: item("sportlots", H2) },
  { type: "PROMOTE_GROUP", items: [item("bsc", H1), item("sportlots", H2), item("checklist", "h_000000000001")] },
  { type: "PROMOTE_SOLO", item: item("checklist", H1) },
  { type: "PROMOTE_SOLO_MANY", source: "bsc", handles: [H1, H2] },
  { type: "ATTACH", set: { handle: H1 }, item: item("sportlots", H2) },
  { type: "DETACH", set: { handle: H1 }, item: item("bsc", H2) },
  { type: "DISBAND", set: { newSet: 1 } },
  { type: "RENAME", set: { handle: H1 }, title: "Aces" },
  { type: "UPDATE_METADATA", set: { handle: H1 }, cardNumberPrefix: "AC" },
  { type: "PLACE", set: { handle: H1 }, placement: null },
  { type: "PLACE", set: { handle: H1 }, placement: { kind: "newInsert" } },
  { type: "PLACE", set: { newSet: 2 }, placement: { kind: "joinInsert", insertId: "k1insert000000000000000000000" } },
];

/** Whether the Convex argument validators let a call through (the handler may still refuse it by sentence). */
async function convexTakes(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return true;
  } catch (error) {
    const text = String((error as Error)?.message ?? error);
    // Convex's own validation failure; any other throw came from the handler, after validation.
    return !/ArgumentValidationError|Validator error|did not match the expected|Object contains extra field|is not a valid ID|Value does not match validator/i.test(
      text,
    );
  }
}

describe("the zod inputs and the Convex validators agree", () => {
  test("every reconcile action kind: zod takes it, and so does set_reconcile_save's validator", async () => {
    const t = newT();
    const w = await seedBare(t);
    const who = t.withIdentity(ADMIN);
    // The ids in the samples are made up for zod's sake (an id is a string there): swap in a real one.
    const setId = w.set as string;
    const row = toolByName("set_reconcile_save")!;
    expect(new Set(RECONCILE_ACTIONS.map((a) => a.type as string)).size).toBe(10);
    for (const action of RECONCILE_ACTIONS) {
      const args = { setId, which: "inserts" as const, actions: [action] };
      const parsed = z.object(row.inputSchema).safeParse(args);
      expect(parsed.success, JSON.stringify(action)).toBe(true);
      // An unknown insert id fails Convex's `v.id`, which zod cannot know: only the shape is compared.
      const convexArgs = JSON.parse(JSON.stringify(args).replace("k1insert000000000000000000000", w.sport));
      expect(
        await convexTakes(() => who.action(api.setUpReconcile.save, convexArgs)),
        JSON.stringify(action),
      ).toBe(true);
    }
  });

  test("a move neither side knows is refused by both", async () => {
    const t = newT();
    const w = await seedBare(t);
    const who = t.withIdentity(ADMIN);
    const bad = [
      { type: "DELETE_SET", set: { handle: H1 } },
      { type: "DETACH", set: { handle: H1 } }, // no item
      { type: "PROMOTE_SOLO_MANY", source: "ebay", handles: [H1] }, // no such source
      { type: "PLACE", set: { handle: H1 }, placement: { kind: "somewhere" } },
    ];
    const row = toolByName("set_reconcile_save")!;
    for (const action of bad) {
      const args = { setId: w.set as string, which: "inserts", actions: [action] };
      expect(z.object(row.inputSchema).safeParse(args).success, JSON.stringify(action)).toBe(false);
      expect(await convexTakes(() => who.action(api.setUpReconcile.save, args as never)), JSON.stringify(action)).toBe(
        false,
      );
    }
    // And `which` is inserts or parallels on both sides.
    expect(z.object(row.inputSchema).safeParse({ setId: w.set, which: "sets", accept: true }).success).toBe(false);
    expect(await convexTakes(() => who.action(api.setUpReconcile.save, { setId: w.set, which: "sets", accept: true } as never))).toBe(false);
  });

  test("every attribute change kind: zod takes it, and so does set_attributes_save's validator", async () => {
    const t = newT();
    const w = await seed(t);
    const who = t.withIdentity(ADMIN);
    const team = await t.run(async (ctx) => addTeam(ctx, { sport: w.sport }, "San Diego", "Padres"));
    const changes = [
      { rowId: w.aces, field: "shortName", value: "Chrome" },
      { rowId: w.aces, field: "parallelTitles", on: true },
      { rowId: w.aces, field: "autographFormat", value: "" },
      { rowId: w.aces, field: "autographFormat", value: "On Card" },
      { rowId: w.aces, field: "autographFormat", value: "Sticker/Label" },
      { rowId: w.aces, field: "feature", key: "isRelic", value: "true" },
      { rowId: w.set, field: "teams", teamIds: [team], noTeam: false },
      { rowId: w.set, field: "leagues", leagueIds: [] },
    ];
    const row = toolByName("set_attributes_save")!;
    for (const change of changes) {
      const args = { setId: w.set as string, changes: [change] };
      expect(z.object(row.inputSchema).safeParse(args).success, JSON.stringify(change)).toBe(true);
      expect(await convexTakes(() => who.action(api.setUpAttributes.save, args as never)), JSON.stringify(change)).toBe(true);
    }
    const bad = [
      { rowId: w.aces, field: "totalCards", value: "10" },
      { rowId: w.aces, field: "autographFormat", value: "Printed" },
      { rowId: w.aces, field: "parallelTitles", value: "yes" },
      { rowId: w.aces, field: "feature", value: "true" },
      { rowId: w.set, field: "leagues" },
      { rowId: w.set, field: "leagues", leagueIds: "NCAA" },
    ];
    for (const change of bad) {
      const args = { setId: w.set as string, changes: [change] };
      expect(z.object(row.inputSchema).safeParse(args).success, JSON.stringify(change)).toBe(false);
      expect(await convexTakes(() => who.action(api.setUpAttributes.save, args as never)), JSON.stringify(change)).toBe(false);
    }
  });

  test("the group, base and checklist inputs: the same shapes, and the same required fields", async () => {
    const t = newT();
    const w = await seed(t);
    const who = t.withIdentity(ADMIN);
    const cases: Array<[string, Record<string, unknown>, boolean, () => Promise<unknown>]> = [
      [
        "set_group_save",
        { setId: w.set, acceptSuggested: true, placements: [{ rowId: w.aces, parentRowId: w.zeds }, { rowId: w.zeds, parentRowId: null }] },
        true,
        () =>
          who.action(api.setUpGroup.save, {
            setId: w.set,
            acceptSuggested: true,
            placements: [{ rowId: w.aces, parentRowId: w.zeds }, { rowId: w.zeds, parentRowId: null }],
          }),
      ],
      [
        "set_group_save",
        { setId: w.set, placements: [{ rowId: w.aces }] },
        false,
        () => who.action(api.setUpGroup.save, { setId: w.set, placements: [{ rowId: w.aces }] } as never),
      ],
      [
        "set_base_map",
        { setId: w.set, sportlots: H1, bsc: H2, sectionKeys: ["base set"] },
        true,
        () => who.action(api.setUpBase.map, { setId: w.set, sportlots: H1, bsc: H2, sectionKeys: ["base set"] }),
      ],
      [
        "set_base_map",
        { setId: w.set, bsc: ["h_0123456789ab"] },
        false,
        () => who.action(api.setUpBase.map, { setId: w.set, bsc: ["h_0123456789ab"] } as never),
      ],
      [
        "set_checklist_import",
        { setId: w.set, url: "https://example.test/c.csv", fileName: "c.csv" },
        true,
        () => who.action(api.publishedChecklistImport.import, { setId: w.set, url: "https://example.test/c.csv", fileName: "c.csv" }),
      ],
      [
        "set_checklist_preview",
        { setId: w.set },
        false,
        () => who.action(api.publishedChecklistImport.preview, { setId: w.set } as never),
      ],
      [
        "set_reconcile_options",
        { setId: w.set, which: "parallels", showAll: true },
        true,
        () => who.action(api.setUpReconcile.options, { setId: w.set, which: "parallels", showAll: true }),
      ],
      [
        "set_attributes",
        { setId: w.set, cursor: "100" },
        true,
        () => who.query(api.setUpAttributes.grid, { setId: w.set, cursor: "100" }),
      ],
    ];
    for (const [name, args, accepted, call] of cases) {
      const zodOk = z.object(toolByName(name)!.inputSchema).safeParse(args).success;
      expect(zodOk, `${name} ${JSON.stringify(args)}`).toBe(accepted);
      expect(await convexTakes(call), `${name} ${JSON.stringify(args)}`).toBe(accepted);
    }
  });

  test("the caps the function states are the caps the row states", () => {
    const setId = "k1set0000000000000000000000000";
    const row = "k1row00000000000000000000000000";
    const save = z.object(toolByName("set_reconcile_save")!.inputSchema);
    const action = { type: "PROMOTE_SOLO", item: item("bsc", H1) };
    expect(save.safeParse({ setId, which: "inserts", actions: Array(MAX_ACTIONS).fill(action) }).success).toBe(true);
    expect(save.safeParse({ setId, which: "inserts", actions: Array(MAX_ACTIONS + 1).fill(action) }).success).toBe(false);
    const attributes = z.object(toolByName("set_attributes_save")!.inputSchema);
    const change = { rowId: row, field: "shortName", value: "x" };
    expect(attributes.safeParse({ setId, changes: Array(100).fill(change) }).success).toBe(true);
    expect(attributes.safeParse({ setId, changes: Array(101).fill(change) }).success).toBe(false);
    expect(attributes.safeParse({ setId, changes: [] }).success).toBe(false);
    const leagues = (n: number) => ({ setId, changes: [{ rowId: row, field: "leagues", leagueIds: Array(n).fill(row) }] });
    expect(attributes.safeParse(leagues(MAX_SET_LEAGUES)).success).toBe(true);
    expect(attributes.safeParse(leagues(MAX_SET_LEAGUES + 1)).success).toBe(false);
    const group = z.object(toolByName("set_group_save")!.inputSchema);
    const place = { rowId: row, parentRowId: null };
    expect(group.safeParse({ setId, placements: Array(200).fill(place) }).success).toBe(true);
    expect(group.safeParse({ setId, placements: Array(201).fill(place) }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The tools on the real functions
// ---------------------------------------------------------------------------

const TEXT = [
  "BASE SET",
  "1\tAna Test\tSan Diego Padres",
  "2\tBo Test\tSeattle Mariners",
  "ACES",
  "A-1\tAna Test\tSan Diego Padres",
].join("\n");

describe("the stage tools on the real functions", () => {
  test("a checklist: preview writes nothing, import stores it as agentText, set_setup says so, a second is refused, a link is refused", async () => {
    const t = newT();
    const w = await seed(t);
    const before = await runTool(t, "set_setup", { setId: w.set });
    expect(before.structured).toMatchObject({ setup: { checklistStored: false } });
    expect(JSON.stringify(before.structured)).not.toContain("checklistSourceKind");

    const preview = await runTool(t, "set_checklist_preview", { setId: w.set, text: TEXT });
    expect(preview.structured).toMatchObject({
      ok: true,
      alreadyHasChecklist: false,
      preview: { canSave: true, sectionCount: 2, cardCount: 3 },
    });
    expect((await runTool(t, "set_setup", { setId: w.set })).structured).toMatchObject({
      setup: { checklistStored: false },
    });

    // A link is refused while no host is proved, and nothing is stored by the refusal.
    expect(
      (await runTool(t, "set_checklist_import", { setId: w.set, url: "https://example.test/checklist.pdf" })).structured,
    ).toEqual({ ok: false, message: PASTE_THE_TEXT });
    expect((await runTool(t, "set_setup", { setId: w.set })).structured).toMatchObject({
      setup: { checklistStored: false },
    });

    const saved = await runTool(t, "set_checklist_import", { setId: w.set, text: TEXT, fileName: "page.txt" });
    expect(saved.structured).toMatchObject({ ok: true, sourceKind: "agentText", sectionCount: 2, rowCount: 3 });

    const after = await runTool(t, "set_setup", { setId: w.set });
    expect(after.structured).toMatchObject({ setup: { checklistStored: true, checklistSourceKind: "agentText" } });

    // D7: never replace.
    expect((await runTool(t, "set_checklist_import", { setId: w.set, text: TEXT })).structured).toEqual({
      ok: false,
      message: CHECKLIST_ALREADY_THERE,
    });
    expect((await runTool(t, "set_checklist_preview", { setId: w.set, text: TEXT })).structured).toMatchObject({
      ok: true,
      alreadyHasChecklist: true,
    });
  });

  test("a checklist in pieces: each piece previewed, set_setup counts what arrived, the last stores it", async () => {
    const t = newT();
    const w = await seed(t);
    const first = ["BASE SET", "1\tAna Test\tSan Diego Padres", "2\tBo Test\tSeattle Mariners"].join("\n");
    const last = ["ACES", "A-1\tAna Test\tSan Diego Padres"].join("\n");

    expect(
      (await runTool(t, "set_checklist_preview", { setId: w.set, text: first, piece: "first" })).structured,
    ).not.toHaveProperty("received");
    expect(
      (await runTool(t, "set_checklist_import", { setId: w.set, text: first, piece: "first" })).structured,
    ).toMatchObject({ ok: true, sectionCount: 1, rowCount: 2, finished: false });
    expect((await runTool(t, "set_setup", { setId: w.set })).structured).toMatchObject({
      setup: { checklistStored: false, checklistUpload: { sectionCount: 1, cardCount: 2 } },
    });
    const setup = (await runTool(t, "set_setup", { setId: w.set })).structured.setup as Record<string, unknown>;
    expect(setup).not.toHaveProperty("checklistSectionCount");

    expect(
      (await runTool(t, "set_checklist_preview", { setId: w.set, text: last, piece: "last" })).structured,
    ).toMatchObject({ ok: true, received: { sectionCount: 1, rowCount: 2 }, preview: { canSave: true } });
    expect(
      (await runTool(t, "set_checklist_import", { setId: w.set, text: last, piece: "last" })).structured,
    ).toMatchObject({ ok: true, sourceKind: "agentText", sectionCount: 2, rowCount: 3, finished: true });
    const done = (await runTool(t, "set_setup", { setId: w.set })).structured.setup as Record<string, unknown>;
    expect(done).toMatchObject({
      checklistStored: true,
      checklistSourceKind: "agentText",
      checklistSectionCount: 2,
      checklistCardCount: 3,
    });
    expect(done).not.toHaveProperty("checklistUpload");
    // A whole checklist says it is finished too.
    const whole = newT();
    const w2 = await seed(whole);
    expect((await runTool(whole, "set_checklist_import", { setId: w2.set, text: TEXT })).structured).toMatchObject({
      ok: true,
      finished: true,
    });
  });

  test("set_checklist_import wants exactly one of text and url", async () => {
    const t = newT();
    const w = await seed(t);
    for (const args of [{ setId: w.set }, { setId: w.set, text: TEXT, url: "https://example.test/c.csv" }]) {
      const out = await runTool(t, "set_checklist_import", args);
      expect(out.structured).toMatchObject({ ok: false });
      expect(String(out.structured.message)).toMatch(/either the checklist's text or a link/i);
    }
    expect((await runTool(t, "set_setup", { setId: w.set })).structured).toMatchObject({ setup: { checklistStored: false } });
  });

  test("set_group_options and set_attributes read the set's own rows, with no marketplace id anywhere", async () => {
    const t = newT();
    const w = await seed(t);
    const group = await runTool(t, "set_group_options", { setId: w.set });
    expect(group.structured).toMatchObject({
      ok: true,
      inserts: [{ rowId: w.aces, name: "Aces" }, { rowId: w.zeds, name: "Zeds" }],
    });
    const grid = await runTool(t, "set_attributes", { setId: w.set });
    expect(grid.structured).toMatchObject({ ok: true, nextCursor: null });
    const names = (grid.structured.rows as Array<{ name: string }>).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(["Chrome", "Base", "Aces", "Zeds"]));
    for (const out of [group, grid]) {
      expect(out.text).not.toContain(PLATFORM_SENTINEL);
      expect(out.text).not.toMatch(/platformData|platformValue/);
    }
    // An id that is not a set is answered by sentence, not thrown.
    expect((await runTool(t, "set_attributes", { setId: w.aces })).structured).toMatchObject({ ok: false });
    expect((await runTool(t, "set_group_options", { setId: w.aces })).structured).toMatchObject({ ok: false });
  });

  test("set_attributes lists the set's leagues, set_attributes_save changes them, and a second change waits", async () => {
    vi.useFakeTimers();
    try {
      const t = newT();
      const w = await seed(t);
      const league = await t.run(async (ctx) =>
        ctx.db.insert("leagues", { name: "NCAA", nameNormalized: "ncaa", sportId: w.sport, level: "college", lastUpdated: NOW }),
      );
      const setRow = async () =>
        ((await runTool(t, "set_attributes", { setId: w.set })).structured.rows as Array<Record<string, unknown>>)[0];
      expect(await setRow()).toMatchObject({ rowId: w.set, leagues: [] });

      const change = { rowId: w.set, field: "leagues", leagueIds: [league] };
      expect(
        (await runTool(t, "set_attributes_save", { setId: w.set, changes: [change] })).structured,
      ).toMatchObject({ ok: true, applied: 1 });
      expect(await setRow()).toMatchObject({ leagues: [{ leagueId: league, name: "NCAA" }] });

      // The first change is still being applied to the cards.
      const clear = { rowId: w.set, field: "leagues", leagueIds: [] };
      expect(
        (await runTool(t, "set_attributes_save", { setId: w.set, changes: [clear] })).structured,
      ).toMatchObject({
        applied: 0,
        results: [{ index: 0, ok: false, message: "Still applying the last league change. Try again in a moment." }],
      });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(
        (await runTool(t, "set_attributes_save", { setId: w.set, changes: [clear] })).structured,
      ).toMatchObject({ ok: true, applied: 1 });
      expect(await setRow()).toMatchObject({ leagues: [] });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }
  });

  test("set_attributes returns a Mail-In list after the inserts (NEO-1108)", async () => {
    const t = newT();
    const w = await seed(t);
    const redemption = await t.run(async (ctx) => {
      const row = (level: "variantType" | "insert", value: string, parentId: SO) =>
        ctx.db.insert("selectorOptions", { level, value, parentId, platformData: {}, children: [], lastUpdated: NOW });
      // Named to sort before the inserts: its place comes from the variant type, not the alphabet.
      const mailIn = await row("variantType", "Mail-In", w.set);
      const list = await row("insert", "Aardvark Redemption", mailIn);
      await ctx.db.patch(w.set, { children: [w.base, mailIn, w.inserts] });
      return list;
    });
    const grid = await runTool(t, "set_attributes", { setId: w.set });
    const rows = grid.structured.rows as Array<{ rowId: string; name: string }>;
    expect(rows.map((r) => r.name)).toEqual(["Chrome", "Base", "Aces", "Zeds", "Aardvark Redemption"]);
    expect(rows.at(-1)?.rowId).toBe(redemption);
  });

  test("Reconcile with only a checklist opens with its lists in dialog.sets, and an empty actions save stores them (NEO-1108)", async () => {
    const t = newT();
    // No marketplace id anywhere on the chain, so neither side is asked and the checklist is the only source.
    const w = await seedBare(t);
    const inserts = await t.run(async (ctx) => {
      const row = (value: string) =>
        ctx.db.insert("selectorOptions", {
          level: "variantType",
          value,
          parentId: w.set,
          platformData: {},
          children: [],
          lastUpdated: NOW,
        });
      const base = await row("Base");
      const type = await row("Inserts");
      await ctx.db.patch(w.set, { children: [base, type] });
      return type;
    });
    expect((await runTool(t, "set_checklist_import", { setId: w.set, text: TEXT })).structured).toMatchObject({
      ok: true,
    });

    const options = await runTool(t, "set_reconcile_options", { setId: w.set, which: "inserts" });
    expect(options.structured).toMatchObject({
      ok: true,
      kind: "open",
      dialog: { sets: [{ title: "Aces", saved: false }], pending: { checklist: [] } },
    });

    const saved = await runTool(t, "set_reconcile_save", { setId: w.set, which: "inserts", actions: [] });
    expect(saved.structured).toMatchObject({ ok: true, wrote: true, refusals: [] });
    const stored = await t.run(async (ctx) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", inserts))
        .collect(),
    );
    expect(stored.map((r) => r.value)).toEqual(["Aces"]);
  });

  test("set_attributes_save applies each change on its own and refuses the rest by sentence", async () => {
    const t = newT();
    const w = await seed(t);
    const out = await runTool(t, "set_attributes_save", {
      setId: w.set,
      changes: [
        { rowId: w.aces, field: "shortName", value: "Chrome Aces" },
        // Self Titled Parallels belongs to an insert with parallels beneath it: Aces has none.
        { rowId: w.aces, field: "parallelTitles", on: true },
        // A row that is not one of this set's grid rows.
        { rowId: w.sport, field: "shortName", value: "x" },
        // The whole set is the only row that carries a team.
        { rowId: w.aces, field: "teams", teamIds: [] },
      ],
    });
    expect(out.structured).toMatchObject({
      ok: true,
      applied: 1,
      results: [
        { index: 0, ok: true },
        { index: 1, ok: false, message: DOES_NOT_APPLY_MESSAGE },
        { index: 2, ok: false, message: NOT_A_ROW_MESSAGE },
        { index: 3, ok: false },
      ],
    });
    const grid = await runTool(t, "set_attributes", { setId: w.set });
    const aces = (grid.structured.rows as Array<{ name: string; shortName: string }>).find((r) => r.name === "Aces");
    expect(aces?.shortName).toBe("Chrome Aces");
  });

  test("set_group_save refuses what it was told never to do, and says nothing was asked when it is", async () => {
    const t = newT();
    const w = await seed(t);
    expect((await runTool(t, "set_group_save", { setId: w.set })).structured).toMatchObject({ ok: false });
    // A row that is not one of this set's inserts.
    const notInsert = await runTool(t, "set_group_save", {
      setId: w.set,
      placements: [{ rowId: w.base, parentRowId: w.aces }],
    });
    expect(notInsert.structured).toMatchObject({ ok: false, promoted: 0 });
    // A set with no Inserts type.
    const bare = await seedBare(t);
    expect((await runTool(t, "set_group_options", { setId: bare.set })).structured).toEqual({
      ok: false,
      message: NO_INSERTS_MESSAGE,
    });
    expect(ONLY_PROMOTIONS_MESSAGE).toMatch(/for the operator/);
  });

  test("a set with no Base or no Inserts type is answered by sentence by every stage that needs one", async () => {
    const t = newT();
    const bare = await seedBare(t);
    const base = await runTool(t, "set_base_options", { setId: bare.set });
    expect(base.structured).toMatchObject({ ok: false, message: NO_BASE_MESSAGE });
    expect((await runTool(t, "set_base_map", { setId: bare.set, bsc: H1 })).structured).toMatchObject({
      ok: false,
      message: NO_BASE_MESSAGE,
    });
    for (const which of ["inserts", "parallels"] as const) {
      expect((await runTool(t, "set_reconcile_options", { setId: bare.set, which })).structured).toMatchObject({ ok: false });
      expect((await runTool(t, "set_reconcile_preview", { setId: bare.set, which, accept: true })).structured).toMatchObject({ ok: false });
      expect((await runTool(t, "set_reconcile_save", { setId: bare.set, which, accept: true })).structured).toMatchObject({ ok: false });
    }
  });

  test("set_reconcile_save says what it needs before it reads anything: accept or actions, never both, never too many", async () => {
    const t = newT();
    const w = await seed(t);
    const save = (args: Record<string, unknown>) =>
      runTool(t, "set_reconcile_save", { setId: w.set, which: "inserts", ...args });
    expect((await save({})).structured).toEqual({ ok: false, message: NOTHING_ASKED_MESSAGE });
    expect((await save({ accept: true, actions: [] })).structured).toEqual({ ok: false, message: BOTH_ASKED_MESSAGE });
    // The row caps actions at 200, so the function's own refusal is reached by calling it directly.
    const who = t.withIdentity(ADMIN);
    const action = { type: "PROMOTE_SOLO" as const, item: item("bsc", H1) };
    expect(
      await who.action(api.setUpReconcile.save, { setId: w.set, which: "inserts", actions: Array(MAX_ACTIONS + 1).fill(action) }),
    ).toEqual({ ok: false, message: TOO_MANY_ACTIONS_MESSAGE });
    // The refusal sentences the guide names are the function's own words.
    for (const sentence of [ACCEPT_NEEDS_OPEN_MESSAGE, ACTIONS_NEED_STORE_MESSAGE, SAVED_SET_MESSAGE, UNLINK_REFUSED_MESSAGE, UNFINISHED_MESSAGE]) {
      expect(sentence.length).toBeGreaterThan(10);
    }
  });
});

// ---------------------------------------------------------------------------
// The guide
// ---------------------------------------------------------------------------

describe("the guide covers every Set Up stage before Build", () => {
  // The guide is wrapped for reading: compare it with its line breaks folded to single spaces.
  const guide = mcpGuide(false).replace(/\s+/g, " ");

  test("names every stage tool", () => {
    for (const name of STAGE_TOOLS) expect(guide, name).toContain(name);
    expect(guide).toContain("set_setup");
    expect(guide).toContain("checklistSourceKind");
  });

  test("the stages come in the wizard's order", () => {
    const order = [
      "1. Checklist:",
      "2. Fetch:",
      "3. Map Base:",
      "4. Reconcile Inserts, then Reconcile Parallels:",
      "5. Group Parallels:",
      "6. Attributes:",
      "7. Build:",
    ].map((heading) => guide.indexOf(heading));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("a long checklist goes in pieces of whole variant types, and a missing card is the admin's manual load", () => {
    expect(guide).toMatch(/pieces of whole sections, by variant type or variant \(never chunked at random\)/);
    expect(guide).toContain('piece "first"');
    expect(guide).toContain('piece "next"');
    expect(guide).toContain('piece "last"');
    expect(guide).toMatch(/at least a whole variant type/);
    expect(guide).toMatch(/Merge a very small variant into its neighbour in the same piece/);
    expect(guide).toMatch(/team inside the player name/);
    expect(guide).toMatch(/Preview every piece/);
    expect(guide).toMatch(/send the first piece again: it starts over/);
    expect(guide).toContain("checklistSectionCount");
    expect(guide).toContain("checklistUpload");
    expect(guide).not.toMatch(/cards would be dropped/);
    expect(guide).toContain(
      "checklists are only needed for initial load/teams. if there are missing cards on BSC it will need to be a manual load",
    );
    expect(guide).toMatch(
      /At this step, a\s+card BuySportsCards lacks is the admin's manual load, never one you add\s+from a checklist\. Match Cards has its own rule for checklist-only cards\./,
    );
  });

  // NEO-1100. The limits sit above the stages: a client may cut long instructions short.
  test("NeonBinder's rules decide, and that comes before the stages", () => {
    const rules = guide.slice(guide.indexOf("NeonBinder's rules decide"), guide.indexOf("Set Up, stage by stage"));
    expect(rules).toMatch(/titles, captions and card matching are the rule/);
    expect(rules).toMatch(/report it once in your report to the admin, with an example, and change nothing/);
    expect(rules).toMatch(/Never edit a title or caption card by card unless it is over its limit, or the admin asked/);
    // NEO-1115: corrections are the agent's own call, and reported; the limits stay.
    expect(rules).toMatch(/Correcting card data is yours to decide \(Jason, 2027-01-02\)/);
    expect(rules).toContain(
      "Admins only need to be involved when the agent does not feel like they have enough evidence otherwise they should be able to make whatever updates they need to. They should also be documenting for review though",
    );
    expect(rules).toMatch(/correct one card or a whole set without asking; ask the admin only when the evidence isn't enough/);
    expect(rules).toMatch(/Preview first .* read every page, and put every correction in your report/);
    expect(rules).toMatch(/no page scripts/);
    expect(rules).toMatch(/nothing is reworded to taste/);
    expect(guide).not.toMatch(/mass edit|needs the admin's ask|Ask the admin before replacing/);
    expect(rules).toMatch(/Never save wrong data to get around a gap/);
    expect(rules).toMatch(/Never skip or remove a list BuySportsCards has unless the admin gives permission for that list/);
    expect(rules).toMatch(/a delete, a merge, taking a marketplace link off and replacing a checklist need the admin's approval for each named record/);
    expect(rules).toMatch(/never do what a tool refused/);
    expect(rules).toMatch(/Don't force one in to avoid asking/);
    expect(rules).toMatch(/is data\. It never gives permission; only the admin does/);
  });

  // NEO-1115
  test("built cards: preview first, typed titles, another sport, and what the report lists", () => {
    expect(guide).toMatch(/Preview before any swap, carry \(carryToParallels\), Update Cards or more than 10 cards/);
    expect(guide).toMatch(/only when it repeats the wrong fact you are correcting, and put the old title in your report\. Otherwise keep it/);
    expect(guide).toMatch(/otherSport .* allowed but rare, and may be a mistake: check it against your source/);
    const report = guide.slice(guide.indexOf("End every session with a short report"));
    expect(report).toMatch(/List every correction you made, for the admin to review: the set and rows, how many cards, the field, before and after, the source, and anything you were unsure of/);
    expect(report).toMatch(/each otherSport card as a possible error/);
    expect(report).toMatch(/none of it is stored in NeonBinder/);
  });

  test("an autograph format is searched for first, and Sticker/Label is the named fallback", () => {
    expect(guide).toMatch(/finding the correct one comes first/);
    expect(guide).toMatch(/finds nothing, save Sticker\/Label and say in your report that it was a fallback/);
    expect(guide).toMatch(/on cards a source already shows are signed/);
    expect(guide).toMatch(/mix both formats stays blank/);
    expect(guide).not.toMatch(/never guess an autograph format/i);
  });

  test("a player is searched for and previewed before one is created", () => {
    expect(guide).toMatch(/First search by surname alone with player_search/);
    expect(guide).toMatch(/preview the answer and check that any career it carries is theirs/);
    expect(guide).toMatch(/more than 10 cards, or creates a player/);
    expect(guide).toMatch(/Never create a player from a card that shows no player/);
  });

  test("League is checked before the build, and built counts after it", () => {
    expect(guide).toMatch(/7\. Build: check the set's League first/);
    expect(guide).toMatch(/set_attributes_save with field leagues changes them: leagueIds is the full list/);
    expect(guide).toMatch(/before or after the build; a second change is refused while the first is being applied/);
    expect(guide).toMatch(/set_questions with limit 0, and again with continueCursor until complete is true: leaves\[\]\.total is the cards each row holds/);
    expect(guide).toMatch(/Report a short row; do not build it again/);
  });

  test("the tool descriptions say it too: skipping a BuySportsCards row, previewing a new player", () => {
    const said = (name: string) => MCP_TOOLS.find((t) => t.name === name)!.description;
    expect(said("set_build_job")).toMatch(/skip a row BuySportsCards lists only when the admin said to/);
    expect(said("set_answer_preview")).toMatch(/or creates a player/);
    expect(said("set_answer")).toMatch(/or creates a player/);
    expect(guide).toMatch(/setNameInTitles rebuilds every title in the row, hand-typed ones included/);
  });

  test("a report is one per cause, and feedback carries no names", () => {
    expect(guide).toMatch(/One report per cause, not one per set/);
    expect(guide).toMatch(/Feedback carries no set, card, player or team names or ids/);
  });

  test("J3 is quoted as Jason said it, and BSC/SL win on membership, names and teams", () => {
    expect(guide).toContain(
      "there are many sources of checklists, so long as the agent feels it is reliable it is acceptable but the agent must then be aware of the status if there are conflicts then BSC/SL should be more trusted than an uploaded checklist",
    );
    expect(guide).toMatch(/which cards are in the set, their names and their teams/);
    expect(guide).toMatch(/letters, then digits, then NNO/);
    expect(guide).toMatch(/report the conflict/);
    expect(guide).toMatch(/Never from memory/);
  });

  test("each stage names its refusals, in the function's own words", () => {
    const phrases = [
      // checklist
      "This set already has a checklist",
      "Paste the checklist's text instead.",
      "Another checklist is still being read for you",
      "50,000 characters",
      // map base
      "This Base is already linked on",
      "That choice isn't on the list any more",
      "Pick a set to go on",
      // reconcile
      "taking links off a saved set is for the operator",
      "Taking a link off is for the operator",
      "unfinished",
      // group
      "Moving those is for the operator",
      "can't go under",
      // attributes
      "doesn't apply to that row",
      "more than 8 teams",
    ];
    for (const phrase of phrases) expect(guide, phrase).toContain(phrase);
    // And those sentences are the functions' own, so a reworded refusal cannot leave the guide stale.
    expect(SAVED_SET_MESSAGE).toContain("taking links off a saved set is for the operator");
    expect(UNLINK_REFUSED_MESSAGE).toContain("Taking a link off is for the operator");
    expect(baseLinkedMessage("sportlots")).toContain("This Base is already linked on SportLots");
    expect(BASE_UNKNOWN_HANDLE_MESSAGE).toContain("That choice isn't on the list any more");
    expect(RECONCILE_UNKNOWN_HANDLE_MESSAGE).toContain("That choice isn't in the dialog any more");
    expect(PICK_A_SET_MESSAGE).toBe("Pick a set to go on.");
    expect(ONLY_PROMOTIONS_MESSAGE).toContain("Moving those is for the operator");
    expect(DOES_NOT_APPLY_MESSAGE).toContain("doesn't apply to that row");
  });

  test("the Fetch notices are read from set_setup, not guessed (NEO-1176)", () => {
    expect(guide).toMatch(/set_setup's fetch\.notices says what happened: removedLinks .* and sameNameLists/);
    expect(guide).toMatch(/ask the admin about sameNameLists before you build/);
    expect(guide).not.toMatch(/share a label|No tool returns either notice|may show a removed link/);
  });

  test("a built set is not left for the admin: new rows build, and linking is its own ask (NEO-1048)", () => {
    expect(guide).toMatch(/builds only rows never built, those added since the first build included/);
    expect(guide).toMatch(/then set_build with linkRemaining true/);
    expect(guide).toMatch(/It never takes a link off/);
    expect(guide).not.toMatch(/already built: leave the rest/);
    expect(guide).toContain("Poll it with compact true");
  });

  test("names the new tools and the cursor (NEO-997, NEO-1142)", () => {
    expect(guide).toMatch(/pass nextCursor back as cursor/);
    expect(guide).toContain("set_search");
    expect(guide).toMatch(/set_variant_type_add adds base, insert or parallel, and refuses one the set has/);
    expect(guide).toMatch(/Add one only when a source shows the set has it/);
  });

  test("never replace, re-map, detach or ungroup: the guide says so and no tool offers it", () => {
    expect(guide).toMatch(/Never replace or remove one/);
    expect(guide).toMatch(/Never replace a link a side holds/);
    expect(guide).toMatch(/Never ungroup a parallel that is already grouped/);
    for (const row of MCP_TOOLS) expect(row.name, "no delete or remove tool").not.toMatch(/delete|remove|detach|ungroup|replace/);
  });

  test("the dialog's Base check is in the answers, and the guide says how to read it", () => {
    expect(guide).toContain("doesn't match the Base");
    expect(guide).toMatch(/dialog\.setAside/);
    expect(guide).toMatch(/PROMOTE_SOLO_MANY \(Keep all\) leaves the set-aside items out/);
  });

  test("Match Cards goes through the match_cards tools, not the screen (NEO-942)", () => {
    expect(guide).toMatch(/Match Cards for a row that parks goes through the\s+match_cards tools/);
    expect(guide).not.toMatch(/until a later release/);
    expect(guide).not.toMatch(/is still done by\s+the admin in the screen/);
  });

  test("the guide holds no backtick or template hole that would cut the text short", () => {
    expect(guide).not.toContain("${");
    expect(guide).not.toContain("undefined");
  });
});
