import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { normalizeTagName, normalizeTagToken } from "../../../../convex/lib/attributeTags";
import { Input } from "../../../primitives/Input";
import NeonButton from "../../../modules/NeonButton";
import { useAnswered } from "../answered";
import { useTidyWrite } from "../parts/tidy-write";
import TidyTile, { WRAP_LABEL_CLASS } from "../TidyTile";
import type { TidyRow, TidyTileProps } from "../tile-types";

/**
 * NEO-743 (Jason, 2026-12-07: "Tidy Up should present an unknown tag to the
 * admin to define. They should have the option to fill in a name for it or drop
 * it from the listings.") — "Card tag".
 *
 * Blue, never pink: an undefined tag still prints in the title as it always
 * did, so nothing is blocked and Save & next simply moves on. Read live from
 * the data (`unknownTag` item of `deriveCardAttention`, fed by the one
 * `api.attributeTags.list` subscription), never stored: the tile, and the card's
 * place in the walk, go the moment the vocabulary has a row for the token,
 * wherever it was written (this tile or Admin → Tags).
 *
 * One block per unknown tag on the card: the token, the cards of this
 * checklist that carry it, a Name field (Enter saves) and "Drop from listings".
 * Both writes are `requireAdmin` mutations that also rebuild the open card's
 * title and description and schedule the rest of the leaf, so after they
 * resolve there is nothing to refresh: attention re-derives and the block
 * leaves. A refusal ("NeonBinder already knows that tag…") is the server's own
 * sentence, shown under the block.
 */

/** The cards of the checklist named under a tag; the rest are counted. */
export const TAG_CARDS_SHOWN = 5;

/** "#12 Jose Abreu, #14 Mike Trout and 3 more" for the cards carrying `token`. */
export function cardsCarryingTag(cards: readonly TidyRow[], token: string): { count: number; text: string } {
  const want = normalizeTagToken(token);
  const carrying = cards.filter((c) => (c.attributes ?? []).some((a) => normalizeTagToken(a) === want));
  const shown = carrying.slice(0, TAG_CARDS_SHOWN).map((c) => {
    const name = c.cardName?.trim();
    return name ? `#${c.cardNumber} ${name}` : `#${c.cardNumber}`;
  });
  const more = carrying.length - shown.length;
  const text = more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
  return { count: carrying.length, text };
}

export default function UnknownTagTile({ row, attention, leafCards }: TidyTileProps) {
  const item = attention.items.find((i) => i.kind === "unknownTag");
  if (!item || item.kind !== "unknownTag") return null;
  const plural = item.tokens.length > 1;
  return <UnknownTagBlocks row={row} tokens={item.tokens} leafCards={leafCards} plural={plural} />;
}

function UnknownTagBlocks({
  row,
  tokens,
  leafCards,
  plural,
}: {
  row: TidyRow;
  tokens: readonly string[];
  leafCards: readonly TidyRow[];
  plural: boolean;
}) {
  // Each block's Name field, so an answered block can hand focus to the next
  // one that is still waiting (the block it was typed in is about to go).
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const register = useCallback((token: string, el: HTMLInputElement | null) => {
    if (el) inputs.current.set(token, el);
    else inputs.current.delete(token);
  }, []);
  const focusInput = useCallback((token: string) => inputs.current.get(token)?.focus(), []);
  return (
    <TidyTile heading={plural ? "Card tags" : "Card tag"} level="check">
      <p className="text-sm text-ink-2">
        {plural
          ? "These tags have no name yet, so they print in the title as they are. Name them, or drop them from the listings."
          : "This tag has no name yet, so it prints in the title as it is. Name it, or drop it from the listings."}
      </p>
      {tokens.map((token, i) => (
        <TagBlock
          key={token}
          token={token}
          // The next block still waiting once this one is answered, else the
          // nearest one before it; none when this is the card's last one.
          nextToken={tokens[i + 1] ?? tokens[i - 1]}
          row={row}
          leafCards={leafCards}
          register={register}
          focusInput={focusInput}
        />
      ))}
    </TidyTile>
  );
}

