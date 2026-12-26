import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { cardSubject, setLabel, variantLabel } from "@/app/collection/final/data/labels";
import { variantWords } from "@/lib/collection/variant-words";

/**
 * How the admin photo screens name a checklist and a card in it (the
 * reference scans page and the shared photo review).
 */

type Refs = Pick<
  NonNullable<FunctionReturnType<typeof api.matchReferences.checklistReferenceSummary>>,
  "set" | "variant"
>;
type CardRef = FunctionReturnType<typeof api.matchReferences.listChecklistReferences>["page"][number]["card"];

/** A version's words, as the collection says them ("Gold Refractor", "Base"). */
export function versionWords(variant: NonNullable<Refs["variant"]>): string {
  return variantLabel(variantWords({ ...variant, insertName: variant.insert?.name ?? null }));
}

/** "2024 Topps Chrome Gold Refractor", said as the collection says it. */
export function checklistTitle({ set, variant }: Refs): string {
  return [set ? setLabel(set) : "", variant ? versionWords(variant) : ""].filter(Boolean).join(" ");
}

/** "#13 Elly De La Cruz, Sliding variation". */
export function cardName(card: CardRef): string {
  const name = [`#${card.cardNumber}`, cardSubject(card)].filter(Boolean).join(" ");
  return card.cardVariation ? `${name}, ${card.cardVariation} variation` : name;
}
