import { useCallback, useId, useMemo, useRef, useState } from "react";
import { usePaginatedQuery } from "convex/react";
import NeonButton from "@/components/modules/NeonButton";
import { RunGlyph, type RunLineKind } from "@/components/modules/RunLedger";
import { Input } from "@/components/primitives/Input";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { FOCUS } from "../../prototypes/p1/ui";
import { useCollectionActions, useSuggestedPrices, writeErrorMessage, type SuggestedPrice } from "../data/store";
import type { Undo } from "../data/types";
import { CommonPriceChoices, parsePrice } from "../inventory/CommonPrice";
import { PriceCaveat } from "../inventory/SalesSeen";
import { PRICE_FIELD_ATTR, PRICES_NEEDED_ATTR } from "./goToPrices";
import { startWrite, usePageApi } from "../pageApi";
import { checklistName, compareChecklists, distinctName, LoadBoundary, useAllPages, type ChecklistName } from "./WidePickChecklist";

/** Match rows asked for a page at a time. */
export const PRICE_PAGE = 100;

/** NEO-1098 — checklists still needing a price that show before "Show N more": the list sits above the lanes. */
export const PRICES_SHOWN = 3;

const NOT_A_PRICE = "That isn't a price. Try 0.25 or 1.50.";

/** A checklist of the run with no common price. */
interface Needed {
  variantId: Id<"selectorOptions">;
  name: ChecklistName;
  /** The run's unsaved cards from it, all pages together. */
  cards: number;
}

/** Where one checklist's write has got to. Absent: nothing under way and nothing to say. */
type RowState =
  | { kind: "waiting" | "saving" }
  /** `message` is `null` where the reason is said once for several rows (`Shared`). */
  | { kind: "failed"; message: string | null };

/** One reason several checklists didn't save, said once. */
interface Shared {
  reason: string;
  variantIds: string[];
}

/** A checklist a price was sent for from here; `price` once it landed. */
interface Sent {
  entry: Needed;
  price?: number;
}

/**
 * NEO-939 — "Prices needed": a part of the run's bar (NEO-1098), the
 * checklists this box run has cards for that have no common price, which a
 * card needs before it goes in a box. One field each, the quick prices, and
 * "Use this price for all of these", which writes `commonPrices.set` once per
 * checklist. Nothing is written until the
 * collector saves; one that fails stays with its price in the field and the
 * reason under it, and the rest still save. A reason several share is said
 * once, under the list.
 *
 * Renders nothing while it reads, and when no price is needed. A checklist
 * priced from here stays listed as priced, so the screen says what happened.
 *
 * The lanes are under it and rows arrive live, so collapsed it shows three
 * checklists still needing a price, plus any sent from here or failed, and
 * "Show N more". The three on screen keep their places as others arrive: a
 * new one never pushes out the row being typed in. "Use this price for all of
 * these" covers every one, shown or not.
 */
export default function PricesNeeded({ runId }: { runId: Id<"intakeRuns"> }) {
  return (
    <LoadBoundary
      key={runId}
      className="w-full border-t border-rule pt-3"
      message="Couldn't check which prices are needed."
      retryLabel="Try again to check which prices are needed"
    >
      <PriceList runId={runId} />
    </LoadBoundary>
  );
}

