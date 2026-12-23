/**
 * NEO-940 — one lap of the Set Up fetch driver: the rules of `useSetUpFetchDriver` (NEO-691, NEO-754,
 * NEO-718, NEO-779), ported to run on the server. Pure of Convex: the bookkeeping (the run's lease and
 * state) and the loopback client are passed in, so the rules are tested without either.
 *
 * Ported, not re-derived:
 *
 *   - The marketplaces' lists are asked for once, and the lines they declare are asked only after that
 *     call has settled, `done` or `failed` (a side that did not answer still has lines worth asking).
 *   - Lines are started in the order the server wrote them, at most `FETCH_LINES_IN_FLIGHT` at once,
 *     and SportLots lines one at a time (no server rate gate, as BSC's `bscCallGate` is). A line that
 *     finishes frees its place for the next. A request that is out for a line (this driver's own, or one
 *     a per-row Retry started, which reads `fetching`) takes a place; the limit is on what the driver
 *     starts by itself, so a Retry is never blocked.
 *   - A `fetchLine` that THROWS is a line the server never answered: it is stored `failed` with kind
 *     `unanswered` and is not asked again by itself. An arrival (`start`) forgets which lines threw.
 *     Known difference from the tab: a call that throws while the line reads `fetching` leaves it
 *     `fetching` until that attempt settles or goes stale, because only a `waiting` line can be marked.
 *   - Retry all asks every failed line again, one request at a time, without waiting for the lists.
 *
 * Nothing here names a user or a session; the caller holds the loopback client for the run's actor.
 */

import type { Id } from "../../_generated/dataModel";
import type { ExecutorClient } from "../executorClient";
import {
  FETCH_DRAIN_MS,
  FETCH_LAP_MS,
  FETCH_LINES_IN_FLIGHT,
  FETCH_POLL_MS,
  FETCH_REREAD_MS,
} from "../setUpFetchRun";

type CacheId = Id<"marketplaceFetchCache">;
type SetId = Id<"selectorOptions">;

/** What a tick reads off the run, or why this driver must stop. */
export type DriverTick =
  | { ok: false; reason: "superseded" | "paused" | "noActor" | "gone" }
  | {
      ok: true;
      setId: SetId;
      listsState: "running" | "done" | "failed";
      asks: number;
      retrying: boolean;
    };

/** The run-row side of the driver: each call is one internal mutation, gated on the driver's generation. */
export type DriverBookkeeping = {
  /** Renews the lease and reads the run. */
  tick(): Promise<DriverTick>;
  /** The lists ask `ask` answered (`ok`) or did not. */
  listsSettled(ask: number, ok: boolean): Promise<void>;
  /** A `fetchLine` call threw: a `waiting` line becomes `failed`, `unanswered`. */
  markUnanswered(cacheId: CacheId): Promise<void>;
  /** The Retry all lane has been through its lines. */
  retryDone(): Promise<void>;
  /** Nothing left: clears the lease unless a request came in since the last tick. */
  finish(): Promise<{ done: boolean }>;
};

export type DriverClient = Pick<ExecutorClient, "fetchOptions" | "fetchLine" | "fetchStatus">;

export type DriverDeps = {
  client: DriverClient;
  bk: DriverBookkeeping;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Did this error come from `requireAdmin` refusing the actor? (It may ask Clerk, so it may be async.) */
  isRefusal: (error: unknown) => boolean | Promise<boolean>;
};

/**
 * How the lap ended: `done` (nothing left, the lease is cleared), `lap` (its time is up: reschedule),
 * `superseded` (another driver holds the run), `stopped` (kill switch, no actor, run gone) or
 * `refused` (the actor may no longer act).
 */
export type LapEnd = "done" | "lap" | "superseded" | "stopped" | "refused";

