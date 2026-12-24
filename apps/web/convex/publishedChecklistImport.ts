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
import type { ChecklistSectionRow } from "../lib/checklists/checklist-sections";
import { checkPublishedChecklist } from "./lib/publishedChecklistCheck";
import { checkSectionBody } from "./lib/publishedChecklistSectionCheck";
import {
  planChecklistBatches,
  rowBytes,
  uploadChecklist,
  uploadFailure,
  type ChecklistUploadApi,
} from "./lib/publishedChecklistUpload";
import {
  previewOf,
  readImportText,
  readImportUrl,
  type ImportPiece,
  type ImportRead,
  type ImportReadDeps,
  type PieceReceived,
} from "./lib/checklists/importRead";
import {
  BATCH_MAX_BYTES,
  MAX_CHECKLIST_BYTES,
  MAX_CHECKLIST_ROWS,
  MAX_SECTIONS,
  MAX_SECTION_BYTES,
  checkSectionName,
  sectionFingerprint,
  sectionKeyOf,
} from "./lib/publishedChecklistSections";
import { serverChecklistReaders } from "./lib/checklists/loadPdfjsServer";
import { READ_IN_FLIGHT, releaseChecklistRead, takeChecklistRead } from "./lib/checklists/readLimiter";

const NOT_A_SET = "A checklist can only be added to a set. Pick the set, then import it there.";
const ONE_SOURCE = "Give either the checklist's text or a link to it, not both and not neither.";
const PIECE_NEEDS_TEXT = "A link is read whole; send pieces as text.";
const NO_OPEN_UPLOAD =
  'No checklist upload of yours is open on this set. Send the first piece with piece "first".';
const duplicateSection = (name: string) =>
  `Section "${name}" already arrived in an earlier piece. Send each section once; if this piece was already saved, send the next one.`;
const sectionCollision = (name: string) =>
  `A section named "${name}" is already saved with different cards. Send the first piece again and put sections that share a heading together in one piece.`;
const PARTLY_STORED =
  "Some of this piece's sections are already saved and some are not, so it is only partly stored. Send the first piece again to start over. Send sections that share a heading together in one piece.";

const pieceValidator = v.union(v.literal("first"), v.literal("next"), v.literal("last"));
const receivedValidator = v.object({ sectionCount: v.number(), rowCount: v.number() });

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
    /** NEO-941: for a `next` or `last` piece, what the earlier pieces put there; absent otherwise. */
    received: v.optional(receivedValidator),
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
    /** NEO-941: false for a `first` or `next` piece (the checklist is not stored yet); true otherwise. */
    finished: v.boolean(),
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
  args: {
    setId: v.id("selectorOptions"),
    text: v.string(),
    fileName: v.optional(v.string()),
    piece: v.optional(pieceValidator),
  },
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
      // NEO-941: a `next` or `last` piece says what the earlier pieces have put there.
      const own =
        args.piece === "next" || args.piece === "last"
          ? await ctx.runQuery(internal.publishedChecklists.ownAgentUpload, { setId: args.setId, userId })
          : null;
      return {
        ok: true as const,
        preview: previewOf(read, args.piece),
        alreadyHasChecklist: existing !== null,
        ...(own ? { received: { sectionCount: own.sectionCount, rowCount: own.rowCount } } : {}),
      };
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

/** The refusal `addSections` would raise for one section over `MAX_SECTION_BYTES`, in the agent's words. */
const sectionTooLarge = (name: string) =>
  saveFailureMessage(
    new ConvexError(`Section “${name}” is too large to store (over ${MAX_SECTION_BYTES / (1024 * 1024)} MB).`),
  );

/**
 * True when the stored section (its group, row count and fingerprint) is exactly the incoming one. The group is
 * compared as `addSections` stores it (trimmed, none when blank): the same cards under two variant types differ by it.
 * A stored section with no fingerprint has another row count than the incoming one (`receivedKeys` reads no rows then).
 */
function sameSection(
  incoming: { group?: string; rows: ChecklistSectionRow[] } | undefined,
  stored: { rowCount: number; group?: string; fingerprint?: string },
): boolean {
  if (!incoming || incoming.rows.length !== stored.rowCount || stored.fingerprint === undefined) return false;
  if ((incoming.group?.trim() || undefined) !== stored.group) return false;
  try {
    // The form `addSections` stores, so a resent section reads the same as the one it already saved.
    const { rows } = checkPublishedChecklist({ rows: incoming.rows })!;
    return sectionFingerprint(rows) === stored.fingerprint;
  } catch {
    // A row the server would refuse is not the section that was stored.
    return false;
  }
}

/** What the agent is told when a save call is refused. */
function saveFailureMessage(error: unknown): string {
  if (error instanceof ConvexError && error.data === CHECKLIST_ALREADY_THERE) return CHECKLIST_ALREADY_THERE;
  return uploadFailure(error).message;
}