function PriceList({ runId }: { runId: Id<"intakeRuns"> }) {
  const page = usePageApi();
  const writes = useCollectionActions();
  const pages = usePaginatedQuery(api.intakeChecklistPanel.pricesNeeded, { runId }, { initialNumItems: PRICE_PAGE });
  const loaded = useAllPages(pages, PRICE_PAGE);

  const needed = useMemo(() => {
    const byVariant = new Map<Id<"selectorOptions">, Needed>();
    for (const row of pages.results) {
      const entry = byVariant.get(row.variantId);
      if (entry) entry.cards += row.cards;
      else byVariant.set(row.variantId, { variantId: row.variantId, name: checklistName(row), cards: row.cards });
    }
    return byVariant;
  }, [pages.results]);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [states, setStates] = useState<Record<string, RowState>>({});
  const [sent, setSent] = useState<Record<string, Sent>>({});
  const [shared, setShared] = useState<Shared[]>([]);
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  /** The checklists on screen while collapsed, kept until each is priced. */
  const [slots, setSlots] = useState<readonly string[]>([]);
  /** Rows that have failed here: they stay on screen, collapsed or not. */
  const [failedHere, setFailedHere] = useState<Record<string, true>>({});
  const listId = useId();
  /** The keyboard has been in here: the panel doesn't vanish under it. */
  const [touched, setTouched] = useState(false);
  const busy = useRef(false);
  /** A price is going to several checklists: a row that leaves hands the keyboard to the heading. */
  const applyingAll = useRef(false);
  const headingId = useId();
  const sharedId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Still needed, then sent from here and no longer needed: priced, or about to read so.
  const rows = [
    ...[...needed.values()].map((entry) => ({ entry, open: true as const, price: undefined as number | undefined })),
    ...Object.values(sent)
      .filter(({ entry, price }) => {
        if (needed.has(entry.variantId)) return false;
        const kind = states[entry.variantId]?.kind;
        return price !== undefined || kind === "waiting" || kind === "saving";
      })
      .map(({ entry, price }) => ({ entry, open: false as const, price })),
  ].sort((a, b) => compareChecklists(a.entry.name, b.entry.name));
  const names = rows.map((row) => row.entry.name);
  // NEO-1098: every listed checklist's suggestion in one read.
  const suggestions = useSuggestedPrices([...needed.keys()]);

  // "Show N more" leaving with the keyboard on it (nothing left to hide): the heading.
  const toggleRef = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return undefined;
    return () => {
      if (el === document.activeElement) headingRef.current?.focus();
    };
  }, []);

  // A row's controls leaving with the keyboard in them: the next price field, else the heading.
  const controlsRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined;
    return () => {
      if (!el.contains(document.activeElement)) return;
      const fields = [...(listRef.current?.querySelectorAll<HTMLInputElement>(`input[${PRICE_FIELD_ATTR}]`) ?? [])].filter(
        (field) => !el.contains(field),
      );
      const next =
        fields.find((field) => el.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING) ?? fields[0];
      ((applyingAll.current ? undefined : next) ?? headingRef.current)?.focus();
    };
  }, []);

  if (loaded) {
    const openIds: string[] = rows.filter((row) => row.open).map((row) => row.entry.variantId);
    const held = slots.filter((id) => openIds.includes(id));
    const next = [...held, ...openIds.filter((id) => !held.includes(id))].slice(0, PRICES_SHOWN);
    if (next.join() !== slots.join()) setSlots(next);
  }

  if (!loaded || (rows.length === 0 && !touched)) return null;

  const staysShown = ({ entry, open }: (typeof rows)[number]) =>
    !open || slots.includes(entry.variantId) || entry.variantId in sent || entry.variantId in failedHere;
  const hidden = rows.filter((row) => !staysShown(row)).length;
  const shown = expanded ? rows : rows.filter(staysShown);
  const suggesting = shown.some(({ entry, open }) => {
    const offer = open ? suggestions.get(entry.variantId)?.offer : undefined;
    return offer === "line" || offer === "button";
  });

  const setRow = (variantId: string, state: RowState | null) => {
    if (state?.kind === "failed") setFailedHere((now) => ({ ...now, [variantId]: true }));
    setStates((now) => {
      const next = { ...now };
      if (state) next[variantId] = state;
      else delete next[variantId];
      return next;
    });
  };

  /** Writes one price to each target in turn; a refusal is said on its row and the others carry on. */
  const save = async (targets: Needed[], price: number, all: boolean) => {
    if (busy.current || targets.length === 0) return;
    busy.current = true;
    applyingAll.current = all;
    setSaving(true);
    // Only what is being sent again leaves a shared reason; the rest still didn't save.
    const sending = new Set<string>(targets.map((t) => t.variantId));
    const kept = shared
      .map((one) => ({ ...one, variantIds: one.variantIds.filter((id) => !sending.has(id)) }))
      .filter((one) => one.variantIds.length > 0);
    setShared(kept);
    const ticket = startWrite(page);
    setDrafts((now) => ({ ...now, ...Object.fromEntries(targets.map((t) => [t.variantId, price.toFixed(2)])) }));
    setSent((now) => ({ ...now, ...Object.fromEntries(targets.map((entry) => [entry.variantId, { entry }])) }));
    setStates((now) => ({
      ...now,
      ...Object.fromEntries(targets.map((t) => [t.variantId, { kind: "waiting" } as const])),
    }));

    const undos: { variantId: string; undo: Undo }[] = [];
    let landed = "";
    /** The server's reasons, each with the checklists it refused. */
    const reasons = new Map<string, string[]>();
    for (const entry of targets) {
      const { variantId } = entry;
      setRow(variantId, { kind: "saving" });
      try {
        const { undo } = await writes.setCommonPrice(variantId, price);
        undos.push({ variantId, undo });
        landed = distinctName(entry.name, names);
        setSent((now) => ({ ...now, [variantId]: { entry, price } }));
        setRow(variantId, null);
      } catch (error) {
        const reason = writeErrorMessage(error);
        reasons.set(reason, [...(reasons.get(reason) ?? []), variantId]);
        setRow(variantId, { kind: "failed", message: null });
      }
    }

    // A reason of its own goes on its row; one that several share is said once.
    const together = new Map(kept.map((one) => [one.reason, one.variantIds]));
    for (const [reason, variantIds] of reasons) {
      const already = together.get(reason);
      if (!already && variantIds.length === 1) setRow(variantIds[0], { kind: "failed", message: `Didn't save: ${reason}` });
      else together.set(reason, [...(already ?? []), ...variantIds]);
    }
    setShared([...together].map(([reason, variantIds]) => ({ reason, variantIds })));

    const saved = undos.length;
    const failed = targets.length - saved;
    if (saved === 0) {
      // Each row says why itself.
      ticket.refusedElsewhere();
    } else {
      const words = all
        ? `Common price is $${price.toFixed(2)} on ${saved} ${saved === 1 ? "checklist" : "checklists"}` +
          (failed > 0 ? `. ${failed} didn't save.` : "")
        : `Common price for ${landed} is $${price.toFixed(2)}`;
      ticket.done(words, async () => {
        const results = await Promise.allSettled(undos.map(({ undo }) => undo()));
        // Only what really came off stops reading as priced.
        setSent((now) => {
          const next = { ...now };
          results.forEach((result, i) => {
            if (result.status === "fulfilled") delete next[undos[i].variantId];
          });
          return next;
        });
        const refused = results.find((result) => result.status === "rejected");
        if (refused) throw refused.reason;
      });
    }
    busy.current = false;
    setSaving(false);
  };

  /** The field's own price, for its checklist or for every one still needing one. */
  const submit = (entry: Needed, all: boolean) => {
    const price = parsePrice(drafts[entry.variantId] ?? "");
    if (price === null || price === "invalid") {
      setRow(entry.variantId, { kind: "failed", message: NOT_A_PRICE });
      return;
    }
    // Every one still needing a price, in the order they read on screen.
    void save(all ? rows.filter((row) => row.open).map((row) => row.entry) : [entry], price, all);
  };

  /** The shared reasons still standing, each with the rows that still say they failed for it. */
  const standing = shared
    .map(({ reason, variantIds }) => ({
      reason,
      variantIds: variantIds.filter((variantId) => {
        const state = states[variantId];
        return state?.kind === "failed" && state.message === null && needed.has(variantId as Id<"selectorOptions">);
      }),
    }))
    .filter(({ variantIds }) => variantIds.length > 0);
  const sharedIdFor = (variantId: string) => {
    const i = standing.findIndex((one) => one.variantIds.includes(variantId));
    return i < 0 ? undefined : `${sharedId}-${i}`;
  };

  return (
    // A part of the run's bar, not a card of its own.
    <section
      {...{ [PRICES_NEEDED_ATTR]: "" }}
      aria-labelledby={headingId}
      onFocus={() => setTouched(true)}
      className="w-full space-y-2 border-t border-rule pt-3 text-ink"
    >
      <h3 id={headingId} ref={headingRef} tabIndex={-1} className="m-0 rounded-sm text-xs font-semibold text-ink-2 focus-outline">
        Prices needed
      </h3>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-2">All priced.</p>
      ) : (
        <ul ref={listRef} id={listId} className="m-0 list-none divide-y divide-rule p-0">
          {shown.map(({ entry, open, price }) => (
            <PriceRow
              key={entry.variantId}
              name={distinctName(entry.name, names)}
              entry={entry}
              open={open}
              price={price}
              state={states[entry.variantId]}
              sharedErrorId={sharedIdFor(entry.variantId)}
              suggestion={suggestions.get(entry.variantId)}
              draft={drafts[entry.variantId] ?? ""}
              busy={saving}
              offerAll={needed.size > 1}
              controlsRef={controlsRef}
              onDraft={(text) => {
                setDrafts((now) => ({ ...now, [entry.variantId]: text }));
                if (states[entry.variantId]?.kind === "failed") setRow(entry.variantId, null);
              }}
              onSave={() => submit(entry, false)}
              onSaveAll={() => submit(entry, true)}
              onPick={(dollars) => void save([entry], dollars, false)}
            />
          ))}
        </ul>
      )}
      {standing.map((one, i) => (
        <p key={one.reason} id={`${sharedId}-${i}`} role="alert" className="text-sm text-notice-danger-ink wrap-anywhere">
          {`Didn't save ${one.variantIds.length} ${one.variantIds.length === 1 ? "price" : "prices"}: ${one.reason}`}
        </p>
      ))}
      {/* Under the suggestion's own column on a wide screen. */}
      {suggesting && <PriceCaveat place="suggestion" className="lg:pl-64" />}
      {hidden > 0 && (
        <NeonButton
          ref={toggleRef}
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
    </section>
  );
}

