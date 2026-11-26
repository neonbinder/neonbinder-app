import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import type { DemoStore } from "./demo-store";

/**
 * NEO-681 — a fake Convex client for the Set Up wizard demo.
 *
 * The real components (the checklist panel, Group Parallels, the Attributes
 * panel, Tidy Up) read and write through `useQuery`, `useMutation`,
 * `useAction` and `useConvex()`. Under a nested `<ConvexProvider client=…>`
 * they talk to this object instead of a deployment: it implements what
 * convex 1.x's hooks call (`watchQuery`, `query`, `mutation`, `action`) and
 * answers each function BY NAME from an in-memory store.
 *
 * - A query answer is a pure read of the store. `watchQuery` re-runs it
 *   whenever the store notifies, and hands back the previous object when the
 *   answer is equal, so a save redraws only what it changed.
 * - A mutation answer edits the store and returns; the store notifies.
 * - Anything without an answer throws loudly, naming the function, so a
 *   component reaching for something the demo does not serve is seen at once
 *   and never papered over with an empty result.
 *
 * Answers are registered through `answerQuery(ref, fn)` and friends, typed by
 * the real function's args and return, so API drift fails the typecheck.
 */

type AnyFn = (args: never) => unknown;

/** What the hooks read off a watch. */
interface Watch {
  onUpdate: (callback: () => void) => () => void;
  localQueryResult: () => unknown;
  journal: () => undefined;
}

const MUTATION_LATENCY_MS = 120;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

export class DemoClient {
  private readonly queryAnswers = new Map<string, AnyFn>();
  private readonly mutationAnswers = new Map<string, AnyFn>();
  private readonly actionAnswers = new Map<string, AnyFn>();
  private readonly cache = new Map<string, { version: number; value: unknown }>();

  constructor(readonly store: DemoStore) {}

  // ---- registering answers -------------------------------------------------

  answerQuery<F extends FunctionReference<"query">>(
    ref: F,
    fn: (args: FunctionArgs<F>) => FunctionReturnType<F> | Promise<FunctionReturnType<F>>,
  ): this {
    this.queryAnswers.set(getFunctionName(ref), fn as unknown as AnyFn);
    return this;
  }

  answerMutation<F extends FunctionReference<"mutation">>(
    ref: F,
    fn: (args: FunctionArgs<F>) => FunctionReturnType<F> | Promise<FunctionReturnType<F>>,
  ): this {
    this.mutationAnswers.set(getFunctionName(ref), fn as unknown as AnyFn);
    return this;
  }

  answerAction<F extends FunctionReference<"action">>(
    ref: F,
    fn: (args: FunctionArgs<F>) => FunctionReturnType<F> | Promise<FunctionReturnType<F>>,
  ): this {
    this.actionAnswers.set(getFunctionName(ref), fn as unknown as AnyFn);
    return this;
  }

  // ---- what the hooks call -------------------------------------------------

  private run(kind: "query" | "mutation" | "action", ref: FunctionReference<typeof kind>, args: unknown) {
    const name = getFunctionName(ref);
    const book =
      kind === "query" ? this.queryAnswers : kind === "mutation" ? this.mutationAnswers : this.actionAnswers;
    const answer = book.get(name);
    if (!answer) {
      const message = `Set Up demo: no answer for ${kind} ${name}`;
      console.error(message, args);
      throw new Error(message);
    }
    return (answer as (a: unknown) => unknown)(args ?? {});
  }

  watchQuery(ref: FunctionReference<"query">, args?: unknown): Watch {
    const name = getFunctionName(ref);
    const key = `${name}:${JSON.stringify(args ?? {})}`;
    const callbacks = new Set<() => void>();
    let computing = -1;
    // A settled answer: the same object when equal, so a save that changed
    // something else redraws nothing here.
    const settle = (version: number, next: unknown): unknown => {
      const hit = this.cache.get(key);
      const value = hit && JSON.stringify(hit.value) === JSON.stringify(next) ? hit.value : next;
      this.cache.set(key, { version, value });
      return value;
    };
    return {
      onUpdate: (callback) => {
        callbacks.add(callback);
        const off = this.store.subscribe(callback);
        return () => {
          callbacks.delete(callback);
          off();
        };
      },
      localQueryResult: () => {
        const hit = this.cache.get(key);
        if (hit && hit.version === this.store.version) return hit.value;
        const version = this.store.version;
        const next = this.run("query", ref, args);
        if (isThenable(next)) {
          // An answer that has to read first: loading (or the last answer)
          // until it lands, then the watchers are told.
          if (computing !== version) {
            computing = version;
            void next.then((resolved) => {
              settle(version, resolved);
              for (const callback of [...callbacks]) callback();
            });
          }
          return hit?.value;
        }
        return settle(version, next);
      },
      journal: () => undefined,
    };
  }

  async query(ref: FunctionReference<"query">, args?: unknown): Promise<unknown> {
    return this.run("query", ref, args);
  }

  async mutation(ref: FunctionReference<"mutation">, args?: unknown): Promise<unknown> {
    await new Promise((resolve) => setTimeout(resolve, MUTATION_LATENCY_MS));
    const result = await this.run("mutation", ref, args);
    this.store.notify();
    return result;
  }

  async action(ref: FunctionReference<"action">, args?: unknown): Promise<unknown> {
    await new Promise((resolve) => setTimeout(resolve, MUTATION_LATENCY_MS));
    const result = await this.run("action", ref, args);
    this.store.notify();
    return result;
  }

  // Connection state: the demo is always connected.
  connectionState() {
    return {
      hasInflightRequests: false,
      isWebSocketConnected: true,
      timeOfOldestInflightRequest: null,
      hasEverConnected: true,
      connectionCount: 1,
      connectionRetries: 0,
      inflightMutations: 0,
      inflightActions: 0,
    };
  }

  subscribeToConnectionState() {
    return () => {};
  }

  setAuth() {}
  clearAuth() {}
  close() {
    return Promise.resolve();
  }
}
