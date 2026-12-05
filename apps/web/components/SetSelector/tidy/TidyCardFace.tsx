import { useMemo } from "react";
import { useMediaQuery } from "../../../src/hooks/useMediaQuery";
import CardFace from "../../../app/collection/prototypes/_shared/CardFace";
import { finishForVariant } from "../../../app/collection/final/data/finish";
import type {
  Card as ModelCard,
  CardFeature,
  VariantKind,
} from "../../../app/collection/final/data/types";
import type { TidyCardContext, TidyRow } from "./tile-types";
import { cardTraits } from "../../../convex/lib/cardAttributes";
import { useStockPhotos } from "../../modules/PhotoPairField/CatalogPhotosField";

/** Windows at most this tall draw the small card (`CardFace` `sm`). */
export const SHORT_VIEWPORT = "(max-height: 720px)";

/**
 * NEO-645 callout 1 — the drawn card at the top of the walk.
 *
 * Adapts a checklist row plus `cardContext`'s names into the collection's view
 * model `Card` (the shape `toCard` builds in `app/collection/final/data/
 * convexStore.ts`) and draws it with `CardFace`. Display only: the photo it
 * shows is the card's stock photo (NEO-381), else its old `imageUrls`, else
 * the drawn face; the upload is in "More about this card" (NEO-646).
 *
 * `context` is undefined while it loads and null when the card is gone; either
 * way the face draws from the row alone (the checklist's own card name stands
 * in for the player), so it never blanks while a lookup runs.
 *
 * `setName`, `season` and `variantName` are optional: the row does not carry
 * them, and a host that has them (the walk header knows the set) passes them so
 * the face prints its set line and finish.
 */
export default function TidyCardFace({
  row,
  context,
  setName = "",
  season = "",
  variantName = null,
  variantKind = "other",
}: {
  row: TidyRow;
  context: TidyCardContext | undefined;
  setName?: string;
  season?: string;
  variantName?: string | null;
  variantKind?: VariantKind;
}) {
  const model = useMemo<ModelCard>(() => {
    const players = (context?.players ?? []).map((p) => ({
      id: p.playerId as string,
      name: p.name,
      ...(p.nameOnCard ? { nameOnCard: p.nameOnCard } : {}),
    }));
    const teams = (context?.teams ?? [])
      .filter((t) => t.onCard)
      .map((t) => ({ id: t.teamId as string, name: t.name, location: "" }));
    const traits = cardTraits({ attributes: row.attributes });
    const features: CardFeature[] = [];
    if (traits.rookie) features.push("RC");
    if (traits.autograph) features.push("AU");
    if (traits.relic) features.push("Relic");
    if (traits.shortPrint) features.push("SP");
    const variant = {
      id: "",
      kind: variantKind,
      name: variantName,
      insertName: null,
      printRun: null,
      order: 0,
      path: { typeId: "", variantId: null, subVariantId: null },
      finish: finishForVariant({ kind: variantKind, name: variantName }),
    };
    return {
      id: row._id as string,
      set: {
        id: "",
        name: setName,
        season,
        year: Number.parseInt(season, 10) || 0,
        brand: { id: "", name: "" },
        sport: { id: "", name: "" },
      },
      variant,
      cardNumber: row.cardNumber,
      players,
      // Until the context lands the checklist's own card name leads the face.
      ...(players.length === 0 && row.cardName.trim() ? { cardName: row.cardName.trim() } : {}),
      teams,
      printRun: row.printRun ?? null,
      features,
      cardVariation: row.cardVariation?.trim() ? row.cardVariation.trim() : null,
      isVariation: false,
      sortOrder: 0,
      finish: variant.finish,
    };
  }, [row, context, setName, season, variantName, variantKind]);

  // NEO-381 — the stock photo first; the old `imageUrls` (nothing writes them now) behind it.
  // Both are the catalog card's pictures, never a collector's: the face says "Stock photo".
  const stock = useStockPhotos(row._id);
  const front = row.imageUrls?.front;
  const back = row.imageUrls?.back;
  const photo =
    stock?.front || stock?.back
      ? { ...stock, source: "catalog" as const }
      : front || back
        ? {
            ...(front ? { front: { imageUrl: front, thumbUrl: front } } : {}),
            ...(back ? { back: { imageUrl: back, thumbUrl: back } } : {}),
            source: "catalog" as const,
          }
        : undefined;

  // Named from the row until the context lands, so it never reads as a blank card.
  const who = model.players.map((p) => p.nameOnCard ?? p.name).join(", ") || row.cardName.trim();
  const label = [`Card #${row.cardNumber}`, who, model.teams.map((t) => t.name).join(", ")]
    .filter(Boolean)
    .join(", ");

  // A short window (a phone on its side, a laptop with the dock up) cannot
  // spare the full-size card: the tiles are what the operator came for.
  const short = useMediaQuery(SHORT_VIEWPORT);

  return <CardFace model={model} size={short ? "sm" : "md"} photo={photo} label={label} />;
}
