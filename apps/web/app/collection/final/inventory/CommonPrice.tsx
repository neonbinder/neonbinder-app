import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import { QUICK_PRICES, type SuggestedPriceOffer } from "@/convex/lib/priceGuide";
import { FOCUS, QUIET_BUTTON } from "../../prototypes/p1/ui";
import {
  isCommonPriceInUseRefusal,
  useCollectionActions,
  useCommonPrices,
  useSuggestedPrices,
  writeErrorMessage,
} from "../data/store";
import type { VariantId } from "../data/types";
import { startWrite, usePageApi } from "../pageApi";
import { useGateNoteId } from "./listing/ListingGate";
import { PriceCaveat } from "./SalesSeen";

/** Blank is `null` (clear); anything else must be a dollar amount of zero or more, to the cent. */
export function parsePrice(text: string): number | null | "invalid" {
  const trimmed = text.trim().replace(/^\$/, "");
  if (trimmed === "") return null;
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(trimmed)) return "invalid";
  return Math.round(Number(trimmed) * 100) / 100;
}

/** `0.18` reads "18¢", as a dealer says it. */
function centsLabel(dollars: number): string {
  return `${Math.round(dollars * 100)}¢`;
}

/** An amount under a dollar reads "35¢", a dollar or more "$1.25". */
function suggestedLabel(cents: number): string {
  return cents < 100 ? `${cents}¢` : `$${(cents / 100).toFixed(2)}`;
}

/**
 * NEO-844 — the three quick prices (18¢, 25¢, 99¢) as one-click buttons, for
 * wherever a common price is set: the checklist line here, then photo intake
 * and the card drawer. The caller does the write; this only offers the
 * choices. `price` is the one now set (its button reads pressed); `disabled`
 * holds them while a pick is saving.
 *
 * NEO-1098 — with a suggested price for the checklist, a button sets it and a
 * line beside it says where it came from. `offer` is the server's word on which
 * of the two to show: both, the line alone (a quick price sets it already) or
 * neither (it is the price set). It is offered, never set or typed in for the
 * collector.
 *
 * The suggestion loads late, so the two take a whole row of their own after
 * everything else in the caller's wrapping row: nothing already on screen moves
 * sideways. The caller's own buttons go in `children`, which keeps them ahead
 * of that row on screen and in the Tab order. Under the suggestion goes
 * "Doesn't cover every marketplace."; a list of checklists says it once itself
 * (`caveat={false}`).
 */
