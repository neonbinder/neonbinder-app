import { useId, useState } from "react";
import { useQuery } from "convex/react";
import { ChevronDownIcon } from "@heroicons/react/16/solid";
import { api } from "../../../../convex/_generated/api";
import NeonButton from "../../../modules/NeonButton";
import {
  CardDetailFields,
  MORE_ABOUT_SECTIONS,
  useFieldToast,
  type CardDetailCard,
} from "../../CardDetailFields";
import TidyTile from "../TidyTile";
import type { TidyTileProps } from "../tile-types";

/**
 * NEO-645 callout 8 — "More about this card".
 *
 * Everything the side panel edits that the walk does not promote to a tile of
 * its own: the same field components, autosaving the same way, collapsed by
 * default. Players, teams and the listing title have tiles, so those sections
 * are not here (`MORE_ABOUT_SECTIONS`). The stock photos are (NEO-381): the
 * drawn card shows them, and they are added and edited here.
 *
 * The disclosure keeps one label, "Card fields"; `aria-expanded` says whether the
 * fields are showing, and its chevron turns over with it.
 *
 * The fields mount only while open, so a collapsed tile subscribes to nothing
 * and holds no second copy of a control the walk already shows.
 */
export default function MoreAboutTile({ row, leafId, sportId, knownTags }: TidyTileProps) {
  const [open, setOpen] = useState(false);
  const fieldsId = useId();

  return (
    <TidyTile
      heading="More about this card"
      level="plain"
      aside={
        <NeonButton
          variant="secondary"
          outline
          size="1"
          type="button"
          aria-expanded={open}
          aria-controls={open ? fieldsId : undefined}
          onClick={() => setOpen((v) => !v)}
        >
          Card fields
          {/* Turns over when the fields open; still under reduced motion. The
              name stays "Card fields", `aria-expanded` says the state. */}
          <ChevronDownIcon
            aria-hidden="true"
            data-open={open}
            className="h-3.5 w-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-150 data-[open=true]:rotate-180"
          />
        </NeonButton>
      }
    >
      {open && (
        <div id={fieldsId}>
          <OpenFields row={row} leafId={leafId} sportId={sportId} knownTags={knownTags} />
        </div>
      )}
    </TidyTile>
  );
}

function OpenFields({
  row,
  leafId,
  sportId,
  knownTags,
}: Pick<TidyTileProps, "row" | "leafId" | "sportId" | "knownTags">) {
  const status = useFieldToast();
  // Same arguments as the checklist's own read, so Convex serves it once.
  const chain = useQuery(api.selectorOptions.getAncestorChain, { id: leafId });
  // The row is a `getCardChecklist` row, a superset of what the panel's card
  // type names; the walk's shared row type only declares the part it reads.
  const card = {
    ...(row as Partial<CardDetailCard>),
    _id: row._id,
    selectorOptionId: leafId,
    cardNumber: row.cardNumber,
    cardName: row.cardName,
    platformData: row.platformData ?? {},
  } as CardDetailCard;

  return (
    <div className="grid gap-2">
      <CardDetailFields
        card={card}
        ancestorChain={chain}
        ancestorSport={chain?.find((c) => c.level === "sport")?.value}
        ancestorSportId={sportId}
        contextOptionId={leafId}
        knownTags={knownTags}
        sections={MORE_ABOUT_SECTIONS}
        status={status}
      />
      <p role="status" aria-live="polite" className="text-xs text-neon-green-text empty:hidden">
        {status.toast}
      </p>
    </div>
  );
}