/**
 * A resent `last` piece whose sections are all stored already, on an upload that never finished (the call that
 * finished it did not reach the server): finish it with what has arrived, so the checklist is stored and the agent
 * is told so, instead of being told to send a piece there is none of.
 */
async function finishReceived(
  ctx: ActionCtx,
  read: Extract<ImportRead, { ok: true }>,
  summary: string,
  received: PieceReceived & { checklistId: Id<"publishedChecklists"> },
): Promise<ImportResult> {
  try {
    await ctx.runMutation(api.publishedChecklists.finish, {
      checklistId: received.checklistId,
      sectionCount: received.sectionCount,
      rowCount: received.rowCount,
      refuseIfReady: true,
    });
  } catch (error) {
    return { ok: false as const, message: saveFailureMessage(error) };
  }
  return {
    ok: true as const,
    fileName: read.fileName,
    format: read.format,
    sourceKind: read.sourceKind,
    sectionCount: received.sectionCount,
    rowCount: received.rowCount,
    summary,
    finished: true,
  };
}

/**
 * NEO-941 — one piece of a checklist sent in pieces of whole sections. Every
 * piece goes through the panel's own `start` / `addSections` / `finish`:
 *
 *   first   `start` (retiring the caller's own unfinished upload), then this piece's sections
 *   next    this piece's sections, on the caller's own open agent upload
 *   last    this piece's sections, then `finish`
 *
 * It does not reuse `uploadChecklist`: that starts over when a resumed call is
 * refused, which would wipe the pieces already received. The totals are checked
 * before anything is written, so a piece that takes two `addSections` calls
 * cannot half-land on a limit, and every per-section check `addSections` makes
 * runs first (`checkSectionBody`); a section key already received is refused
 * first (a resent piece is refused, never doubled; a resent last piece finishes
 * an upload that never finished). `start` and `finish` still carry
 * `refuseIfReady`, so a piece never replaces a stored checklist.
 */
