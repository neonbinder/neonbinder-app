import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Input } from "@/components/primitives/Input";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { writeErrorMessage } from "../data/store";
import { SerialWarning, useSerialJudge, type SerialJudge } from "./serialWarning";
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
  /**
   * Keep what was typed on the row, once: a value already on its way is not sent
   * again. The typed text stays up until the row has it. `label` names the card
   * if the server refuses it.
   */
  keep: (pairId: Id<"placeholderPairs">, label: string) => void;
  /** Why the server refused this card's serial, until it is typed over. */
  refused: (pairId: Id<"placeholderPairs">) => string | undefined;
  /** Drop what was typed. */
  drop: (pairId: Id<"placeholderPairs">) => void;
  /** Whether a value looks odd; one for the run, so a card's tile and drawer say the same. */
  judge: SerialJudge;
}

/** One run's typed serials, held above the tiles so a card that moves keeps its text. */
export function useSerials(runId: Id<"intakeRuns">, fail: (message: string) => void): Serials {
  const write = useMutation(api.intakeRuns.setIntakeMatchSerial);
  const typed = useRef(new Map<string, string>());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [refusals, setRefusals] = useState<Record<string, string>>({});
  /** The value on its way, per pair: Enter and the blur it causes send it once. */
  const sending = useRef(new Map<string, string>());
  const judge = useSerialJudge();
  const allow = (pairId: string) =>
    setRefusals((now) => {
      if (!(pairId in now)) return now;
      const rest = { ...now };
      delete rest[pairId];
      return rest;
    });
  const put = (pairId: string, value: string | null) => {
    if (value === null) typed.current.delete(pairId);
    else typed.current.set(pairId, value);
    setDrafts(Object.fromEntries(typed.current));
  };
  return {
    judge,
    shown: (row) => drafts[row.pairId] ?? row.serialNumber ?? "",
    typed: (pairId) => typed.current.get(pairId)?.trim(),
    refused: (pairId) => refusals[pairId],
    change: (pairId, value) => {
      allow(pairId);
      judge.change(pairId, value);
      put(pairId, value);
    },
    drop: (pairId) => {
      allow(pairId);
      if (typed.current.has(pairId)) put(pairId, null);
    },
    keep: (pairId, label) => {
      const value = typed.current.get(pairId);
      if (value === undefined || sending.current.get(pairId) === value) return;
      sending.current.set(pairId, value);
      void write({ runId, pairId, serialNumber: value.trim() }).then(
        () => {
          sending.current.delete(pairId);
          allow(pairId);
          // Typed again since: that text is still to be kept.
          if (typed.current.get(pairId) === value) put(pairId, null);
        },
        (error: unknown) => {
          sending.current.delete(pairId);
          const why = writeErrorMessage(error);
          setRefusals((now) => ({ ...now, [pairId]: why }));
          fail(`${label}: ${why}`);
        },
      );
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
  const refused = serials.refused(row.pairId);
  const waiting = reading && value === "";
  const odd = serials.judge.warning(row.pairId, value);
  const focused = useRef(false);
  // A field that goes while it has focus (its card saved, the drawer shut) gets no blur.
  const leaveIfFocused = useEffectEvent(() => {
    if (focused.current) serials.judge.leave();
  });
  useEffect(() => () => leaveIfFocused(), []);
  return (
    <div className="flex flex-wrap items-center gap-1 text-sm">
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
        onFocus={() => {
          focused.current = true;
          serials.judge.arrive(row.pairId, value);
        }}
        onBlur={() => {
          focused.current = false;
          serials.judge.leave();
          serials.keep(row.pairId, label);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            serials.keep(row.pairId, label);
            onEnter();
          } else if (e.key === "Escape") {
            // Undo the typing only; inside the drawer this must not close it too.
            if (serials.typed(row.pairId) !== undefined) e.stopPropagation();
            serials.drop(row.pairId);
          }
        }}
        className={`w-24 rounded-md border border-field-rule bg-field px-2 py-1 tabular-nums text-ink max-sm:min-h-11 sm:min-h-8 aria-invalid:border-neon-pink-text ${RING}`}
        aria-invalid={refused ? true : undefined}
        aria-describedby={[refused ? `${id}-refused` : null, odd ? `${id}-odd` : null, `${id}-hint`, waiting ? `${id}-reading` : null]
          .filter(Boolean)
          .join(" ")}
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
      {refused && (
        <span id={`${id}-refused`} className="basis-full text-xs text-neon-pink-text">
          {refused}
        </span>
      )}
      <SerialWarning id={`${id}-odd`} text={odd} card={label} />
    </div>
  );
}
