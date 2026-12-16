import type { ReactNode } from "react";
import { ChatBubbleBottomCenterTextIcon } from "@heroicons/react/16/solid";
import { FEATURE_BADGE } from "../../prototypes/p1/ui";
import type { Card, Copy } from "../data/types";
import { noteTexts } from "./targetBox";

type Badge = { label: string; cls: string };

/**
 * The prototype's `FEATURE_BADGE` knows RC, AU, RELIC, SP and #'d. The
 * catalog hands over every chip as a feature (NEO-743), so a token it lacks
 * draws nothing (never throws a row).
 */
function badgeOf(token: string): Badge | undefined {
  return (FEATURE_BADGE as Partial<Record<string, Badge>>)[token];
}

/**
 * RC, AU, RELIC, SP and #'d, as the admin checklist row shows them. Lives
 * here so the inventory's quantity rows and the collection's checklist rows
 * (`../CardRows`, which re-exports it) draw the same badges without the two
 * row modules importing each other.
 */
export function FeatureBadges({
  card,
  chips = [],
}: {
  card: Pick<Card, "features" | "printRun">;
  /** More chips for the same line, drawn after the badges (`copyChips`). */
  chips?: readonly ReactNode[];
}) {
  const tokens = [...card.features, ...(card.printRun !== null ? (["NUM"] as const) : [])].filter(
    (t) => badgeOf(t) !== undefined,
  );
  if (tokens.length === 0 && chips.length === 0) return null;
  return (
    <span className="flex shrink-0 flex-wrap justify-end gap-1">
      {tokens.map((t) => {
        const badge = badgeOf(t)!;
        return (
          <span key={t} className={`rounded border px-1 py-0.5 text-xs ${badge.cls}`}>
            {badge.label}
          </span>
        );
      })}
      {chips}
    </span>
  );
}

/** The chips' shape is the feature badges': one border, one fill, one ink per hue. */
export const CHIP_BASE = "inline-flex items-center rounded border px-1 py-0.5 text-xs";
/** A graded copy's chip (a button on the stock row): its grade, in teal. */
export const GRADE_CHIP = `${CHIP_BASE} bg-pick-teal border-pick-teal-rule text-pick-teal-ink`;
const NOTE_CHIP = `${CHIP_BASE} bg-pick-blue border-pick-blue-rule text-pick-blue-ink`;

/**
 * NEO-844 — one icon-only chip when any of the card's in-stock copies has a
 * note, for `FeatureBadges`' `chips`: its title is the note, or the notes one
 * per line, and a reader hears "Has a note".
 */
export function noteChips(copies: readonly Copy[] | undefined): ReactNode[] {
  const notes = noteTexts(copies);
  if (notes.length === 0) return [];
  return [
    <span key="note" className={NOTE_CHIP} title={notes.join("\n")}>
      <ChatBubbleBottomCenterTextIcon aria-hidden="true" className="h-3.5 w-3.5" />
      <span className="sr-only">Has a note</span>
    </span>,
  ];
}
