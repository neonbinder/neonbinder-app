import { useCallback, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { usePaginatedQuery, useQuery } from "convex/react";
import NeonButton from "@/components/modules/NeonButton";
import { RunGlyph } from "@/components/modules/RunLedger";
import { Input } from "@/components/primitives/Input";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { FOCUS } from "../../prototypes/p1/ui";
import {
  isCommonPriceInUseRefusal,
  useCollectionActions,
  useSuggestedPrices,
  writeErrorMessage,
  type SuggestedPrice,
} from "../data/store";
import type { Undo } from "../data/types";
import { CommonPriceChoices, parsePrice } from "../inventory/CommonPrice";
import { PriceCaveat } from "../inventory/SalesSeen";
import {
  COMMON_PRICES_ATTR,
  PRICE_FIELD_ATTR,
  PRICE_ROW_ATTR,
  PRICE_UNSENT_ATTR,
  SHOW_PRICE_ROW_EVENT,
} from "./goToCommonPrices";
import { startWrite, usePageApi } from "../pageApi";
import { checklistName, compareChecklists, distinctName, LoadBoundary, useAllPages, type ChecklistName } from "./WidePickChecklist";

/** Match rows asked for a page at a time. */
export const PRICE_PAGE = 100;

/** Checklists shown while the list is collapsed. */
export const PRICES_SHOWN = 3;

const NOT_A_PRICE = "That isn't a price. Try 0.25 or 1.50.";

/** One checklist the run prices. */
export interface PriceLine {
  variantId: Id<"selectorOptions">;
  name: ChecklistName;
  /** Its unsaved cards in this run; 0 says nothing. */
  cards: number;
  priceCents: number | null;
}

/**
 * A row being written, or why it wasn't. `message` null: the reason is shared,
 * said under the list. `refused`: the box's text that didn't save. `kept`: a
 * refused clear, which puts the saved price back in the box (unless something
 * newer was typed there meanwhile), so nothing is marked wrong.
 */
type RowState =
  | { kind: "waiting" }
  | { kind: "saving" }
  | { kind: "failed"; message: string | null; refused: string; kept?: true };

interface Shared {
  reason: string;
  variantIds: string[];
}

const dollarsOf = (cents: number | null) => (cents === null ? null : cents / 100);
const fixed = (dollars: number | null) => (dollars === null ? "" : dollars.toFixed(2));

/** One checklist (a single-checklist box run or pick), or a wide run's. */
type Props =
  | { variantId: string; cards?: number; describedBy?: string; runId?: undefined }
  | { runId: Id<"intakeRuns">; variantId?: undefined };

/**
 * NEO-1098 — "Common Prices": a part of the run's bar, one line for each
 * checklist a box run puts cards from, priced or not. A line is the checklist,
 * its common price in a box, the quick prices and the suggested one. A press
 * sets it; so does Enter or leaving the box; Escape puts the saved price back.
 * Enter on a blank clears it, unless the server refuses (cards of it are still
 * in a box): said on the line, with the old price back. Leaving the box blank
 * keeps the price. A bad price is refused
 * there too. Writes go one at a time, each through the status line with Undo.
 *
 * NEO-939 — a wide run lists every checklist its unsaved matched cards fall
 * in. Collapsed it shows three, those with no price first, plus any written
 * or failed from here, and "Show N more". "Use $X for all of these" puts the
 * price last typed on every checklist still without one, shown or not.
 *
 * Rows arrive live, so they hold their places while the keyboard is in the
 * list, and the row it is in stays even when its cards are all saved.
 * Renders nothing while it reads, and with no checklist to list.
 */
export default function CommonPrices(props: Props) {
  return (
    <LoadBoundary
      key={props.runId ?? props.variantId}
      className="w-full border-t border-rule pt-3"
      message="Couldn't check your common prices."
      retryLabel="Try again to check your common prices"
    >
      {props.runId !== undefined ? (
        <RunPrices runId={props.runId} />
      ) : (
        <ChecklistPrice variantId={props.variantId} cards={props.cards} describedBy={props.describedBy} />
      )}
    </LoadBoundary>
  );
}

function RunPrices({ runId }: { runId: Id<"intakeRuns"> }) {
  const pages = usePaginatedQuery(api.intakeChecklistPanel.runCommonPrices, { runId }, { initialNumItems: PRICE_PAGE });
  const loaded = useAllPages(pages, PRICE_PAGE);
  const lines = useMemo(() => {
    const byVariant = new Map<string, PriceLine>();
    for (const row of pages.results) {
      const line = byVariant.get(row.variantId);
      if (line) line.cards += row.cards;
      else {
        const { variantId, cards, priceCents } = row;
        byVariant.set(variantId, { variantId, name: checklistName(row), cards, priceCents });
      }
    }
    return [...byVariant.values()];
  }, [pages.results]);
  return loaded ? <PriceList lines={lines} /> : null;
}

function ChecklistPrice({
  variantId,
  cards = 0,
  describedBy,
}: {
  variantId: string;
  cards?: number;
  describedBy?: string;
}) {
  const row = useQuery(api.intakeChecklistPanel.checklistCommonPrice, { variantId });
  const lines = useMemo(
    () => (row ? [{ variantId: row.variantId, name: checklistName(row), cards, priceCents: row.priceCents }] : []),
    [row, cards],
  );
  return row ? <PriceList lines={lines} describedBy={describedBy} /> : null;
}

/**
 * The list over lines already read: what the signed-in reads above hand it, and
 * the public demo's own (`AddCardsTab.tsx`).
 */
export function PriceList({ lines, describedBy }: { lines: readonly PriceLine[]; describedBy?: string }) {
  const page = usePageApi();
  const writes = useCollectionActions();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [states, setStates] = useState<Record<string, RowState>>({});
  /** The box text of each row's write still on its way. */
  const [sending, setSending] = useState<Record<string, string>>({});
  const [shared, setShared] = useState<Shared[]>([]);
  /** Rows written from here: shown collapsed or not, and kept while they save or fail. */
  const [sent, setSent] = useState<Record<string, PriceLine>>({});
  /** The row the keyboard is in, kept while it is there. */
  const [focused, setFocused] = useState<PriceLine | null>(null);
  const [expanded, setExpanded] = useState(false);
  /** The rows' order and the collapsed three, held so nothing moves under the keyboard. */
  const [order, setOrder] = useState<readonly string[]>([]);
  const [slots, setSlots] = useState<readonly string[]>([]);
  /** The price box last typed in, which "for all of these" goes by. */
  const [typed, setTyped] = useState<string | null>(null);
  /**
   * Each row's latest queued write, and the queue itself. A write is told from
   * a later one by the object, never by its price: two can set the same.
   */
  const pending = useRef(new Map<string, { price: number | null }>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const listId = useId();
  const headingId = useId();
  const sharedId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const byId = new Map<string, PriceLine>(lines.map((line) => [line.variantId, line]));
  // Gone from the read, but still in use here.
  for (const line of Object.values(sent)) {
    if (states[line.variantId] && !byId.has(line.variantId)) byId.set(line.variantId, line);
  }
  if (focused && !byId.has(focused.variantId)) byId.set(focused.variantId, sent[focused.variantId] ?? focused);

  const sorted = [...byId.values()]
    .sort((a, b) => Number(a.priceCents !== null) - Number(b.priceCents !== null) || compareChecklists(a.name, b.name))
    .map((line): string => line.variantId);
  const ids = focused
    ? [...order.filter((id) => byId.has(id)), ...sorted.filter((id) => !order.includes(id))]
    : sorted;
  if (ids.join() !== order.join()) setOrder(ids);

  const unpricedIds = ids.filter((id) => byId.get(id)!.priceCents === null);
  const held = slots.filter((id) => unpricedIds.includes(id));
  const three = [
    ...held,
    ...unpricedIds.filter((id) => !held.includes(id)),
    ...ids.filter((id) => !unpricedIds.includes(id)),
  ].slice(0, PRICES_SHOWN);
  if (three.join() !== slots.join()) setSlots(three);

  const rows = ids.map((id) => byId.get(id)!);
  const names = rows.map((line) => line.name);
  // Every listed checklist's suggestion in one read.
  const suggestions = useSuggestedPrices(rows.map((line) => line.variantId));

  // "Show N more" or "for all of these" leaving with the keyboard on it: the heading.
  const leavingRef = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return undefined;
    return () => {
      if (el === document.activeElement) headingRef.current?.focus();
    };
  }, []);

  if (rows.length === 0) return null;

  const staysShown = ({ variantId }: PriceLine) =>
    three.includes(variantId) || variantId in sent || focused?.variantId === variantId;
  const hidden = rows.filter((line) => !staysShown(line)).length;
  const shown = expanded ? rows : rows.filter(staysShown);
  const suggesting = shown.some((line) => suggestions.get(line.variantId)?.offer !== undefined);

  // `goToCommonPrices` asking for a checklist behind "Show N more": drawn before it looks for the box.
  const showAsked = (el: HTMLElement | null) => {
    if (!el) return undefined;
    const show = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (rows.some((line) => line.variantId === id) && !shown.some((line) => line.variantId === id)) {
        flushSync(() => setExpanded(true));
      }
    };
    el.addEventListener(SHOW_PRICE_ROW_EVENT, show);
    return () => el.removeEventListener(SHOW_PRICE_ROW_EVENT, show);
  };

  const setRow = (variantId: string, state: RowState | null) =>
    setStates((now) => {
      const next = { ...now };
      if (state) next[variantId] = state;
      else delete next[variantId];
      return next;
    });
  const dropDraft = (variantId: string, only?: string) =>
    setDrafts((now) => {
      if (only !== undefined && now[variantId] !== only) return now;
      const next = { ...now };
      delete next[variantId];
      return next;
    });
  const settled = (variantId: string) =>
    setSending((now) => {
      const next = { ...now };
      delete next[variantId];
      return next;
    });
  /** A write starting or landing: a row marked meanwhile, for newer text, keeps its mark. */
  const progressRow = (variantId: string, state: RowState | null) =>
    setStates((now) => {
      if (now[variantId]?.kind === "failed") return now;
      const next = { ...now };
      if (state) next[variantId] = state;
      else delete next[variantId];
      return next;
    });

  /** One price to each target in turn, after anything already queued; a refusal is said on its row and the rest go on. */
  const save = (targets: readonly PriceLine[], price: number | null, all: boolean) => {
    if (targets.length === 0) return;
    const text = fixed(price);
    const ids = new Set<string>(targets.map((t) => t.variantId));
    const write = { price };
    for (const id of ids) pending.current.set(id, write);
    const texts = Object.fromEntries([...ids].map((id) => [id, text]));
    setDrafts((now) => ({ ...now, ...texts }));
    setSending((now) => ({ ...now, ...texts }));
    setSent((now) => ({ ...now, ...Object.fromEntries(targets.map((t) => [t.variantId, t])) }));
    setStates((now) => ({ ...now, ...Object.fromEntries([...ids].map((id) => [id, { kind: "waiting" } as const])) }));
    // Only what is being sent again leaves a shared reason; the rest still didn't save.
    setShared((now) =>
      now
        .map((one) => ({ ...one, variantIds: one.variantIds.filter((id) => !ids.has(id)) }))
        .filter((one) => one.variantIds.length > 0),
    );

    queue.current = queue.current.then(async () => {
      const ticket = startWrite(page);
      const undos: Undo[] = [];
      let landed = "";
      /** The server's reasons, each with the checklists it refused. */
      const reasons = new Map<string, string[]>();
      for (const line of targets) {
        const id = line.variantId;
        // A later write of this row owns what the row shows.
        const latest = () => pending.current.get(id) === write;
        progressRow(id, { kind: "saving" });
        try {
          const { undo } = await writes.setCommonPrice(id, price);
          undos.push(undo);
          landed = distinctName(line.name, names);
          setSent((now) => ({ ...now, [id]: { ...line, priceCents: price === null ? null : Math.round(price * 100) } }));
          if (latest()) {
            pending.current.delete(id);
            settled(id);
            dropDraft(id, text);
            progressRow(id, null);
          }
        } catch (error) {
          // A later write of this row is on its way: it says how that one goes.
          if (!latest()) continue;
          pending.current.delete(id);
          settled(id);
          const reason = writeErrorMessage(error);
          if (isCommonPriceInUseRefusal(error)) {
            // Cards of it are boxed: the old price goes back, with the server's words.
            dropDraft(id, text);
            setRow(id, { kind: "failed", message: reason, refused: text, kept: true });
          } else {
            reasons.set(reason, [...(reasons.get(reason) ?? []), id]);
            setRow(id, { kind: "failed", message: null, refused: text });
          }
        }
      }

      // A reason of its own goes on its row; one that several share is said once.
      // A row typed in or restored since its refusal isn't marked again.
      const sayOnRow = (variantId: string, message: string) =>
        setStates((now) => {
          const state = now[variantId];
          if (state?.kind !== "failed" || state.message !== null) return now;
          return { ...now, [variantId]: { ...state, message } };
        });
      setShared((now) => {
        const together = new Map(now.map((one) => [one.reason, one.variantIds]));
        for (const [reason, refusedIds] of reasons) {
          // A row sent again since is that write's to report.
          const variantIds = refusedIds.filter((id) => !pending.current.has(id));
          if (variantIds.length === 0) continue;
          const already = together.get(reason);
          if (!already && variantIds.length === 1) sayOnRow(variantIds[0], `Didn't save: ${reason}`);
          else together.set(reason, [...(already ?? []), ...variantIds]);
        }
        return [...together].map(([reason, variantIds]) => ({ reason, variantIds }));
      });

      const saved = undos.length;
      if (saved === 0) {
        // Each row says why itself.
        ticket.refusedElsewhere();
        return;
      }
      const failed = targets.length - saved;
      const words = all
        ? `Common price is $${text} on ${saved} ${saved === 1 ? "checklist" : "checklists"}` +
          (failed > 0 ? `. ${failed} didn't save.` : "")
        : price === null
          ? `Cleared the common price for ${landed}`
          : `Common price for ${landed} is $${text}`;
      ticket.done(words, async () => {
        const results = await Promise.allSettled(undos.map((undo) => undo()));
        const refused = results.find((result) => result.status === "rejected");
        if (refused) throw refused.reason;
      });
    });
  };

  /** A price chosen for one row, by a press or from its box. */
  const choose = (line: PriceLine, price: number | null) => {
    const id = line.variantId;
    const queued = pending.current.get(id);
    const current = queued ? queued.price : dollarsOf(line.priceCents);
    if (price === current) {
      if (queued) {
        // Already on its way: the box holds it as queued, however it was retyped.
        setDrafts((now) => ({ ...now, [id]: fixed(queued.price) }));
        if (states[id]?.kind === "failed") setRow(id, null);
      } else {
        dropDraft(id);
        setRow(id, null);
      }
      return;
    }
    save([line], price, false);
  };
  const commitDraft = (line: PriceLine) => {
    const draft = drafts[line.variantId];
    if (draft === undefined) return;
    const price = parsePrice(draft);
    if (price === "invalid") {
      setRow(line.variantId, { kind: "failed", message: NOT_A_PRICE, refused: draft });
      return;
    }
    choose(line, price);
  };
  /** A box left blank, or with a lone "$", keeps the saved price or the one on its way: only Enter clears. */
  const leaveBox = (line: PriceLine) => {
    const id = line.variantId;
    const draft = drafts[id];
    if (draft === undefined || parsePrice(draft) !== null) return commitDraft(line);
    const queued = pending.current.get(id);
    if (queued) setDrafts((now) => ({ ...now, [id]: fixed(queued.price) }));
    else dropDraft(id);
    if (typed === id) setTyped(null);
  };

  // "Use $X for all of these": the price last typed, onto every checklist still without one.
  const inFlight = (id: string) => states[id]?.kind === "waiting" || states[id]?.kind === "saving";
  const open = rows.filter((line) => line.priceCents === null && !inFlight(line.variantId));
  const from = typed === null ? undefined : byId.get(typed);
  const typedPrice = from ? parsePrice(drafts[from.variantId] ?? fixed(dollarsOf(from.priceCents))) : null;
  const applyAll = from && open.length > 1 && typeof typedPrice === "number" ? typedPrice : null;

  /** The shared reasons still standing, each with the rows that still say they failed for it. */
  const standing = shared
    .map(({ reason, variantIds }) => ({
      reason,
      variantIds: variantIds.filter((id) => {
        const state = states[id];
        return state?.kind === "failed" && state.message === null && byId.has(id);
      }),
    }))
    .filter(({ variantIds }) => variantIds.length > 0);

  return (
    // A part of the run's bar, not a card of its own.
    <section
      ref={showAsked}
      {...{ [COMMON_PRICES_ATTR]: "" }}
      aria-labelledby={headingId}
      className="w-full space-y-2 border-t border-rule pt-3 text-ink"
    >
      <h3 id={headingId} ref={headingRef} tabIndex={-1} className="m-0 rounded-sm text-xs font-semibold text-ink-2 focus-outline">
        Common Prices
      </h3>
      {/* On a wide screen the rows share one set of columns: checklist, box, the prices, the suggestion. */}
      <ul
        id={listId}
        // The row in use is let go only when the keyboard leaves the list: a
        // move from row to row passes through here, and so does the window
        // losing focus, with the keyboard still in its box.
        onBlur={(e) => {
          const list = e.currentTarget;
          if (!list.contains(e.relatedTarget) && !list.contains(document.activeElement)) setFocused(null);
        }}
        className="m-0 list-none divide-y divide-rule p-0 lg:grid lg:grid-cols-[minmax(0,1fr)_6rem_repeat(6,minmax(3.25rem,auto))_auto] lg:gap-x-1.5"
      >
        {shown.map((line) => {
          const id = line.variantId;
          const state = states[id];
          const sharedAt = standing.findIndex((one) => one.variantIds.includes(id));
          return (
            <PriceRow
              key={id}
              line={line}
              name={distinctName(line.name, names)}
              state={state}
              sharedErrorId={sharedAt < 0 ? undefined : `${sharedId}-${sharedAt}`}
              describedBy={line.priceCents === null ? describedBy : undefined}
              suggestion={suggestions.get(id)}
              value={drafts[id] ?? fixed(dollarsOf(line.priceCents))}
              drafted={drafts[id] !== undefined}
              unsent={drafts[id] !== undefined && drafts[id] !== sending[id]}
              onFocus={() => setFocused(line)}
              onType={(text) => {
                setDrafts((now) => ({ ...now, [id]: text }));
                setTyped(id);
                if (state?.kind === "failed") setRow(id, null);
              }}
              // A refused draft waits for Enter or a change: leaving the box doesn't send it
              // again. One typed since (while that write was on its way) is saved as any other.
              onBlur={() => {
                if (state?.kind !== "failed" || drafts[id] !== state.refused) leaveBox(line);
              }}
              onEnter={() => commitDraft(line)}
              onEscape={() => {
                const queued = pending.current.get(id);
                if (queued) {
                  // The write will still land: the box keeps its price, and only other typing is put back.
                  if (drafts[id] === undefined || parsePrice(drafts[id]) === queued.price) return false;
                  setDrafts((now) => ({ ...now, [id]: fixed(queued.price) }));
                  if (state?.kind === "failed") setRow(id, null);
                } else {
                  if (drafts[id] === undefined && state?.kind !== "failed") return false;
                  dropDraft(id);
                  setRow(id, null);
                }
                if (typed === id) setTyped(null);
                return true;
              }}
              onPick={(dollars) => {
                if (typed === id) setTyped(null);
                choose(line, dollars);
              }}
            />
          );
        })}
      </ul>
      {standing.map((one, i) => (
        <p key={one.reason} id={`${sharedId}-${i}`} role="alert" className="text-sm text-notice-danger-ink wrap-anywhere">
          {`Didn't save ${one.variantIds.length} ${one.variantIds.length === 1 ? "price" : "prices"}: ${one.reason}`}
        </p>
      ))}
      {suggesting && <PriceCaveat place="suggestion" />}
      {(applyAll !== null || hidden > 0 || (expanded && rows.some((line) => !staysShown(line)))) && (
        <div className="flex flex-wrap gap-2">
          {applyAll !== null && from && (
            <NeonButton
              ref={leavingRef}
              type="button"
              size="1"
              variant="secondary"
              outline
              aria-label={`Use $${applyAll.toFixed(2)} for all of these, from ${distinctName(from.name, names)}`}
              // The box keeps the keyboard, so its price isn't sent on its own first.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => save(open, applyAll, true)}
              className={`${FOCUS} max-sm:min-h-11`}
            >
              Use ${applyAll.toFixed(2)} for all of these
            </NeonButton>
          )}
          {hidden > 0 && (
            <NeonButton
              ref={leavingRef}
              type="button"
              size="1"
              variant="secondary"
              outline
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded(!expanded)}
              className={`${FOCUS} max-sm:min-h-11`}
            >
              {expanded ? "Show fewer" : `Show ${hidden} more`}
            </NeonButton>
          )}
        </div>
      )}
    </section>
  );
}