export function CommonPriceChoices({
  title,
  price,
  onPick,
  disabled = false,
  describedBy,
  suggestedCents,
  offer,
  children,
  choicesRowClassName,
  caveat = true,
}: {
  /** What the price is for; names each button ("Set the common price for <title> to 18¢"). */
  title: string;
  price: number | null | undefined;
  onPick: (dollars: number) => void;
  disabled?: boolean;
  /** The id of the words that say why the price is asked for (a held note); read with the first choice. */
  describedBy?: string;
  /** The checklist's suggested common price (`useSuggestedPrices`); `undefined`: none. */
  suggestedCents: number | undefined;
  /** What to show for it; `undefined`: none. */
  offer: SuggestedPriceOffer | undefined;
  /** What follows the quick prices in the caller's row (Other, or Save and Cancel). */
  children?: ReactNode;
  /** Holds the quick prices and `children` together in a row of their own, with the suggestion still outside it. */
  choicesRowClassName?: string;
  /** False where the caller says the caveat once for several of these. */
  caveat?: boolean;
}) {
  // Inside a held note the note's own words are the reason, with no caller to pass them.
  const noteId = useGateNoteId();
  const reason = describedBy ?? noteId ?? undefined;
  const suggestionId = useId();
  const suggested = offer === "line" || offer === "button" ? suggestedCents : undefined;
  const choices = (
    <>
      <div
        role="group"
        aria-label={`Quick common prices for ${title}`}
        aria-describedby={reason}
        className="flex flex-wrap gap-1.5"
      >
        {QUICK_PRICES.map((dollars) => {
          const on = price === dollars;
          return (
            <NeonButton
              key={dollars}
              type="button"
              variant="secondary"
              outline={!on}
              // aria-disabled, not disabled: the pressed choice keeps the keyboard while it saves, and after a refusal.
              aria-disabled={disabled || undefined}
              aria-pressed={on}
              aria-label={`Set the common price for ${title} to ${centsLabel(dollars)}`}
              aria-describedby={Math.round(dollars * 100) === suggested ? suggestionId : undefined}
              onClick={() => {
                if (!disabled) onPick(dollars);
              }}
              className={`${FOCUS} tabular-nums max-sm:min-h-11 max-sm:min-w-11`}
            >
              {centsLabel(dollars)}
            </NeonButton>
          );
        })}
      </div>
      {children}
    </>
  );
  return (
    <>
      {choicesRowClassName ? <div className={choicesRowClassName}>{choices}</div> : choices}
      {suggested !== undefined && (
        // `w-0 min-w-full`: the row is as wide as the caller's, and its long line never widens that.
        <div className="flex w-0 min-w-full basis-full flex-wrap items-center gap-2">
          {offer === "button" && (
            <NeonButton
              type="button"
              variant="secondary"
              outline
              aria-disabled={disabled || undefined}
              aria-label={`Use ${suggestedLabel(suggested)} as the common price for ${title}`}
              aria-describedby={suggestionId}
              onClick={() => {
                if (!disabled) onPick(suggested / 100);
              }}
              className={`${FOCUS} tabular-nums max-sm:min-h-11 max-sm:min-w-11`}
            >
              Use {suggestedLabel(suggested)}
            </NeonButton>
          )}
          <div className="min-w-0 flex-1 basis-24 text-pretty">
            <p id={suggestionId} className="m-0 text-xs text-ink-2">
              {`Suggested common price: ${suggestedLabel(suggested)}, from the sales we've seen for this checklist`}
            </p>
            {caveat && <PriceCaveat place="suggestion" />}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * NEO-378 — a checklist's common price on the inventory side: what a plain
 * card of this exact variant sells for at least. A for-sale copy with no
 * price of its own sells at it. Manual, per collector, per variant
 * (Base has one, a Refractor parallel its own).
 *
 * Reads as one line ("Common price $0.25 · Change"). With none set, the line
 * offers 18¢, 25¢ and 99¢ (one click sets it) and "Other" to type an amount.
 * Change opens a field in place, with the same three beside it: Enter saves,
 * Escape cancels, a blank field clears it, unless cards of this checklist are
 * still in a box (NEO-844): the server refuses then, and the refusal is said
 * in place, under the field, which keeps the keyboard. The screen cannot know
 * that cheaply (the checklist's own counts follow the box in scope, and are
 * capped), so the help line never promises that a blank clears. Every save, a
 * pick included, goes through the status line with Undo, and only one is in
 * flight at a time.
 */
export default function CommonPrice({
  variantId,
  title,
  describedBy,
}: {
  variantId: VariantId;
  title: string;
  /** The id of the words that say why the price is asked for, when they sit beside the line and not around it. */
  describedBy?: string;
}) {
  const api = usePageApi();
  const writes = useCollectionActions();
  // Inside a yellow note the sentence above says it is missing: only the choices show here.
  const noteId = useGateNoteId();
  const inNote = noteId !== null;
  const prices = useCommonPrices([variantId]);
  const price = prices === undefined ? undefined : (prices[variantId] ?? null);
  const suggestion = useSuggestedPrices([variantId]).get(variantId);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState(false);
  // The server's words when it refused to clear (cards still in a box), said under the field.
  const [refusal, setRefusal] = useState<string | null>(null);
  // A write in flight holds every way to send another (a double click on a pick).
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  // Focus goes back to Change once the line is rendered again, not on a
  // timer: after a save the line can re-render late (or wait on the price).
  const [refocus, setRefocus] = useState(false);
  const errorId = useId();
  const refusalId = useId();
  const helpId = useId();
  const changeRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const open = () => {
    setText(typeof price === "number" ? price.toFixed(2) : "");
    setError(false);
    setRefusal(null);
    setEditing(true);
    requestAnimationFrame(() => inputRef.current?.select());
  };
  const close = () => {
    setRefusal(null);
    setEditing(false);
    setRefocus(true);
  };
  useEffect(() => {
    if (!refocus || editing || !changeRef.current) return;
    changeRef.current.focus();
    setRefocus(false);
  }, [refocus, editing, price]);
  const commit = (next: number | null) => {
    if (busy.current) return;
    if (next === (price ?? null)) {
      close();
      return;
    }
    busy.current = true;
    setSaving(true);
    setRefusal(null);
    const ticket = startWrite(api);
    void writes
      .setCommonPrice(variantId, next)
      .then(
        (result) => {
          ticket.done(
            next === null
              ? `Cleared the common price for ${title}`
              : `Common price for ${title} is $${next.toFixed(2)}`,
            result.undo,
          );
          close();
        },
        (failure: unknown) => {
          if (isCommonPriceInUseRefusal(failure)) {
            // Said under the field, not on the status line; the price is unchanged.
            ticket.refusedElsewhere();
            setRefusal(writeErrorMessage(failure));
            // The refusal is about the amount typed: the keyboard goes back to the field, whatever it was on.
            requestAnimationFrame(() => inputRef.current?.focus());
          } else {
            ticket.refused(writeErrorMessage(failure));
          }
        },
      )
      .finally(() => {
        busy.current = false;
        setSaving(false);
      });
  };
  const save = () => {
    const next = parsePrice(text);
    if (next === "invalid") {
      setError(true);
      return;
    }
    commit(next);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    }
  };

  if (price === undefined) return <p className="h-5 text-sm text-ink-3">Common price…</p>;

  // In a note it takes a row of its own, so the suggestion has the width and whatever follows starts below.
  // Elsewhere only when alone.
  const width = inNote ? "w-full" : "only:w-full";

  if (!editing) {
    const changeButton = (
      <button
        ref={changeRef}
        type="button"
        onClick={open}
        className={`${QUIET_BUTTON} max-sm:min-h-11`}
        aria-label={typeof price === "number" ? `Change the common price for ${title}` : `Other common price for ${title}`}
      >
        {typeof price === "number" ? "Change" : "Other"}
      </button>
    );
    return (
      <div className={`flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-ink-2 ${width}`}>
        {typeof price === "number" ? (
          <>
            <span>
              Common price <span className="font-semibold tabular-nums text-ink">${price.toFixed(2)}</span>
            </span>
            {changeButton}
          </>
        ) : (
          <>
            {!inNote && <span>No common price yet</span>}
            {/* One row of its own below sm: the prices and Other stay together under the words. */}
            <CommonPriceChoices
              title={title}
              price={price}
              onPick={commit}
              disabled={saving}
              describedBy={describedBy}
              suggestedCents={suggestion?.suggestedCents}
              offer={suggestion?.offer}
              choicesRowClassName="flex flex-wrap items-center gap-1.5 max-sm:basis-full"
            >
              {changeButton}
            </CommonPriceChoices>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      className={`flex flex-wrap items-end gap-2 ${width}`}
      onKeyDown={(e) => {
        // Escape cancels from anywhere in the edit (the field, a quick price, Save, Cancel), and only the edit.
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <div className="w-40">
        <Input
          ref={inputRef}
          surface="dark"
          label="Common price"
          type="text"
          inputMode="decimal"
          placeholder="0.25"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(false);
            setRefusal(null);
          }}
          onKeyDown={onKeyDown}
          autoComplete="off"
          aria-invalid={error || refusal !== null || undefined}
          aria-describedby={error ? errorId : refusal !== null ? refusalId : helpId}
        />
      </div>
      <CommonPriceChoices
        title={title}
        price={price}
        onPick={commit}
        disabled={saving}
        describedBy={describedBy}
        suggestedCents={suggestion?.suggestedCents}
        offer={suggestion?.offer}
      >
        <NeonButton
          type="button"
          variant="primary"
          onClick={() => {
            if (!saving) save();
          }}
          aria-disabled={saving || undefined}
          className={`${FOCUS} max-sm:min-h-11`}
        >
          Save price
        </NeonButton>
        <NeonButton type="button" variant="negative" outline onClick={close} className={`${FOCUS} max-sm:min-h-11`}>
          Cancel
        </NeonButton>
        <p id={helpId} className={error || refusal !== null ? "sr-only" : "basis-full text-xs text-ink-3"}>
          Cards in this checklist with no price of their own sell at this.
        </p>
        {refusal !== null && (
          <p id={refusalId} role="alert" className="basis-full text-sm text-neon-yellow-text">
            {refusal}
          </p>
        )}
        {error && (
          <p id={errorId} role="alert" className="basis-full text-sm text-neon-yellow-text">
            That isn&apos;t a price. Try 0.25 or 1.50.
          </p>
        )}
      </CommonPriceChoices>
    </div>
  );
}
