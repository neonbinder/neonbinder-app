/**
 * NEO-941 (D8) — a set's checklist, brought in by the server: pasted text or a
 * link. The MCP's `set_checklist_preview` and `set_checklist_import` call these;
 * nothing else does (the web panel reads the file in the browser).
 *
 *   preview({ setId, text })            what the panel's preview shows, writes nothing
 *   import({ setId, text | url, ... })  reads, then saves through the panel's own
 *                                       start → addSections × N → finish
 *
 * Rules, each from a decision on the ticket:
 *  - D7 ("The agent never replaces or removes a checklist"): a set that already
 *    has a checklist is refused, here and again inside `start` and `finish`
 *    (`refuseIfReady`), so two racing imports cannot both land.
 *  - D8 / J3 (Jason, 2026-12-22: "so long as the agent feels it is reliable it is
 *    acceptable but the agent must then be aware of the status if there are
 *    conflicts then BSC/SL should be more trusted than an uploaded checklist"):
 *    text and a link both save, and the header says which (`sourceKind`).
 *  - The parse is the panel's, byte for byte: the same `readChecklistFile` /
 *    `readChecklistSections` with the deployment's name tags and the set's year
 *    (`useNameTags`, `PublishedChecklistPanel`). No parser rule lives here.
 *  - One read in flight per user (S3); a refused or failed read writes nothing,
 *    because `start` runs only after a successful parse.
 *
 * Default runtime (the step 0 spike: several times faster than `"use node"`).
 * Every function is `requireAdmin`; refusals that are about the checklist come
 * back as `{ ok: false, message }` in words the agent can act on.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { action } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { CHECKLIST_ALREADY_THERE } from "./publishedChecklists";
import { publishedChecklistFormatValidator, publishedChecklistSourceKindValidator } from "./schema";
import { nameTagSetOf } from "../lib/cards/staff-code-tokens";
import {
  planChecklistBatches,
  uploadChecklist,
  uploadFailure,
  type ChecklistUploadApi,
} from "./lib/publishedChecklistUpload";
import {
  previewOf,
  readImportText,
  readImportUrl,
  type ImportRead,
  type ImportReadDeps,
} from "./lib/checklists/importRead";
import { serverChecklistReaders } from "./lib/checklists/loadPdfjsServer";
import { READ_IN_FLIGHT, releaseChecklistRead, takeChecklistRead } from "./lib/checklists/readLimiter";

const NOT_A_SET = "A checklist can only be added to a set. Pick the set, then import it there.";
const ONE_SOURCE = "Give either the checklist's text or a link to it, not both and not neither.";

const previewValidator = v.object({
  fileName: v.string(),
  format: publishedChecklistFormatValidator,
  sourceKind: publishedChecklistSourceKindValidator,
  summary: v.string(),
  sectionCount: v.number(),
  cardCount: v.number(),
  canSave: v.boolean(),
  problem: v.optional(v.string()),
  sections: v.array(
    v.object({
      name: v.string(),
      group: v.optional(v.string()),
      cards: v.number(),
      numbers: v.string(),
    }),
  ),
  skippedSections: v.array(v.object({ name: v.string(), cards: v.number(), reason: v.string() })),
  skippedLines: v.array(
    v.object({
      reason: v.string(),
      count: v.number(),
      lines: v.array(
        v.object({
          line: v.number(),
          page: v.optional(v.number()),
          sheet: v.optional(v.string()),
          text: v.string(),
        }),
      ),
    }),
  ),
  sampleTeams: v.array(v.string()),
});

const refusalValidator = v.object({ ok: v.literal(false), message: v.string() });

const previewResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    preview: previewValidator,
    /** The set already has a checklist, so an import would be refused (D7). */
    alreadyHasChecklist: v.boolean(),
  }),
  refusalValidator,
);

const importResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    fileName: v.string(),
    format: publishedChecklistFormatValidator,
    sourceKind: publishedChecklistSourceKindValidator,
    sectionCount: v.number(),
    rowCount: v.number(),
    summary: v.string(),
  }),
  refusalValidator,
);

// The handlers call `api.*`, whose type includes this module: their results are
// written out so TypeScript never has to infer them through that loop.
type PreviewResult = Infer<typeof previewResultValidator>;
type ImportResult = Infer<typeof importResultValidator>;

/** The set's year and name tags, as the panel hands them to its parse. */
async function readDeps(ctx: ActionCtx, setId: Id<"selectorOptions">) {
  const chain = await ctx.runQuery(internal.selectorOptions.getAncestorChainInternal, { id: setId });
  if (chain.length === 0 || chain[chain.length - 1].level !== "setName") return null;
  const tokens = await ctx.runQuery(internal.attributeTags.nameTagTokens, {});
  const deps: ImportReadDeps = {
    nameTags: nameTagSetOf(tokens),
    setYear: chain.find((c) => c.level === "year")?.value ?? null,
    readers: serverChecklistReaders,
  };
  return deps;
}

