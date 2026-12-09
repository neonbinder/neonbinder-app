import type { FunctionReturnType } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import { api } from "../../../convex/_generated/api";
import type { deriveCardAttention, TitleDrops } from "../../../convex/features/cardAttention";
import type { AttributeTagMap } from "../../../convex/lib/attributeTags";
import type { CardChecklistRow } from "../card-checklist-row";

/** A `getCardChecklist` row. */
export type TidyRow = CardChecklistRow;

/** `tidyCards.cardContext`: undefined while loading, null when the card is gone. */
export type TidyCardContext = FunctionReturnType<typeof api.tidyCards.cardContext>;

export type TidyAttention = ReturnType<typeof deriveCardAttention>;

export type TidyTileProps = {
  row: TidyRow;
  /** undefined = loading, null = card gone. */
  context: TidyCardContext | undefined;
  attention: TidyAttention;
  /** The checklist the walk is on. */
  leafId: Id<"selectorOptions">;
  sportId: Id<"selectorOptions"> | undefined;
  /** The whole leaf, for Apply-to-all candidates (the client proposes, the server checks). */
  leafCards: readonly TidyRow[];
  /** For copy, e.g. the title tile. */
  setName: string;
  /**
   * NEO-639 (decision A): the checklist's own team default is "No Team". Optional:
   * a tile rendered alone reads it as the set having no such answer.
   */
  setNoTeam?: boolean;
  /**
   * NEO-711: the checklist's own "Drop Team / Drop Number when necessary"
   * settings, read live from its row (`titleDropsOf(metadata)`). The Title
   * tile's chips show them pressed. Omitted (a tile rendered alone): no chips.
   */
  titleDrops?: TitleDrops;
  /**
   * NEO-743: the card-tag vocabulary (`api.attributeTags.list`), read once by the
   * walk's host. The drawer fields in "More about this card" name a tag pill's
   * hover with it. Omitted: every tag reads as unknown.
   */
  knownTags?: AttributeTagMap;
};
