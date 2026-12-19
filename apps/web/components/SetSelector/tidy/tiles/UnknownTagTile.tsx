import { useCallback, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import {
  normalizeTagChip,
  normalizeTagName,
  normalizeTagToken,
} from "../../../../convex/lib/attributeTags";
import NeonButton from "../../../modules/NeonButton";
import {
  NAME_COUNTER_FROM,
  TagMeaningFields,
  type TagChipSource,
  type TagMeaningFieldsHandle,
} from "../../TagChipField";
import { useAnswered } from "../answered";
import { useTidyWrite } from "../parts/tidy-write";
import TidyTile, { WRAP_LABEL_CLASS } from "../TidyTile";
import type { TidyRow, TidyTileProps } from "../tile-types";

/**
 * NEO-743 (Jason, 2026-12-07: "Tidy Up should present an unknown tag to the
 * admin to define. They should have the option to fill in a name for it or drop
 * it from the listings.") — "Card tag".
 *
 * NEO-915 (Jason, 2026-12-19: "If a tag has no name and no chip then it is
 * dropped. If a tag has a chip then we show it in the attributes under that
 * chip [...] If a tag has a name then it is printed in the description."): the
 * block takes a Chip (free text, at most 4 characters, suggestions of the chips
 * already in use) and a Name, with ONE Save, and "Drop from listings". Save with
 * both blank is refused here, because saving no chip and no name is the same
 * as dropping the tag from every listing; "Drop from listings" is the
 * deliberate way to say that.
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
 * Jason, 2026-12-07: "Global, and say so"), the Chip and Name fields (Enter in
 * either saves, and in Chip it keeps what was typed) and the two buttons.
 * Each write is a `requireAdmin` mutation that also rebuilds the open card's
 * title and description and schedule the rest of the leaf, so after they
 * resolve there is nothing to refresh: attention re-derives and the block
 * leaves. A refusal ("NeonBinder already uses SP for its own chip...") is the
 * server's own sentence, shown under the field it is about.
 */

export { NAME_COUNTER_FROM };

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
  // The chips in use, for the Chip field's suggestions. Every block reads the one
  // subscription the walk already holds.
  const rows = useQuery(api.attributeTags.list, {}) as TagChipSource[] | undefined;
  const tags = useMemo(() => (Array.isArray(rows) ? rows : undefined), [rows]);
  // Each block's fields, so an answered block can hand focus to the next
  // one that is still waiting (the block it was typed in is about to go).
  const fields = useRef(new Map<string, TagMeaningFieldsHandle>());
  const register = useCallback((token: string, handle: TagMeaningFieldsHandle | null) => {
    if (handle) fields.current.set(token, handle);
    else fields.current.delete(token);
  }, []);
  const focusFields = useCallback((token: string) => fields.current.get(token)?.focusChip(), []);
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
          tags={tags}
          register={register}
          focusFields={focusFields}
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
  tags,
  register,
  focusFields,
}: {
  token: string;
  nextToken: string | undefined;
  row: TidyRow;
  leafCards: readonly TidyRow[];
  tags: ReadonlyArray<TagChipSource> | undefined;
  register: (token: string, handle: TagMeaningFieldsHandle | null) => void;
  focusFields: (token: string) => void;
}) {
  const saveTag = useMutation(api.attributeTags.save);
  const write = useTidyWrite();
  const answered = useAnswered();
  const [chip, setChip] = useState("");
  const [name, setName] = useState("");
  const [doing, setDoing] = useState<"save" | "drop" | null>(null);
  // Which field a refusal sits under. `null` field: neither's own (both blank).
  const [refusal, setRefusal] = useState<{ field: "chip" | "name" | "both"; message: string } | null>(null);
  const blockRef = useRef<HTMLDivElement | null>(null);
  const fieldsRef = useRef<TagMeaningFieldsHandle | null>(null);
  const carrying = cardsCarryingTag(leafCards, token);

  // Another tag still waits on this card: the walk keeps focus where the
  // operator is, and it moves to that tag's Chip field. The last one hands
  // over to the walk (Save & next).
  const finish = (announcement: string) => {
    if (nextToken === undefined) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && blockRef.current?.contains(active)) active.blur();
      answered(announcement, { tag: true });
      return;
    }
    focusFields(nextToken);
    answered(announcement, { keepFocus: true, tag: true });
  };

  const run = async (kind: "save" | "drop", fn: () => Promise<unknown>) => {
    setDoing(kind);
    try {
      return await write.run(fn, "Didn't save, try again.");
    } finally {
      setDoing(null);
    }
  };

  const save = async () => {
    // The server's own checks, so a refusal reads the same wherever it comes from.
    let chipValue: string | undefined;
    let nameValue: string | undefined;
    if (chip.trim() !== "") {
      const checked = normalizeTagChip(chip);
      if (!checked.ok) {
        setRefusal({ field: "chip", message: checked.message });
        fieldsRef.current?.focusChip();
        return;
      }
      chipValue = checked.chip;
    }
    if (name.trim() !== "") {
      const checked = normalizeTagName(name);
      if (!checked.ok) {
        setRefusal({ field: "name", message: checked.message });
        fieldsRef.current?.focusName();
        return;
      }
      nameValue = checked.name;
    }
    if (chipValue === undefined && nameValue === undefined) {
      setRefusal({
        field: "both",
        message: "Add a chip or a name. To leave the tag out of listings, use Drop from listings.",
      });
      fieldsRef.current?.focusChip();
      return;
    }
    setRefusal(null);
    const ok = await run("save", () =>
      saveTag({
        token,
        ...(chipValue !== undefined ? { chip: chipValue } : {}),
        ...(nameValue !== undefined ? { name: nameValue } : {}),
        cardId: row._id,
      }),
    );
    if (ok) finish(`Saved ${token}.`);
    else fieldsRef.current?.focusChip();
  };

  const dropIt = async () => {
    setRefusal(null);
    const ok = await run("drop", () => saveTag({ token, cardId: row._id }));
    if (ok) finish(`Dropped ${token} from listings.`);
  };

  // A server refusal sits under the field the admin filled: the chip when there
  // is one (the field most refusals are about), else the name.
  const serverField: "chip" | "name" = chip.trim() !== "" ? "chip" : "name";
  const chipError =
    refusal && refusal.field !== "name"
      ? refusal.message
      : write.error && serverField === "chip"
        ? write.error
        : null;
  const nameError =
    refusal?.field === "name" ? refusal.message : write.error && serverField === "name" ? write.error : null;

  return (
    <div
      ref={blockRef}
      className="grid min-w-0 gap-2 border-t border-rule-strong pt-2 first-of-type:border-t-0 first-of-type:pt-0"
      onKeyDown={(e) => {
        // An Enter the Chip list used for a pick is spent; one that confirms an
        // IME composition is not a save.
        if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing) return;
        if (!(e.target instanceof HTMLInputElement)) return;
        e.preventDefault();
        if (!write.busy) void save();
      }}
    >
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
      <TagMeaningFields
        ref={(handle) => {
          fieldsRef.current = handle;
          register(token, handle);
          return () => {
            fieldsRef.current = null;
            register(token, null);
          };
        }}
        token={token}
        tags={tags}
        chip={chip}
        name={name}
        busy={write.busy}
        chipError={chipError}
        nameError={nameError}
        onChipChange={(next) => {
          setChip(next);
          setRefusal(null);
          write.clearError();
        }}
        onNameChange={(next) => {
          setName(next);
          setRefusal(null);
          write.clearError();
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <NeonButton
          variant="primary"
          size="1"
          type="button"
          aria-label={doing === "save" ? `Saving tag ${token}` : `Save tag ${token}`}
          aria-disabled={write.busy || undefined}
          onClick={() => {
            if (write.busy) return;
            void save();
          }}
        >
          {doing === "save" ? "Saving…" : "Save"}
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
    </div>
  );
}
