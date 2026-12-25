/**
 * NEO-973 — the client's half of "warn before a change takes a listing down".
 * Jason: "If something changes about a listing that makes the card no longer
 * listable on a marketplace we should warn the user that it will get taken
 * down and if they say yes then we take the listing down."
 *
 * The rule is the server's (`convex/lib/listingTakeDown`): a gated write is
 * refused `LISTING_COMES_DOWN` and saves nothing. Here: reading that refusal,
 * sending the write again once the collector says yes, the queue of questions
 * waiting for an answer, and the dialog's words. No React, no DOM.
 */
import type { ListingComesDownData } from "../../convex/lib/listingTakeDown";
import { PLATFORM_NAME, type ListingPlatformKey } from "./listing-copy";

export type { ListingComesDownData };

const CODE: ListingComesDownData["code"] = "LISTING_COMES_DOWN";

/** The refusal's data, or null when `error` is anything else. */
export function takeDownDataOf(error: unknown): ListingComesDownData | null {
  const data = (error as { data?: unknown } | null)?.data;
  if (!data || typeof data !== "object") return null;
  return (data as { code?: unknown }).code === CODE ? (data as ListingComesDownData) : null;
}

/** The collector said no: nothing was saved, and nothing is to be said about it. */
export class TakeDownDeclined extends Error {
  constructor() {
    super("Nothing changed.");
    this.name = "TakeDownDeclined";
  }
}

/**
 * The collector said no partway through an action sent in parts: the earlier
 * parts are saved. `words` says how far it got; `undo` takes those back.
 */
export class TakeDownPartly extends TakeDownDeclined {
  constructor(
    readonly words: string,
    readonly undo: () => Promise<void>,
  ) {
    super();
    this.name = "TakeDownPartly";
  }
}

export function isTakeDownDeclined(error: unknown): error is TakeDownDeclined {
  return error instanceof TakeDownDeclined;
}

/** One write's way to the collector. */
export interface TakeDownPrompt {
  /** Put the question up; true for yes. */
  ask: (data: ListingComesDownData) => Promise<boolean>;
  /** The write has answered after at least one yes. */
  landed?: () => void;
}

export type TakeDownArgs = { takeDown?: ListingPlatformKey[] };

/**
 * Sends a gated write, asking as often as the server refuses it. A yes adds
 * the refused platforms to `confirmed` and sends the same args again with
 * `takeDown`; a no throws `TakeDownDeclined`. Pass the same `confirmed` set to
 * every write of one action (a batch sent in parts), so a platform is asked
 * about once.
 *
 * The first send happens before the first await, so a Convex optimistic update
 * is drawn in the same tick the write was asked for.
 */
export async function writeWithTakeDown<A extends TakeDownArgs, R>(
  send: (args: A) => Promise<R>,
  args: A,
  prompt: TakeDownPrompt,
  confirmed: Set<ListingPlatformKey> = new Set(),
  withTakeDown: (args: A, takeDown: ListingPlatformKey[]) => A = (a, takeDown) => ({ ...a, takeDown }),
): Promise<R> {
  let sent = confirmed.size > 0 ? withTakeDown(args, [...confirmed]) : args;
  let asked = false;
  for (;;) {
    try {
      const result = await send(sent);
      if (asked) prompt.landed?.();
      return result;
    } catch (error) {
      const data = takeDownDataOf(error);
      if (!data) {
        if (asked) prompt.landed?.();
        throw error;
      }
      if (!(await prompt.ask(data))) throw new TakeDownDeclined();
      asked = true;
      for (const platform of data.platforms) confirmed.add(platform);
      sent = withTakeDown(args, [...confirmed]);
    }
  }
}

// ── The questions waiting ─────────────────────────────────────────────────

export interface TakeDownQuestion<O> {
  id: number;
  data: ListingComesDownData;
  /** Where the keyboard was when the write was asked for. */
  origin: O;
}

export interface TakeDownQueue<O> {
  /** Resolves true for yes. With no dialog mounted to ask, resolves false. */
  ask: (data: ListingComesDownData, origin: O) => Promise<boolean>;
  answer: (id: number, yes: boolean) => void;
  /** The question on screen, oldest first; null when none waits. */
  current: () => TakeDownQuestion<O> | null;
  subscribe: (listener: () => void) => () => void;
  /** The dialog is mounted; the release answers no to everything still waiting. */
  attach: () => () => void;
}

export function createTakeDownQueue<O>(): TakeDownQueue<O> {
  let waiting: (TakeDownQuestion<O> & { resolve: (yes: boolean) => void })[] = [];
  let lastId = 0;
  let attached = 0;
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());
  return {
    ask(data, origin) {
      if (attached === 0) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        waiting = [...waiting, { id: ++lastId, data, origin, resolve }];
        changed();
      });
    },
    answer(id, yes) {
      const question = waiting.find((q) => q.id === id);
      if (!question) return;
      waiting = waiting.filter((q) => q !== question);
      question.resolve(yes);
      changed();
    },
    current: () => waiting[0] ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    attach() {
      attached += 1;
      return () => {
        attached -= 1;
        if (attached > 0) return;
        const left = waiting;
        waiting = [];
        left.forEach((q) => q.resolve(false));
        changed();
      };
    },
  };
}

// ── Words ─────────────────────────────────────────────────────────────────

function joined(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The dialog's words. The body is the server's own message. "These" when a
 * marketplace loses more than one listing.
 */
export function takeDownWords(data: ListingComesDownData): { title: string; body: string; confirm: string } {
  const many = data.reasons.some((r) => r.count > 1 || r.capped === true);
  const names = joined(data.platforms.map((platform) => PLATFORM_NAME[platform]));
  return {
    title: `Take ${many ? "these" : "this"} off ${names}?`,
    body: data.message,
    confirm: `Yes, take ${many ? "them" : "it"} down`,
  };
}