const GLYPH: Record<RowState["kind"] | "saved", RunLineKind> = {
  waiting: "waiting",
  saving: "building",
  failed: "failed",
  saved: "built",
};

function PriceRow({
  name,
  entry,
  open,
  price,
  state,
  sharedErrorId,
  suggestion,
  draft,
  busy,
  offerAll,
  controlsRef,
  onDraft,
  onSave,
  onSaveAll,
  onPick,
}: {
  name: string;
  entry: Needed;
  /** Still needing a price: the field is here. */
  open: boolean;
  price: number | undefined;
  state: RowState | undefined;
  /** The shared reason's line, when this row's failure is said there. */
  sharedErrorId: string | undefined;
  suggestion: SuggestedPrice | undefined;
  draft: string;
  busy: boolean;
  offerAll: boolean;
  controlsRef: (el: HTMLDivElement | null) => (() => void) | undefined;
  onDraft: (text: string) => void;
  onSave: () => void;
  onSaveAll: () => void;
  onPick: (dollars: number) => void;
}) {
  const errorId = useId();
  const failed = open && state?.kind === "failed";
  const own = failed ? state.message : null;
  const kind = state?.kind ?? (!open && price !== undefined ? "saved" : null);
  const progress =
    state?.kind === "waiting" ? "Waiting to save" : state?.kind === "saving" ? "Saving…" : null;

  return (
    // The name beside its controls on a wide screen, above them on a narrow one.
    <li className="flex flex-col gap-x-4 gap-y-2 py-2 first:pt-0 last:pb-0 lg:flex-row lg:flex-wrap lg:items-start">
      <div className="flex min-w-0 items-start gap-2 lg:w-60">
        {kind && <RunGlyph kind={GLYPH[kind]} />}
        <div className="min-w-0 flex-1 wrap-anywhere">
          <h4 className="m-0 text-sm font-medium text-ink">{entry.name.title}</h4>
          <p className="text-xs text-ink-3">
            {entry.name.where && `${entry.name.where} · `}
            {entry.cards} {entry.cards === 1 ? "card" : "cards"} in this run
          </p>
          {!open && price !== undefined && (
            <p className="text-sm text-neon-green-text">Priced at ${price.toFixed(2)}</p>
          )}
          {progress && <p className="text-sm text-ink-2">{progress}</p>}
        </div>
      </div>
      {open && (
        <div ref={controlsRef} className="flex min-w-0 flex-1 flex-wrap items-end gap-2 lg:basis-96">
          <div className="w-28 max-w-full">
            <Input
              {...{ [PRICE_FIELD_ATTR]: "" }}
              surface="dark"
              label="Common price"
              aria-label={`Common price for ${name}`}
              type="text"
              inputMode="decimal"
              placeholder="0.25"
              value={draft}
              readOnly={busy}
              onChange={(e) => onDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onSave();
                } else if (e.key === "Escape" && draft && !busy) {
                  e.preventDefault();
                  onDraft("");
                }
              }}
              autoComplete="off"
              aria-invalid={failed || undefined}
              aria-describedby={own !== null ? errorId : failed ? sharedErrorId : undefined}
            />
          </div>
          <CommonPriceChoices
            title={name}
            price={null}
            onPick={onPick}
            disabled={busy}
            suggestedCents={suggestion?.suggestedCents}
            offer={suggestion?.offer}
            caveat={false}
          >
            <NeonButton
              type="button"
              variant="primary"
              aria-label={`Save price for ${name}`}
              aria-disabled={busy || undefined}
              onClick={onSave}
              className={`${FOCUS} max-sm:min-h-11`}
            >
              Save price
            </NeonButton>
            {offerAll && (
              <NeonButton
                type="button"
                variant="secondary"
                outline
                aria-label={`Use this price for all of these, from ${name}`}
                aria-disabled={busy || undefined}
                onClick={onSaveAll}
                // Radix holds a button at one height and one line: this one is long enough to need two at 320px.
                className={`${FOCUS} h-auto min-h-8 max-w-full whitespace-normal py-1 text-center max-sm:min-h-11`}
              >
                Use this price for all of these
              </NeonButton>
            )}
          </CommonPriceChoices>
        </div>
      )}
      {own !== null && (
        <p id={errorId} role="alert" className="m-0 w-full text-sm text-notice-danger-ink">
          {own}
        </p>
      )}
    </li>
  );
}
