import { useId, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Input } from "@/components/primitives/Input";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { RING } from "./ui";

/** NEO-939 — a card's serial number on the intake screen ("12/99"). */

/** The longest serial the server takes. */
const MAX_SERIAL_CHARS = 20;

interface SerialRow {
  pairId: Id<"placeholderPairs">;
  serialNumber?: string;
}

export interface Serials {
  /** What a field shows: typed and not yet kept, else the row's own. */
  shown: (row: SerialRow) => string;
  /**
   * Typed and not yet kept, else undefined. Read from a ref, so a Save clicked
   * straight after typing sends what was typed.
   */
  typed: (pairId: Id<"placeholderPairs">) => string | undefined;
  change: (pairId: Id<"placeholderPairs">, value: string) => void;
  /** Keep what was typed on the row. The typed text stays up until the row has it. */
  keep: (pairId: Id<"placeholderPairs">) => void;
  /** Drop what was typed. */
  drop: (pairId: Id<"placeholderPairs">) => void;
}

/** One run's typed serials, held above the tiles so a card that moves keeps its text. */
export function useSerials(runId: Id<"intakeRuns">, fail: (error: unknown) => void): Serials {
  const write = useMutation(api.intakeRuns.setIntakeMatchSerial);
  const typed = useRef(new Map<string, string>());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const put = (pairId: string, value: string | null) => {
    if (value === null) typed.current.delete(pairId);
    else typed.current.set(pairId, value);
    setDrafts(Object.fromEntries(typed.current));
  };
  return {
    shown: (row) => drafts[row.pairId] ?? row.serialNumber ?? "",
    typed: (pairId) => typed.current.get(pairId)?.trim(),
    change: (pairId, value) => put(pairId, value),
    drop: (pairId) => {
      if (typed.current.has(pairId)) put(pairId, null);
    },
    keep: (pairId) => {
      const value = typed.current.get(pairId);
      if (value === undefined) return;
      void write({ runId, pairId, serialNumber: value.trim() }).then(() => {
        // Typed again since: that text is still to be kept.
        if (typed.current.get(pairId) === value) put(pairId, null);
      }, fail);
    },
  };
}

export function SerialField({
  row,
  label,
  serials,
  reading,
  onEnter,
}: {
  row: SerialRow;
  /** The card's name, for the field's own ("Serial number, #47 Le'Veon Bell"). */
  label: string;
  serials: Serials;
  /** The card's photos are still being read for a serial number. */
  reading: boolean;
  /** Enter: save the card and move on. */
  onEnter: () => void;
}) {
  const id = useId();
  const value = serials.shown(row);
  const waiting = reading && value === "";
  return (
    <div className="flex items-center gap-1 text-sm">
      <label htmlFor={id} className="whitespace-nowrap text-ink-3">
        Serial number
      </label>
      <Input
        bare
        id={id}
        aria-label={`Serial number, ${label}`}
        value={value}
        maxLength={MAX_SERIAL_CHARS}
        placeholder={waiting ? "Reading…" : undefined}
        autoComplete="off"
        onChange={(e) => serials.change(row.pairId, e.target.value)}
        onBlur={() => serials.keep(row.pairId)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            serials.keep(row.pairId);
            onEnter();
          } else if (e.key === "Escape") {
            // Undo the typing only; inside the drawer this must not close it too.
            if (serials.typed(row.pairId) !== undefined) e.stopPropagation();
            serials.drop(row.pairId);
          }
        }}
        className={`w-24 rounded-md border border-field-rule bg-field px-2 py-1 tabular-nums text-ink max-sm:min-h-11 sm:min-h-8 ${RING}`}
        aria-describedby={waiting ? `${id}-hint ${id}-reading` : `${id}-hint`}
        aria-keyshortcuts="Enter"
      />
      <span id={`${id}-hint`} className="sr-only">
        Enter saves and moves to the next card.
      </span>
      {waiting && (
        <span id={`${id}-reading`} className="sr-only">
          Still reading the serial number.
        </span>
      )}
    </div>
  );
}