/** The panel's three calls, over the caller's own identity, stamped as this source and never replacing. */
function uploadApiFor(
  ctx: ActionCtx,
  sourceKind: "link" | "agentText",
): ChecklistUploadApi {
  return {
    start: (args) =>
      ctx.runMutation(api.publishedChecklists.start, { ...args, sourceKind, refuseIfReady: true }),
    addSections: (args) => ctx.runMutation(api.publishedChecklists.addSections, args),
    finish: (args) => ctx.runMutation(api.publishedChecklists.finish, { ...args, refuseIfReady: true }),
  };
}

export const preview = action({
  args: { setId: v.id("selectorOptions"), text: v.string(), fileName: v.optional(v.string()) },
  returns: previewResultValidator,
  handler: async (ctx, args): Promise<PreviewResult> => {
    const userId = await requireAdmin(ctx);
    if (!(await takeChecklistRead(ctx, userId))) return { ok: false as const, message: READ_IN_FLIGHT };
    try {
      const deps = await readDeps(ctx, args.setId);
      if (!deps) return { ok: false as const, message: NOT_A_SET };
      const read = readImportText(args.text, args.fileName, deps);
      if (!read.ok) return read;
      const existing: { checklistId: Id<"publishedChecklists"> } | null = await ctx.runQuery(
        api.publishedChecklists.getForSet,
        { setId: args.setId },
      );
      return { ok: true as const, preview: previewOf(read), alreadyHasChecklist: existing !== null };
    } finally {
      await releaseChecklistRead(ctx, userId);
    }
  },
});

/** The reading of the import's source, or the sentence that says why not. */
async function readSource(
  args: { text?: string; url?: string; fileName?: string },
  deps: ImportReadDeps,
): Promise<ImportRead> {
  if ((args.text === undefined) === (args.url === undefined)) return { ok: false, message: ONE_SOURCE };
  return args.text !== undefined
    ? readImportText(args.text, args.fileName, deps)
    : await readImportUrl(args.url as string, args.fileName, deps);
}

/** What the agent is told when a save call is refused. */
function saveFailureMessage(error: unknown): string {
  if (error instanceof ConvexError && error.data === CHECKLIST_ALREADY_THERE) return CHECKLIST_ALREADY_THERE;
  return uploadFailure(error).message;
}

const importAction = action({
  args: {
    setId: v.id("selectorOptions"),
    text: v.optional(v.string()),
    url: v.optional(v.string()),
    fileName: v.optional(v.string()),
  },
  returns: importResultValidator,
  handler: async (ctx, args): Promise<ImportResult> => {
    const userId = await requireAdmin(ctx);
    if (!(await takeChecklistRead(ctx, userId))) return { ok: false as const, message: READ_IN_FLIGHT };
    try {
      const deps = await readDeps(ctx, args.setId);
      if (!deps) return { ok: false as const, message: NOT_A_SET };
      // D7, early (the writes ask again): never replace, so never read for nothing.
      const existing: { checklistId: Id<"publishedChecklists"> } | null = await ctx.runQuery(
        api.publishedChecklists.getForSet,
        { setId: args.setId },
      );
      if (existing !== null) {
        return { ok: false as const, message: CHECKLIST_ALREADY_THERE };
      }
      const read = await readSource(args, deps);
      if (!read.ok) return read;
      const preview = previewOf(read);
      if (!preview.canSave) return { ok: false as const, message: preview.problem ?? "Nothing to save." };

      // A parse that failed above wrote nothing: `start` is the first write.
      const saved = await uploadChecklist(uploadApiFor(ctx, read.sourceKind), {
        setId: args.setId,
        fileName: read.fileName,
        format: read.format,
        batches: planChecklistBatches(read.parsed.sections),
      });
      if (!saved.ok) {
        return {
          ok: false as const,
          message: "stopped" in saved && saved.stopped ? "The save stopped." : saveFailureMessage((saved as { error: unknown }).error),
        };
      }
      return {
        ok: true as const,
        fileName: read.fileName,
        format: read.format,
        sourceKind: read.sourceKind,
        sectionCount: saved.sectionCount,
        rowCount: saved.rowCount,
        summary: preview.summary,
      };
    } finally {
      await releaseChecklistRead(ctx, userId);
    }
  },
});

// `import` is a reserved word, so the action is declared under another name and exported as itself.
export { importAction as import };
