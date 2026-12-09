import { FEATURE_BADGE } from "../../prototypes/p1/ui";
import type { Card } from "../data/types";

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
export function FeatureBadges({ card }: { card: Pick<Card, "features" | "printRun"> }) {
  const tokens = [...card.features, ...(card.printRun !== null ? (["NUM"] as const) : [])].filter(
    (t) => badgeOf(t) !== undefined,
  );
  if (tokens.length === 0) return null;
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
    </span>
  );
}
