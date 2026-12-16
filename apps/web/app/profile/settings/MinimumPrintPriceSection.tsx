import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Input } from "@/components/primitives/Input";
import NeonButton from "@/components/modules/NeonButton";

/**
 * Settings → Price stickers — NEO-831. The least a card's live price may be for
 * a batch print of QR price stickers (the inventory checklist, Add Cards) to
 * include it. Absent means 90 cents; the server answers the effective value.
 *
 * Jason, 2026-12-14: "most users are not going to spend the money and time on
 * QR codes for things that are less than a dollar ... lets put something in the
 * users profile that is "minimum price to print a QR" and default it to 90¢".
 *
 * A dollars field: type an amount, Enter saves, Escape puts the saved one back.
 * A "Save minimum" button shows while the draft differs from what is saved: the
 * iPhone decimal pad has no Return, so Enter alone can't save there. Nothing
 * saves on blur. A negative or non-amount draft is refused here and
 * again by the server. A single print from a card's own panel ignores it.
 */

export const MIN_PRINT_PRICE_LABEL = "Minimum price to print a QR";
export const MIN_PRINT_PRICE_NEGATIVE = "The minimum can't be negative.";
export const MIN_PRINT_PRICE_NOT_AMOUNT = "Enter an amount in dollars, like 0.90.";
export const MIN_PRINT_PRICE_SAVED = "Saved.";
export const MIN_PRINT_PRICE_NOT_SAVED = "That didn't save, so your old minimum is back. Give it another try.";
export const MIN_PRINT_PRICE_SAVE = "Save minimum";
export const MIN_PRINT_PRICE_HINT = "Enter saves. Escape puts it back.";

const AMOUNT = /^\$?(\d+(\.\d{1,2})?|\.\d{1,2})$/;

/** A typed amount in dollars as whole cents, or why it can't be one. */
export function centsFromDollars(text: string): { ok: true; cents: number } | { ok: false; reason: string } {
  const typed = text.trim();
  if (/^-/.test(typed)) return { ok: false, reason: MIN_PRINT_PRICE_NEGATIVE };
  if (!AMOUNT.test(typed)) return { ok: false, reason: MIN_PRINT_PRICE_NOT_AMOUNT };
  return { ok: true, cents: Math.round(Number.parseFloat(typed.replace("$", "")) * 100) };
}

const asDollars = (cents: number) => (cents / 100).toFixed(2);

export default function MinimumPrintPriceSection() {
  const saved = useQuery(api.userProfile.getMinStickerPrice, {});
  const save = useMutation(api.userProfile.setMinStickerPrice);
  // `null`: nothing typed, the field follows what is saved.
  const [draft, setDraft] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const savingNow = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const headingId = useId();

  const ready = saved !== undefined && saved !== null;
  const shown = draft ?? (ready ? asDollars(saved) : "");
  const dirty = draft !== null && ready && draft.trim() !== asDollars(saved);

  const commit = async (fromButton = false) => {
    if (draft === null || !ready || savingNow.current) return;
    const checked = centsFromDollars(draft);
    if (!checked.ok) {
      setRefusal(checked.reason);
      return;
    }
    if (checked.cents === saved) {
      setDraft(null);
      setRefusal(null);
      if (fromButton) fieldRef.current?.focus();
      return;
    }
    savingNow.current = true;
    setState("saving");
    setRefusal(null);
    try {
      await save({ cents: checked.cents });
      setDraft(null);
      setState("saved");
    } catch {
      setDraft(null);
      setState("failed");
    } finally {
      savingNow.current = false;
      // The button leaves once the draft is saved; focus goes back to the field, never to the page.
      if (fromButton) fieldRef.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
      return;
    }
    if (event.key === "Escape" && draft !== null) {
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
      setRefusal(null);
    }
  };

  return (
    <section aria-labelledby={headingId} className="space-y-6 p-6 border border-rule rounded-lg">
      <div>
        <h2 id={headingId} className="text-xl font-semibold text-ink">
          Price stickers
        </h2>
      </div>

      {/* The field's own error line is not live: an Enter that was refused is said here, mounted before it is needed. */}
      <p aria-live="assertive" aria-atomic="true" className="sr-only">
        {refusal}
      </p>

      <div className="max-w-56" aria-busy={saved === undefined || undefined}>
        {saved === undefined ? (
          <p className="text-sm text-ink-3">Loading your minimum…</p>
        ) : (
          <Input
            ref={fieldRef}
            label={MIN_PRINT_PRICE_LABEL}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={shown}
            readOnly={state === "saving"}
            error={refusal ?? undefined}
            helperText={refusal === null && dirty ? MIN_PRINT_PRICE_HINT : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setRefusal(null);
              setState("idle");
            }}
            onKeyDown={onKeyDown}
          />
        )}
      </div>

      {(dirty || state === "saving") && (
        <NeonButton
          type="button"
          aria-disabled={state === "saving" || undefined}
          onClick={() => void commit(true)}
          className="max-sm:min-h-11"
        >
          {MIN_PRINT_PRICE_SAVE}
        </NeonButton>
      )}

      <p
        key={state === "failed" ? "failed" : "ok"}
        role={state === "failed" ? "alert" : "status"}
        aria-live={state === "failed" ? undefined : "polite"}
        className={"text-sm empty:-mt-6 " + (state === "failed" ? "text-neon-pink-text" : "text-ink-3")}
      >
        {state === "saving" && "Saving…"}
        {state === "saved" && MIN_PRINT_PRICE_SAVED}
        {state === "failed" && MIN_PRINT_PRICE_NOT_SAVED}
      </p>
    </section>
  );
}