function TagBlock({
  token,
  nextToken,
  row,
  leafCards,
  register,
  focusInput,
}: {
  token: string;
  nextToken: string | undefined;
  row: TidyRow;
  leafCards: readonly TidyRow[];
  register: (token: string, el: HTMLInputElement | null) => void;
  focusInput: (token: string) => void;
}) {
  const define = useMutation(api.attributeTags.define);
  const drop = useMutation(api.attributeTags.drop);
  const write = useTidyWrite();
  const answered = useAnswered();
  const [draft, setDraft] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const alertId = useId();
  const carrying = cardsCarryingTag(leafCards, token);

  // Another tag still waits on this card: the walk keeps focus where the
  // operator is, and it moves to that tag's Name field. The last one hands
  // over to the walk (Save & next).
  const finish = (announcement: string) => {
    if (nextToken === undefined) {
      inputRef.current?.blur();
      answered(announcement);
      return;
    }
    focusInput(nextToken);
    answered(announcement, { keepFocus: true });
  };

  const save = async () => {
    const name = normalizeTagName(draft);
    if (!name.ok) {
      setRefusal(name.message);
      inputRef.current?.focus();
      return;
    }
    setRefusal(null);
    const ok = await write.run(
      () => define({ token, name: name.name, cardId: row._id }),
      "Didn't save, try again.",
    );
    if (ok) finish(`Named ${token}: ${name.name}.`);
  };

  const dropIt = async () => {
    setRefusal(null);
    const ok = await write.run(() => drop({ token, cardId: row._id }), "Didn't save, try again.");
    if (ok) finish(`Dropped ${token} from listings.`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An Enter that confirms an IME composition is not a save.
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void save();
  };

  const error = refusal ?? write.error;
  return (
    <div className="grid min-w-0 gap-2 border-t border-rule-strong pt-2 first-of-type:border-t-0 first-of-type:pt-0">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="rounded border border-neon-orange-text/50 bg-neon-orange/15 px-2 py-0.5 text-xs text-neon-orange-text wrap-anywhere">
          {token}
        </span>
        {carrying.count > 0 && (
          <p className="min-w-0 text-xs text-ink-2 wrap-anywhere">
            {`On ${carrying.count} ${carrying.count === 1 ? "card" : "cards"} here: ${carrying.text}.`}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          bare
          ref={(el: HTMLInputElement | null) => {
            inputRef.current = el;
            register(token, el);
          }}
          type="text"
          value={draft}
          placeholder="What it stands for"
          onChange={(e) => {
            setDraft(e.target.value);
            setRefusal(null);
            write.clearError();
          }}
          onKeyDown={onKeyDown}
          readOnly={write.busy}
          aria-busy={write.busy || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? alertId : undefined}
          aria-label={`Name for ${token}`}
          className="min-w-0 flex-1 p-1.5 text-sm"
        />
        <NeonButton
          variant="primary"
          size="1"
          type="button"
          aria-label={write.busy ? `Saving name for ${token}` : `Save name for ${token}`}
          aria-disabled={write.busy || undefined}
          onClick={() => {
            if (write.busy) return;
            void save();
          }}
        >
          {write.busy ? "Saving…" : "Save"}
        </NeonButton>
        <NeonButton
          variant="secondary"
          outline
          size="1"
          type="button"
          className={WRAP_LABEL_CLASS}
          aria-label={`Drop from listings: ${token}`}
          aria-disabled={write.busy || undefined}
          onClick={() => {
            if (write.busy) return;
            void dropIt();
          }}
        >
          Drop from listings
        </NeonButton>
      </div>
      <p id={alertId} role="alert" className="text-xs text-neon-pink-text empty:hidden">
        {error}
      </p>
    </div>
  );
}
