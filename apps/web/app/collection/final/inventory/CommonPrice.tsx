import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import { FOCUS, QUIET_BUTTON } from "../../prototypes/p1/ui";
import { useCollectionActions, useCommonPrices } from "../data/store";
import type { VariantId } from "../data/types";
import { usePageApi } from "../pageApi";
import { useInGateNote } from "./listing/ListingGate";

/** Blank is `null` (clear); anything else must be a dollar amount of zero or more, to the cent. */
export function parsePrice(text: string): number | null | "invalid" {
  const trimmed = text.trim().replace(/^\$/, "");
  if (trimmed === "") return null;
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(trimmed)) return "invalid";
  return Math.round(Number(trimmed) * 100) / 100;
}

/** The quick prices, in dollars: one click sets one (NEO-844). */
export const QUICK_PRICES = [0.18, 0.25, 0.99] as const;

/** `0.18` reads "18¢", as a dealer says it. */
function centsLabel(dollars: number): string {
  return `${Math.round(dollars * 100)}¢`;
}

/**
 * NEO-844 — the three quick prices (18¢, 25¢, 99¢) as one-click buttons, for
 * wherever a common price is set: the checklist line here, then photo intake
 * and the card drawer. The caller does the write; this only offers the
 * choices. `price` is the one now set (its button reads pressed); `disabled`
 * holds all three while a pick is saving.
 */
export function CommonPriceChoices({
  title,
  price,
  onPick,
  disabled = false,
}: {
  /** What the price is for; names each button ("Set the common price for <title> to 18¢"). */
  title: string;
  price: number | null | undefined;
  onPick: (dollars: number) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={`Quick common prices for ${title}`} className="flex flex-wrap gap-1.5">
      {QUICK_PRICES.map((dollars) => {
        const on = price === dollars;
        return (
          <NeonButton
            key={dollars}
            type="button"
            variant="secondary"
            outline={!on}
            disabled={disabled}
            aria-pressed={on}
            aria-label={`Set the common price for ${title} to ${centsLabel(dollars)}`}
            onClick={() => onPick(dollars)}
            className={`${FOCUS} tabular-nums max-sm:min-h-11 max-sm:min-w-11`}
          >
            {centsLabel(dollars)}
          </NeonButton>
        );
      })}
    </div>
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
 * Escape cancels, a blank field clears it. Every save, a pick included, goes
 * through the status line with Undo, and only one is in flight at a time.
 */
export default function CommonPrice({ variantId, title }: { variantId: VariantId; title: string }) {
  const api = usePageApi();
  const writes = useCollectionActions();
  // Inside a yellow note the sentence above says it is missing: only the choices show here.
  const inNote = useInGateNote();
  const prices = useCommonPrices([variantId]);
  const price = prices === undefined ? undefined : (prices[variantId] ?? null);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState(false);
  // A write in flight holds every way to send another (a double click on a pick).
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  // Focus goes back to Change once the line is rendered again, not on a
  // timer: after a save the line can re-render late (or wait on the price).
  const [refocus, setRefocus] = useState(false);
  const errorId = useId();
  const helpId = useId();
  const changeRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const open = () => {
    setText(typeof price === "number" ? price.toFixed(2) : "");
    setError(false);
    setEditing(true);
    requestAnimationFrame(() => inputRef.current?.select());
  };
  const close = () => {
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
    void api
      .run(
        () => writes.setCommonPrice(variantId, next),
        () =>
          next === null
            ? `Cleared the common price for ${title}`
            : `Common price for ${title} is $${next.toFixed(2)}`,
      )
      .then((r) => {
        if (r) close();
      })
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
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  if (price === undefined) return <p className="h-5 text-sm text-ink-3">Common price…</p>;

  if (!editing) {
    const changeButton = (
      <button
        ref={changeRef}
        type="button"
        onClick={open}
        className={`${QUIET_BUTTON} max-sm:min-h-11`}
        aria-label={typeof price === "number" ? `Change the common price for ${title}` : `Set a common price for ${title}`}
      >
        {typeof price === "number" ? "Change" : "Other"}
      </button>
    );
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-ink-2">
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
            {/* One row of its own below sm: the three prices and Other stay together under the words. */}
            <div className="flex items-center gap-1.5 max-sm:basis-full">
              <CommonPriceChoices title={title} price={price} onPick={commit} disabled={saving} />
              {changeButton}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-end gap-2">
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
          }}
          onKeyDown={onKeyDown}
          autoComplete="off"
          aria-invalid={error || undefined}
          aria-describedby={error ? errorId : helpId}
        />
      </div>
      <CommonPriceChoices title={title} price={price} onPick={commit} disabled={saving} />
      <NeonButton type="button" variant="primary" onClick={save} disabled={saving} className={`${FOCUS} max-sm:min-h-11`}>
        Save price
      </NeonButton>
      <NeonButton type="button" variant="negative" outline onClick={close} className={`${FOCUS} max-sm:min-h-11`}>
        Cancel
      </NeonButton>
      <p id={helpId} className={error ? "sr-only" : "basis-full text-xs text-ink-3"}>
        Cards in this checklist with no price of their own sell at this. Blank clears it.
      </p>
      {error && (
        <p id={errorId} role="alert" className="basis-full text-sm text-neon-yellow-text">
          That isn&apos;t a price. Try 0.25 or 1.50.
        </p>
      )}
    </div>
  );
}
