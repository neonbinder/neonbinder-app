/**
 * NEO-325 / NEO-941 — the Base check's orchestration, without React: the part of
 * `components/SetSelector/base-match-probe.ts` that is not a hook, moved here so the
 * Reconcile dialog (through its hook) and the MCP's Reconcile Parallels
 * (`setUpReconcile`, through `runBaseMatchCheck`) run the SAME batching, the same
 * judging and the same sign-in stop.
 *
 * `lib/cards/base-match.ts` decides (`judgeAgainstBase`, `judgeFirstCard`, `needsCount`);
 * `convex/baseMatchProbe.ts` asks the marketplaces (`probeBscSets`, `probeSlFirstPage`,
 * `probeSlCount`); this module is what sits between: which ids go in which batch, what each
 * answer settles, and when a side stops for want of a sign-in.
 *
 *   - SportLots is two steps. Every id gets its first page (32 ids a call); only an id whose
 *     first card matched, or could not be read, is then counted (8 ids a call), because
 *     counting walks every page. BSC is one step (4 ids a call). Two calls in flight per side.
 *   - When a batch comes back `failed` with kind `signed_out` or `no_sign_in` for EVERY id it
 *     asked about, that side is not asked again: everything of that side not yet answered is
 *     settled as "couldn't be checked" (security F1).
 *   - A probe that failed or was refused is NEVER a mismatch: it is `unverifiable`.
 *
 * Pure of React and of the DOM. `runBaseMatchCheck` takes the three calls as arguments, so the
 * server hands in `ctx.runAction` and a test hands in a stub.
 */

import {
  BASE_MATCH_COPY,
  judgeAgainstBase,
  judgeFirstCard,
  needsCount,
  type BaseJudgement,
  type BaseMatchSide,
  type BaseSignature,
  type ObservedCard,
} from "../../lib/cards/base-match";
import type { BscProbeResult, SlCountResult, SlFirstPageResult } from "./baseMatchProbe";

/** What `getBaseSignatureForVariantType` answers. Anything but `ok` means skip. */
export type BaseSignatureResult =
  | BaseSignature
  | {
      status: "notParallelType" | "noBase" | "manyBases" | "tooManyCards";
    }
  | { status: "noCards"; setUpRun?: true };

/** One pending set's check, as the dialog renders it. */
export type RowCheck =
  | { state: "queued" }
  | { state: "checking" }
  | ({ state: "done" } & BaseJudgement);

export const checkKey = (side: BaseMatchSide, id: string) => `${side}:${id}`;

/** Ids per side, in the order the column lists them. */
export type SideIds = { bsc: readonly string[]; sportlots: readonly string[] };

export const SIDES: readonly BaseMatchSide[] = ["sportlots", "bsc"];

/** Calls in flight per side. */
export const MAX_IN_FLIGHT_PER_SIDE = 2;
/** Ids per call, by step. Matches the server's bounds (`convex/lib/baseMatchProbe.ts`). */
export const SL_FIRST_PAGE_BATCH = 32;
export const SL_COUNT_BATCH = 8;
export const BSC_BATCH = 4;
/**
 * PR 451 (NEO-487) — BSC calls per wait run key. The server keeps one wait
 * row per call and `marketplaceWaits.forRun` reads at most 50 rows of a key,
 * so a long check moves to a fresh key before the reader would stop seeing
 * new calls.
 */
export const BSC_CALLS_PER_WAIT_KEY = 40;

/** How a set settled by a sign-in stop reads: never a mismatch. */
export const SIGN_IN_JUDGEMENT: BaseJudgement = {
  verdict: "unverifiable",
  reason: BASE_MATCH_COPY.unverifiableSignIn,
};

/** The failure kinds that mean "sign in again" — asking more cannot help. */
const SIGN_IN_KINDS: ReadonlySet<string> = new Set(["signed_out", "no_sign_in"]);

export function byId<T extends { id: string }>(results: readonly T[] | undefined): Map<string, T> {
  const map = new Map<string, T>();
  for (const r of results ?? []) map.set(r.id, r);
  return map;
}