function PriceRow({
  line,
  name,
  state,
  sharedErrorId,
  describedBy,
  suggestion,
  value,
  drafted,
  unsent,
  onFocus,
  onType,
  onBlur,
  onEnter,
  onEscape,
  onPick,
}: {
  line: PriceLine;
  name: string;
  state: RowState | undefined;
  /** The shared reason's line, when this row's failure is said there. */
  sharedErrorId: string | undefined;
  /** Why a price is asked for, when a note above says it. */
  describedBy: string | undefined;
  suggestion: SuggestedPrice | undefined;
  value: string;
  /** False while the box shows the saved price, which is never marked wrong. */
  drafted: boolean;
  /** The box's text is neither saved nor on its way. */
  unsent: boolean;
  onFocus: () => void;
  onType: (text: string) => void;
  onBlur: () => void;
  onEnter: () => void;
  /** Put the saved price back; false when there was nothing to put back. */
  onEscape: () => boolean;
  onPick: (dollars: number) => void;
}) {
  const errorId = useId();
  const field = useRef<HTMLInputElement>(null);
  const failed = state?.kind === "failed";
  const own = failed ? state.message : null;
  const invalid = failed && !state.kept && drafted;
  const progress = state?.kind === "waiting" ? "Waiting to save" : state?.kind === "saving" ? "Saving…" : null;
  const where = [line.name.where, line.cards > 0 ? `${line.cards} ${line.cards === 1 ? "card" : "cards"} in this run` : ""]
    .filter(Boolean)
    .join(" · ");
  // A press while the box has the keyboard is the answer: the box mustn't send its draft first.
  const holdField = (e: MouseEvent) => {
    if (document.activeElement === field.current && (e.target as HTMLElement).closest("button")) e.preventDefault();
  };

  return (
    // The checklist beside its controls on a wide screen, above them on a narrower one.
    <li
      {...{ [PRICE_ROW_ATTR]: line.variantId }}
      onFocus={onFocus}
      onMouseDown={holdField}
      className="flex flex-col gap-2 py-2 first:pt-0 last:pb-0 lg:col-span-full lg:grid lg:grid-cols-subgrid lg:items-center lg:gap-y-1"
    >
      <div className="min-w-0 wrap-anywhere lg:pr-3">
        <h4 className="m-0 text-sm font-medium text-ink">{line.name.title}</h4>
        {where && <p className="m-0 text-xs text-ink-3">{where}</p>}
        {progress && (
          <p className="m-0 flex items-start gap-1.5 text-xs text-ink-2">
            <RunGlyph kind={state?.kind === "saving" ? "building" : "waiting"} />
            {progress}
          </p>
        )}
      </div>
      <div className="grid grid-cols-4 items-center gap-1.5 sm:grid-cols-8 lg:contents">
        <div className="relative min-w-0">
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-sm text-ink-3">
            $
          </span>
          <Input
            bare
            ref={field}
            {...{ [PRICE_FIELD_ATTR]: line.variantId }}
            {...{ [PRICE_UNSENT_ATTR]: unsent ? "" : undefined }}
            aria-label={`Common price for ${name}`}
            type="text"
            inputMode="decimal"
            value={value}
            onChange={(e) => onType(e.target.value)}
            onBlur={(e) => {
              // The window losing focus blurs the box with the keyboard still in it: nothing is finished.
              if (document.activeElement !== e.currentTarget) onBlur();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onEnter();
              } else if (e.key === "Escape" && onEscape()) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            autoComplete="off"
            aria-invalid={invalid || undefined}
            aria-describedby={own !== null ? errorId : failed ? sharedErrorId : describedBy}
            className={`h-8 w-full rounded-md border bg-field py-1 pl-5 pr-2 text-right text-sm tabular-nums text-ink max-sm:h-11 ${
              invalid ? "border-notice-danger-ink" : "border-field-rule"
            } ${FOCUS}`}
          />
        </div>
        <CommonPriceChoices
          title={name}
          price={dollarsOf(line.priceCents)}
          onPick={onPick}
          disabled={progress !== null}
          suggestedCents={suggestion?.suggestedCents}
          offer={suggestion?.offer}
          groupClassName="contents"
          buttonClassName="w-full min-w-0 px-2"
          caveat={false}
        />
      </div>
      {own !== null && (
        <p id={errorId} role="alert" className="m-0 text-sm text-notice-danger-ink wrap-anywhere lg:col-span-full">
          {own}
        </p>
      )}
    </li>
  );
}
