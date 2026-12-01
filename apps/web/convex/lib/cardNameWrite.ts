/**
 * NEO-645 — a card's name as a write stores it: cleansed like every external
 * name (junk and control characters out, composed, whitespace collapsed) and
 * held to a player name's length. A fixed message, so the refusal never echoes
 * what was typed. NEO-706 moved it here so the Tidy Up name edit shares it with
 * the card writes in `selectorOptions.ts`.
 */
import { ConvexError } from "convex/values";
import { MAX_PLAYER_NAME_LENGTH } from "../../lib/players/name-limits";
import { cleanseExternalName } from "../../lib/entities/cleanse-name";

export const CARD_NAME_TOO_LONG = `A card name can be at most ${MAX_PLAYER_NAME_LENGTH} characters.`;

export function cleanCardNameForWrite(raw: string): string {
  // Refused before cleansing, so a huge paste never reaches the cleanser.
  if (raw.length > MAX_PLAYER_NAME_LENGTH * 4) throw new ConvexError(CARD_NAME_TOO_LONG);
  const name = cleanseExternalName(raw);
  if (name.length > MAX_PLAYER_NAME_LENGTH) throw new ConvexError(CARD_NAME_TOO_LONG);
  return name;
}