/** Did every id in the batch come back failed for want of a sign-in? */
export function wholeBatchSignedOut(
  ids: readonly string[],
  results: readonly { id: string; status: string; kind?: string }[] | undefined,
): boolean {
  if (ids.length === 0) return false;
  const got = byId(results);
  return ids.every((id) => {
    const r = got.get(id);
    return r !== undefined && r.status === "failed" && SIGN_IN_KINDS.has(r.kind ?? "");
  });
}

// ---------------------------------------------------------------------------
// What each answer settles (the hook's and the server's, one definition)
// ---------------------------------------------------------------------------

/** What a BSC batch's answer settles for each id: a verdict. */
export function settleBscBatch(
  sig: BaseSignature,
  ids: readonly string[],
  results: readonly BscProbeResult[] | undefined,
): Map<string, BaseJudgement> {
  const got = byId(results);
  const out = new Map<string, BaseJudgement>();
  for (const id of ids) {
    const r = got.get(id);
    // `failed` (a paused marketplace answers `refused` as its kind) and `refused` (a chain that
    // cannot scope the id) are both unverifiable, never a mismatch.
    if (!r || r.status !== "ok") out.set(id, judgeAgainstBase(sig, "bsc", { status: "failed" }));
    else {
      out.set(
        id,
        judgeAgainstBase(sig, "bsc", {
          status: "ok",
          first: r.first ?? null,
          // BSC's count is non-variation cards, so a set with none is judged on that count (0);
          // BSC's rows say nothing more.
          count: r.count,
        }),
      );
    }
  }
  return out;
}

/** A SportLots first-page answer settles an id with a verdict, or sends it on to be counted. */
export type SlFirstSettled = { judgement: BaseJudgement } | { count: ObservedCard };

export function settleSlFirstPageBatch(
  sig: BaseSignature,
  ids: readonly string[],
  results: readonly SlFirstPageResult[] | undefined,
): Map<string, SlFirstSettled> {
  const got = byId(results);
  const out = new Map<string, SlFirstSettled>();
  for (const id of ids) {
    const r = got.get(id);
    if (!r || r.status !== "ok") {
      out.set(id, { judgement: judgeAgainstBase(sig, "sportlots", { status: "failed" }) });
      continue;
    }
    const first = r.first ?? null;
    if (!r.pageHadRows) {
      // An empty set: its count is known to be 0 without a walk.
      out.set(id, { judgement: judgeAgainstBase(sig, "sportlots", { status: "ok", first, count: 0 }) });
      continue;
    }
    if (!first) {
      // Rows, but every one a variation: no first card to compare, which `base-match.ts` sets
      // aside as a first-card mismatch.
      out.set(id, {
        judgement: judgeAgainstBase(sig, "sportlots", { status: "ok", first, onlyVariations: true }),
      });
      continue;
    }
    const outcome = judgeFirstCard(sig, first);
    if (needsCount(sig, "sportlots", outcome)) out.set(id, { count: first });
    else out.set(id, { judgement: judgeAgainstBase(sig, "sportlots", { status: "ok", first }) });
  }
  return out;
}