export async function runFetchLap(deps: DriverDeps): Promise<LapEnd> {
  const { client, bk, now, sleep, isRefusal } = deps;
  const startedAt = now();
  /** Everything out: lines, lists calls and the retry lane. */
  const pending = new Set<Promise<void>>();
  /** The lines out, by the driver's own call. */
  const inFlight = new Set<CacheId>();
  /** Lines whose mark failed: not asked again this lap (they still read `waiting`). */
  const skip = new Set<CacheId>();
  let refused = false;
  let lane = false;
  let dirty = true;
  let lastRead = Number.NEGATIVE_INFINITY;
  let lastAskStarted: number | null = null;
  let seen = "";

  const track = (work: () => Promise<void>): Promise<void> => {
    const p: Promise<void> = work().finally(() => {
      pending.delete(p);
      dirty = true;
    });
    pending.add(p);
    return p;
  };

  const runLine = (setId: SetId, cacheId: CacheId): Promise<void> => {
    inFlight.add(cacheId);
    return track(async () => {
      try {
        await client.fetchLine({ setId, cacheId });
      } catch (error) {
        if (await isRefusal(error)) refused = true;
        try {
          await bk.markUnanswered(cacheId);
        } catch {
          skip.add(cacheId);
        }
      } finally {
        inFlight.delete(cacheId);
      }
    });
  };

  const askLists = (setId: SetId, ask: number): void => {
    void track(async () => {
      let ok = true;
      try {
        await client.fetchOptions({ setId });
      } catch (error) {
        ok = false;
        if (await isRefusal(error)) refused = true;
      }
      try {
        await bk.listsSettled(ask, ok);
      } catch {
        // The next tick reads the run again.
      }
    });
  };

  /** Retry all: every failed checklist line again, one request at a time. */
  const startLane = (setId: SetId): void => {
    lane = true;
    void track(async () => {
      try {
        const status = await client.fetchStatus({ setId });
        const failed = status.lines
          .filter((line) => line.kind === "checklist" && line.status === "failed")
          .map((line) => line.cacheId);
        for (const cacheId of failed) await runLine(setId, cacheId);
      } catch (error) {
        if (await isRefusal(error)) refused = true;
      }
      try {
        await bk.retryDone();
      } catch {
        // The flag stays; the next lap runs the lane again over what is still failed.
      }
      lane = false;
    });
  };

  const drain = async (): Promise<void> => {
    const until = now() + FETCH_DRAIN_MS;
    while (pending.size > 0 && now() < until) {
      await Promise.race([...pending, sleep(Math.min(FETCH_POLL_MS, Math.max(1, until - now())))]);
      try {
        await bk.tick();
      } catch {
        // Only a renewal.
      }
    }
  };

  for (;;) {
    const tick = await bk.tick();
    if (!tick.ok) {
      await drain();
      return tick.reason === "superseded" ? "superseded" : "stopped";
    }
    if (refused) {
      await drain();
      return "refused";
    }
    const { setId } = tick;
    const pastLap = now() - startedAt >= FETCH_LAP_MS;
    if (lastAskStarted === null) lastAskStarted = tick.listsState === "running" ? -1 : tick.asks;
    const signature = `${tick.asks}|${tick.listsState}|${tick.retrying}`;
    if (signature !== seen) {
      seen = signature;
      dirty = true;
      skip.clear();
    }

    let started = false;
    if (!pastLap) {
      // A lists ask newer than any this lap started: ask (a second one while one is out runs at once,
      // as the tab's `askAgain` did).
      if (tick.asks > lastAskStarted) {
        lastAskStarted = tick.asks;
        askLists(setId, tick.asks);
        started = true;
      }
      if (tick.retrying && !lane) {
        startLane(setId);
        started = true;
      }
      // The lines the lists declared, only once the lists call has settled.
      if (
        tick.listsState !== "running" &&
        inFlight.size < FETCH_LINES_IN_FLIGHT &&
        (dirty || now() - lastRead >= FETCH_REREAD_MS)
      ) {
        dirty = false;
        lastRead = now();
        const status = await client.fetchStatus({ setId });
        const lines = status.lines.filter((line) => line.kind === "checklist");
        // A place is taken by a request this driver has out, or one that reads `fetching` (a per-row Retry).
        const occupied = new Set<CacheId>(inFlight);
        for (const line of lines) if (line.status === "fetching") occupied.add(line.cacheId);
        let left = FETCH_LINES_IN_FLIGHT - occupied.size;
        let sportlotsBusy = lines.some((line) => line.side === "sportlots" && occupied.has(line.cacheId));
        for (const line of lines) {
          if (left <= 0) break;
          if (line.status !== "waiting" || inFlight.has(line.cacheId) || skip.has(line.cacheId)) continue;
          if (line.side === "sportlots") {
            if (sportlotsBusy) continue;
            sportlotsBusy = true;
          }
          left -= 1;
          void runLine(setId, line.cacheId);
          started = true;
        }
      }
    }

    if (pastLap) {
      await drain();
      return "lap";
    }
    if (pending.size === 0 && !started) {
      const fin = await bk.finish();
      if (fin.done) return "done";
      await sleep(FETCH_POLL_MS);
    } else if (pending.size > 0) {
      await Promise.race([...pending, sleep(FETCH_POLL_MS)]);
    }
  }
}
