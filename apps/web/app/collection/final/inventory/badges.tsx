import { attributeShownText } from "@/convex/lib/cardAttributes";
import { FEATURE_BADGE } from "../../prototypes/p1/ui";
import type { Card, CardFeature } from "../data/types";

type Badge = { label: string; cls: string };

/**
 * NEO-743 — the catalog now hands over every chip as a feature, but the
 * prototype's `FEATURE_BADGE` only knows RC, AU, RELIC, SP and #'d. A feature
 * it lacks gets its own look here, so a new chip can never throw a row.
 * SSP reads as the short print it is; the rest share one calm hue.
 */
const SHORT_PRINT_BADGE = "bg-pick-red border-pick-red-rule text-pick-red-ink";
const CHIP_BADGE = "bg-pick-teal border-pick-teal-rule text-pick-teal-ink";

function badgeOf(token: CardFeature | "NUM"): Badge {
  const known = (FEATURE_BADGE as Partial<Record<string, Badge>>)[token];
  if (known) return known;
  return { label: attributeShownText(token), cls: token === "SSP" ? SHORT_PRINT_BADGE : CHIP_BADGE };
}

/**
 * RC, AU, RELIC, SP and #'d, as the admin checklist row shows them, then the
 * card's other chips (NEO-743). Lives here so the inventory's quantity rows
 * and the collection's checklist rows (`../CardRows`, which re-exports it)
 * draw the same badges without the two row modules importing each other.
 * A card marked SSP carries SP too (a short print is either mark); SP is
 * left off beside SSP so the card shows the one badge.
 */
export function FeatureBadges({ card }: { card: Pick<Card, "features" | "printRun"> }) {
  const features = card.features.includes("SSP") ? card.features.filter((f) => f !== "SP") : card.features;
  const tokens = [...features, ...(card.printRun !== null ? (["NUM"] as const) : [])];
  if (tokens.length === 0) return null;
  return (
    <span className="flex shrink-0 flex-wrap justify-end gap-1">
      {tokens.map((t) => {
        const badge = badgeOf(t);
        return (
          <span key={t} className={`rounded border px-1 py-0.5 text-xs ${badge.cls}`}>
            {badge.label}
          </span>
        );
      })}
    </span>
  );
}