/** A SportLots count answer settles each id; `firsts` is the first card its first-page step read. */
export function settleSlCountBatch(
  sig: BaseSignature,
  ids: readonly string[],
  firsts: ReadonlyMap<string, ObservedCard | null | undefined>,
  results: readonly SlCountResult[] | undefined,
): Map<string, BaseJudgement> {
  const got = byId(results);
  const out = new Map<string, BaseJudgement>();
  for (const id of ids) {
    const r = got.get(id);
    if (!r || r.status !== "ok") out.set(id, judgeAgainstBase(sig, "sportlots", { status: "failed" }));
    else {
      out.set(
        id,
        judgeAgainstBase(sig, "sportlots", { status: "ok", first: firsts.get(id) ?? null, count: r.count }),
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The live line (the dialog's)
// ---------------------------------------------------------------------------

export type AnnounceState = {
  started: boolean;
  quarter: number;
  done: boolean;
  stoppedSaid: Set<BaseMatchSide>;
};

export const freshAnnounce = (): AnnounceState => ({
  started: false,
  quarter: 0,
  done: false,
  stoppedSaid: new Set(),
});

/**
 * The live line's next text, or null when nothing new is to be said. Moves
 * `state` forward; every milestone is said at most once per sitting.
 */
export function nextAnnouncement({
  state,
  startKeys,
  entries,
  inScope,
  stopped,
}: {
  state: AnnounceState;
  startKeys: ReadonlySet<string>;
  entries: ReadonlyMap<string, { status: "queued" | "inflight" | "done"; judgement?: BaseJudgement }>;
  inScope: ReadonlySet<string>;
  stopped: Record<BaseMatchSide, boolean>;
}): string | null {
  const parts: string[] = [];
  for (const side of SIDES) {
    if (stopped[side] && !state.stoppedSaid.has(side)) {
      state.stoppedSaid.add(side);
      parts.push(BASE_MATCH_COPY.liveStopped(side));
    }
  }
  const total = startKeys.size;
  if (total > 0 && !state.done) {
    let accounted = 0;
    let checked = 0;
    let match = 0;
    let mismatch = 0;
    let unverifiable = 0;
    for (const key of startKeys) {
      const e = entries.get(key);
      if (e?.status === "done" && e.judgement) {
        accounted++;
        checked++;
        if (e.judgement.verdict === "match") match++;
        else if (e.judgement.verdict === "mismatch") mismatch++;
        else unverifiable++;
      } else if (!inScope.has(key)) {
        // Left the columns (made a set, attached) before it was checked.
        accounted++;
      }
    }
    const quarter = Math.floor((accounted * 4) / total);
    if (!state.started) {
      state.started = true;
      state.quarter = quarter;
      if (accounted < total) parts.push(BASE_MATCH_COPY.liveStart(total));
    }
    if (accounted >= total) {
      state.done = true;
      // Nothing was actually checked: no closing sentence to say.
      if (checked > 0) {
        parts.push(BASE_MATCH_COPY.liveDone(checked, match, mismatch, unverifiable));
      }
    } else if (quarter > state.quarter) {
      state.quarter = quarter;
      parts.push(BASE_MATCH_COPY.liveQuarter(quarter * 25));
    }
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

// ---------------------------------------------------------------------------
// The server's run: the same queue, all of it, with no one watching (NEO-941)
// ---------------------------------------------------------------------------

/** The three calls a check makes, as the caller binds them (the server: `ctx.runAction`). */
export type BaseMatchProbeCalls = {
  probeBsc: (ids: string[], waitKey: string | undefined) => Promise<BscProbeResult[]>;
  probeSlFirstPage: (ids: string[]) => Promise<SlFirstPageResult[]>;
  probeSlCount: (ids: string[]) => Promise<SlCountResult[]>;
  /** A fresh wait run key for a BSC batch (`mintWaitKey`); absent, the calls carry none. */
  mintWaitKey?: () => string;
};

const chunks = <T>(list: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/**
 * The most wall-clock a whole check may take on the server. The dialog has no such bound (the
 * operator closes it); an action cannot run forever, so the ids it has not reached by then get NO
 * verdict: the dialog shows such a row as still being checked, and "Keep all" leaves it out
 * (`state === "done"`). A side stopped for want of a sign-in is different: the dialog settles
 * everything it had left with the sign-in reason, so those ids do have a verdict.
 */
export const SERVER_CHECK_BUDGET_MS = 5 * 60_000;

/**
 * Check every id in `scope` against the Base `sig`: the hook's queue run to the end. Returns a
 * verdict for every id it reached or settled by a sign-in stop (`checkKey(side, id)`), never throws;
 * an id the budget did not reach has none. Every call is made through `calls`.
 */
export async function runBaseMatchCheck(
  sig: BaseSignature,
  scope: SideIds,
  calls: BaseMatchProbeCalls,
  options: { budgetMs?: number; now?: () => number } = {},
): Promise<Map<string, BaseJudgement>> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? SERVER_CHECK_BUDGET_MS);
  const verdicts = new Map<string, BaseJudgement>();
  const settle = (side: BaseMatchSide, id: string, judgement: BaseJudgement) =>
    void verdicts.set(checkKey(side, id), judgement);

  /** A pool of at most `MAX_IN_FLIGHT_PER_SIDE` workers over a side's batches. */
  const pool = async <T>(batches: T[][], work: (batch: T[]) => Promise<void>, side: BaseMatchSide, stopped: { v: boolean }) => {
    let next = 0;
    const worker = async () => {
      for (;;) {
        const batch = batches[next++];
        if (!batch) return;
        // A side stopped for want of a sign-in, or past the budget, asks no more: the caller
        // settles what is left.
        if (stopped.v || now() >= deadline) return;
        await work(batch);
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT_PER_SIDE, batches.length) }, worker));
    void side;
  };

  const bscSide = async () => {
    const ids = [...new Set(scope.bsc)];
    const stopped = { v: false };
    let waitKey: string | undefined;
    let waitCalls = 0;
    await pool(
      chunks(ids, BSC_BATCH),
      async (batch) => {
        if (calls.mintWaitKey && (waitKey === undefined || waitCalls >= BSC_CALLS_PER_WAIT_KEY)) {
          waitKey = calls.mintWaitKey();
          waitCalls = 0;
        }
        waitCalls++;
        let results: BscProbeResult[] | undefined;
        try {
          results = await calls.probeBsc(batch, waitKey);
        } catch {
          // A call that threw answered for none of its ids: each one is unverifiable.
        }
        // The dialog's `stopSide`: a batch that came back signed out settles with the sign-in reason.
        const signedOut = wholeBatchSignedOut(batch, results);
        for (const [id, judgement] of settleBscBatch(sig, batch, results)) {
          settle("bsc", id, signedOut ? SIGN_IN_JUDGEMENT : judgement);
        }
        if (signedOut) stopped.v = true;
      },
      "bsc",
      stopped,
    );
    // A stopped side settles what it had left; past the budget an id is simply not reached (no verdict).
    if (stopped.v) {
      for (const id of ids) if (!verdicts.has(checkKey("bsc", id))) settle("bsc", id, SIGN_IN_JUDGEMENT);
    }
  };

  const slSide = async () => {
    const ids = [...new Set(scope.sportlots)];
    const stopped = { v: false };
    const firsts = new Map<string, ObservedCard | null | undefined>();
    const toCount: string[] = [];
    await pool(
      chunks(ids, SL_FIRST_PAGE_BATCH),
      async (batch) => {
        let results: SlFirstPageResult[] | undefined;
        try {
          results = await calls.probeSlFirstPage(batch);
        } catch {
          // Unverifiable, below.
        }
        const signedOut = wholeBatchSignedOut(batch, results);
        for (const [id, s] of settleSlFirstPageBatch(sig, batch, results)) {
          if (signedOut) settle("sportlots", id, SIGN_IN_JUDGEMENT);
          else if ("judgement" in s) settle("sportlots", id, s.judgement);
          else {
            firsts.set(id, s.count);
            toCount.push(id);
          }
        }
        if (signedOut) stopped.v = true;
      },
      "sportlots",
      stopped,
    );
    if (!stopped.v) {
      await pool(
        chunks(toCount, SL_COUNT_BATCH),
        async (batch) => {
          let results: SlCountResult[] | undefined;
          try {
            results = await calls.probeSlCount(batch);
          } catch {
            // Unverifiable, below.
          }
          const signedOut = wholeBatchSignedOut(batch, results);
          for (const [id, judgement] of settleSlCountBatch(sig, batch, firsts, results)) {
            settle("sportlots", id, signedOut ? SIGN_IN_JUDGEMENT : judgement);
          }
          if (signedOut) stopped.v = true;
        },
        "sportlots",
        stopped,
      );
    }
    if (stopped.v) {
      for (const id of ids) if (!verdicts.has(checkKey("sportlots", id))) settle("sportlots", id, SIGN_IN_JUDGEMENT);
    }
  };

  await Promise.all([bscSide(), slSide()]);
  return verdicts;
}
