import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import {
  ATTRIBUTE_TAG_NAME_MAX,
  normalizeTagName,
  normalizeTagToken,
} from "../../../../convex/lib/attributeTags";
import TagChipSelect from "../../TagChipSelect";
import { chipChoiceLabel } from "../../tag-chip-choices";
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
 * checklist that carry it, what the answer covers (every card in NeonBinder,
 * Jason, 2026-12-07: "Global, and say so"), a Name field (Enter saves), a
 * picker to match one of NB's chips instead (Jason: "Yes, offer chips too")
 * and "Drop from listings".
 * Each write is a `requireAdmin` mutation that also rebuilds the open card's
 * title and description and schedule the rest of the leaf, so after they
 * resolve there is nothing to refresh: attention re-derives and the block
 * leaves. A refusal ("NeonBinder already knows that tag…") is the server's own
 * sentence, shown under the block.
 */

/** The name counter shows from here: close enough to the limit to be worth saying. */
export const NAME_COUNTER_FROM = 30;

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
          ? "No name yet, so they print in the title as they are."
          : "No name yet, so it prints in the title as it is."}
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
  // NEO-915 (interim, assignment 4 rebuilds this tile): one `save` takes the
  // name, the chip, or neither; an unknown tag has no row, so nothing to keep.
  const saveTag = useMutation(api.attributeTags.save);
  const write = useTidyWrite();
  const answered = useAnswered();
  const [draft, setDraft] = useState("");
  const [chip, setChip] = useState("");
  const [doing, setDoing] = useState<"save" | "map" | "drop" | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const chipRef = useRef<HTMLSelectElement | null>(null);
  const alertId = useId();
  const counterId = useId();
  const carrying = cardsCarryingTag(leafCards, token);
  const typed = draft.trim().length;
  const counterShown = typed >= NAME_COUNTER_FROM;

  // Another tag still waits on this card: the walk keeps focus where the
  // operator is, and it moves to that tag's Name field. The last one hands
  // over to the walk (Save & next).
  const finish = (announcement: string) => {
    if (nextToken === undefined) {
      inputRef.current?.blur();
      answered(announcement, { tag: true });
      return;
    }
    focusInput(nextToken);
    answered(announcement, { keepFocus: true, tag: true });
  };

  const run = async (kind: "save" | "map" | "drop", fn: () => Promise<unknown>) => {
    setDoing(kind);
    try {
      return await write.run(fn, "Didn't save, try again.");
    } finally {
      setDoing(null);
    }
  };

  const save = async () => {
    const name = normalizeTagName(draft);
    if (!name.ok) {
      setRefusal(name.message);
      inputRef.current?.focus();
      return;
    }
    setRefusal(null);
    const ok = await run("save", () => saveTag({ token, name: name.name, cardId: row._id }));
    if (ok) finish(`Named ${token}: ${name.name}.`);
  };

  const matchChip = async () => {
    if (chip === "") {
      setRefusal("Pick a chip to match.");
      chipRef.current?.focus();
      return;
    }
    setRefusal(null);
    const ok = await run("map", () => saveTag({ token, chip, cardId: row._id }));
    if (ok) finish(`Matched ${token} to ${chipChoiceLabel(chip)}.`);
  };

  const dropIt = async () => {
    setRefusal(null);
    const ok = await run("drop", () => saveTag({ token, cardId: row._id }));
    if (ok) finish(`Dropped ${token} from listings.`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An Enter that confirms an IME composition is not a save.
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void save();
  };

  const error = refusal ?? write.error;
  // The count joins the error in what the Name field is described by.
  const nameDescribedBy =
    [counterShown ? counterId : null, error ? alertId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="grid min-w-0 gap-2 border-t border-rule-strong pt-2 first-of-type:border-t-0 first-of-type:pt-0">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="rounded border border-control bg-chip px-2 py-0.5 text-xs text-ink-2 wrap-anywhere">
          {token}
        </span>
        {carrying.count > 0 && (
          <p className="min-w-0 text-xs text-ink-2 wrap-anywhere">
            {`On ${carrying.count} ${carrying.count === 1 ? "card" : "cards"} in this set: ${carrying.text}.`}
          </p>
        )}
      </div>
      <p className="text-xs text-ink-2 wrap-anywhere">{`Applies to ${token} on every card in NeonBinder.`}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1">
          <span className="flex items-baseline justify-between gap-2 text-xs text-ink-2">
            <span>Name</span>
            {counterShown && (
              <span
                id={counterId}
                className={`tabular-nums ${typed > ATTRIBUTE_TAG_NAME_MAX ? "text-neon-pink-text" : "text-ink-2"}`}
              >
                {`${typed} of ${ATTRIBUTE_TAG_NAME_MAX}`}
              </span>
            )}
          </span>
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
            aria-describedby={nameDescribedBy}
            aria-label={`Name for ${token}`}
            className="w-full min-w-0 p-1.5 text-sm"
          />
        </label>
        <NeonButton
          variant="primary"
          size="1"
          type="button"
          aria-label={doing === "save" ? `Saving name for ${token}` : `Save name for ${token}`}
          aria-disabled={write.busy || undefined}
          onClick={() => {
            if (write.busy) return;
            void save();
          }}
        >
          {doing === "save" ? "Saving…" : "Save"}
        </NeonButton>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 gap-1">
          <span className="text-xs text-ink-2">Or match a chip</span>
          <TagChipSelect
            selectRef={chipRef}
            value={chip}
            placeholder="Pick a chip"
            disabled={write.busy}
            invalid={Boolean(error)}
            describedBy={error ? alertId : undefined}
            aria-label={`Or match a chip for ${token}`}
            onChange={(next) => {
              setChip(next);
              setRefusal(null);
              write.clearError();
            }}
          />
        </label>
        <NeonButton
          variant="primary"
          outline
          size="1"
          type="button"
          aria-label={doing === "map" ? `Matching chip for ${token}` : `Match chip for ${token}`}
          aria-disabled={write.busy || undefined}
          onClick={() => {
            if (write.busy) return;
            void matchChip();
          }}
        >
          {doing === "map" ? "Matching…" : "Match"}
        </NeonButton>
        <NeonButton
          variant="secondary"
          outline
          size="1"
          type="button"
          className={`${WRAP_LABEL_CLASS} sm:ml-auto`}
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
