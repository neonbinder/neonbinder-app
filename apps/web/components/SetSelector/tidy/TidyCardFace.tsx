import { useMemo, useRef, useState } from "react";
import { ArrowUpTrayIcon } from "@heroicons/react/24/outline";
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
import type { AttributeTagMap } from "../../../convex/lib/attributeTags";
import {
  STOCK_PHOTO_ACCEPT,
  useCatalogPhotoTarget,
  useStockPhotos,
} from "../../modules/PhotoPairField/CatalogPhotosField";
import { putWords } from "../../modules/PhotoPairField/LivePhotoPairField";
import { writeErrorMessage } from "../../../app/collection/final/data/store";

/** Windows at most this tall draw the small card (`CardFace` `sm`). */
export const SHORT_VIEWPORT = "(max-height: 720px)";

/**
 * NEO-645 callout 1 — the drawn card at the top of the walk.
 *
 * Adapts a checklist row plus `cardContext`'s names into the collection's view
 * model `Card` (the shape `toCard` builds in `app/collection/final/data/
 * convexStore.ts`) and draws it with `CardFace`. The photo it shows is the
 * card's stock photo (NEO-381), else its old `imageUrls`, else the drawn face.
 *
 * The face is a button (NEO-381): it opens the file picker, and the photo
 * picked becomes the card's stock photo on the side the face shows (the back
 * only when the face shows a back and no front). It saves exactly as the stock
 * photo box in "More about this card" does (`useCatalogPhotoTarget`), says so
 * in the box's words, and the box shows the new photo through the same query.
 * A native button owns Enter, so Enter on it never means Save & next
 * (`useTidyKeys`).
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
  knownTags,
}: {
  knownTags?: AttributeTagMap;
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
    const traits = cardTraits({ attributes: row.attributes }, knownTags);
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
  }, [row, context, setName, season, variantName, variantKind, knownTags]);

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

  // The side the face shows: its front, else its back; a card with no photo takes a front.
  const side = photo?.back && !photo.front ? "back" : "front";
  const target = useCatalogPhotoTarget(row._id, stock);
  const input = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  // As the box's Add: nothing to do while the stock photos load or a save runs.
  const held = busy || stock === undefined;

  const upload = async (file: File) => {
    const words = putWords([side]);
    setBusy(true);
    setError(null);
    setStatus(words.doing);
    try {
      const undo = await target.put(side, file);
      setStatus(words.done(!!undo));
    } catch (e) {
      setStatus("");
      setError(writeErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid max-w-36 justify-items-center sm:justify-items-start">
      <button
        type="button"
        aria-label={`Upload a new ${side} stock photo for card #${row.cardNumber}`}
        aria-disabled={held || undefined}
        className="group relative block cursor-pointer rounded-md focus-outline aria-disabled:cursor-progress"
        onClick={() => {
          if (!held) input.current?.click();
        }}
      >
        <CardFace model={model} size={short ? "sm" : "md"} photo={photo} label={label} />
        {/* Under the pointer or the keyboard, the face says it takes a photo. */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-1.5 bottom-1.5 flex size-7 items-center justify-center rounded-full border border-selection bg-raised text-neon-blue-text opacity-0 shadow-md group-hover:opacity-100 group-focus-visible:opacity-100 motion-safe:transition-opacity"
        >
          <ArrowUpTrayIcon className="size-4" />
        </span>
      </button>
      <input
        ref={input}
        type="file"
        accept={STOCK_PHOTO_ACCEPT}
        className="sr-only"
        // The face opens it; it stays out of the Tab order.
        tabIndex={-1}
        aria-label={`${side === "front" ? "Front" : "Back"} stock photo file for card #${row.cardNumber}`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(file);
        }}
      />
      {/* Mounted from the start, so a screen reader announces what lands in them. */}
      <p className="text-xs text-ink-3 not-empty:mt-1" role="status">
        {status}
      </p>
      <p className="text-xs text-neon-pink-text not-empty:mt-1" role="alert">
        {error ?? ""}
      </p>
    </div>
  );
}