async function savePiece(
  ctx: ActionCtx,
  args: {
    setId: Id<"selectorOptions">;
    userId: string;
    piece: ImportPiece;
    read: Extract<ImportRead, { ok: true }>;
    summary: string;
  },
): Promise<ImportResult> {
  const { read, piece } = args;
  const refuse = (message: string) => ({ ok: false as const, message });
  // The most one checklist holds, refused before any section is looked up (the lookup is one read per section).
  if (read.parsed.sections.length > MAX_SECTIONS) {
    return refuse(saveFailureMessage(new ConvexError(`A checklist can have at most ${MAX_SECTIONS} sections.`)));
  }
  // `addSections` does not look for a stored checklist (`start` and `finish` do), so a `next` piece asks first.
  if (
    piece === "next" &&
    (await ctx.runQuery(api.publishedChecklists.getForSet, { setId: args.setId })) !== null
  ) {
    return refuse(CHECKLIST_ALREADY_THERE);
  }
  let received: (PieceReceived & { checklistId: Id<"publishedChecklists"> }) | null = null;
  if (piece !== "first") {
    received = await ctx.runQuery(internal.publishedChecklists.ownAgentUpload, {
      setId: args.setId,
      userId: args.userId,
    });
    if (received === null) return refuse(NO_OPEN_UPLOAD);
    const incoming = new Map(read.parsed.sections.map((s) => [sectionKeyOf(s.name), s]));
    const names = new Map(read.parsed.sections.map((s) => [sectionKeyOf(s.name), s.name]));
    const held = await ctx.runQuery(internal.publishedChecklists.receivedKeys, {
      checklistId: received.checklistId,
      keys: [...incoming].map(([key, section]) => ({ key, rowCount: section.rows.length })),
    });
    // A held key that matches the incoming section exactly (group, cards, every field) is a resend; one that differs
    // is a different section under the same heading (two variant types), which would be skipped, so it is refused
    // whatever else the piece holds.
    if (held.length > 0) {
      const differs = held.find((h) => !sameSection(incoming.get(h.key), h));
      if (differs) return refuse(sectionCollision(names.get(differs.key) ?? differs.key));
      if (held.length === names.size) {
        // Every section already stored: a resend of a piece that landed. When it is the last piece, the upload never
        // finished (its finish did not reach the server) and the piece holds the upload's final section (ordinals run
        // from 0, so the header's count less one), finish it now with what has arrived. An earlier piece resent
        // with the `last` label would otherwise finish the upload short.
        if (piece === "last" && Math.max(...held.map((h) => h.ordinal)) === received.sectionCount - 1) {
          return await finishReceived(ctx, read, args.summary, received);
        }
        return refuse(duplicateSection(names.get(held[0].key) ?? held[0].key));
      }
      // Some of them: a piece that half-landed, which stores nothing more until the upload starts over.
      return refuse(PARTLY_STORED);
    }
  }

  const sectionBase = received?.sectionCount ?? 0;
  const rowBase = received?.rowCount ?? 0;
  const sectionTotal = sectionBase + read.parsed.sections.length;
  const rowTotal = rowBase + read.parsed.rowCount;
  if (sectionTotal > MAX_SECTIONS) {
    return refuse(saveFailureMessage(new ConvexError(`A checklist can have at most ${MAX_SECTIONS} sections.`)));
  }
  if (rowTotal > MAX_CHECKLIST_ROWS) {
    return refuse(saveFailureMessage(new ConvexError(`A checklist can have at most ${MAX_CHECKLIST_ROWS} rows.`)));
  }

  // Every per-section check `addSections` makes of a name, group and rows, so a planned piece never fails partway.
  try {
    read.parsed.sections.forEach((section, i) => {
      const name = checkSectionName(section.name, `Section ${sectionBase + i + 1}'s name`);
      checkSectionBody(section, name);
    });
  } catch (error) {
    return refuse(saveFailureMessage(error));
  }

  // The bytes too, planned the way `addSections` adds them up (an upper bound), so a piece that needs two
  // `addSections` calls is refused whole instead of landing half of itself.
  const batches = planChecklistBatches(read.parsed.sections);
  // The per-section limits `addSections` enforces and the parser does not: one section's bytes, and the bytes of a
  // section that has a call to itself. Checked now, so a planned piece never fails partway on a limit.
  for (const section of read.parsed.sections) {
    if (section.rows.reduce((n, r) => n + rowBytes(r), 0) > MAX_SECTION_BYTES) return refuse(sectionTooLarge(section.name));
  }
  for (const batch of batches) {
    if (batch.sections.length === 1 && batch.byteSize > BATCH_MAX_BYTES) {
      return refuse(sectionTooLarge(batch.sections[0].name));
    }
  }
  const byteTotal = (received?.byteSize ?? 0) + batches.reduce((n, b) => n + b.byteSize, 0);
  if (byteTotal > MAX_CHECKLIST_BYTES) {
    return refuse(
      saveFailureMessage(
        new ConvexError(`This checklist is too large to store (over ${MAX_CHECKLIST_BYTES / (1024 * 1024)} MB).`),
      ),
    );
  }

  try {
    let checklistId: Id<"publishedChecklists">;
    if (received) {
      checklistId = received.checklistId;
    } else {
      ({ checklistId } = await ctx.runMutation(api.publishedChecklists.start, {
        setId: args.setId,
        fileName: read.fileName,
        format: read.format,
        sourceKind: "agentText",
        refuseIfReady: true,
      }));
    }
    let counts = { sectionCount: sectionBase, rowCount: rowBase };
    for (const batch of batches) {
      const saved = await ctx.runMutation(api.publishedChecklists.addSections, {
        checklistId,
        firstOrdinal: sectionBase + batch.firstOrdinal,
        sections: batch.sections,
      });
      counts = { sectionCount: saved.sectionCount, rowCount: saved.rowCount };
    }
    if (piece === "last") {
      await ctx.runMutation(api.publishedChecklists.finish, {
        checklistId,
        sectionCount: counts.sectionCount,
        rowCount: counts.rowCount,
        refuseIfReady: true,
      });
    }
    return {
      ok: true as const,
      fileName: read.fileName,
      format: read.format,
      sourceKind: read.sourceKind,
      sectionCount: counts.sectionCount,
      rowCount: counts.rowCount,
      summary: args.summary,
      finished: piece === "last",
    };
  } catch (error) {
    return refuse(saveFailureMessage(error));
  }
}

const importAction = action({
  args: {
    setId: v.id("selectorOptions"),
    text: v.optional(v.string()),
    url: v.optional(v.string()),
    fileName: v.optional(v.string()),
    piece: v.optional(pieceValidator),
  },
  returns: importResultValidator,
  handler: async (ctx, args): Promise<ImportResult> => {
    const userId = await requireAdmin(ctx);
    if (args.piece !== undefined && args.url !== undefined) return { ok: false as const, message: PIECE_NEEDS_TEXT };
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
      const preview = previewOf(read, args.piece);
      if (!preview.canSave) return { ok: false as const, message: preview.problem ?? "Nothing to save." };

      if (args.piece !== undefined) {
        return await savePiece(ctx, { setId: args.setId, userId, piece: args.piece, read, summary: preview.summary });
      }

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
        finished: true,
      };
    } finally {
      await releaseChecklistRead(ctx, userId);
    }
  },
});

// `import` is a reserved word, so the action is declared under another name and exported as itself.
export { importAction as import };
