import { useId, useImperativeHandle, useMemo, useRef, type KeyboardEvent, type Ref } from "react";
import { Autocomplete, focusWithoutOpening } from "@/components/primitives/Autocomplete";
import { Input } from "@/components/primitives";
import { ATTRIBUTE_TAG_NAME_MAX } from "@/convex/lib/attributeTags";

/**
 * NEO-915 — a tag's chip and name, the two fields Catalog → Tags and the Tidy Up
 * unknown-tag tile both edit, and the one chip field inside them.
 *
 * Jason, 2026-12-19: "Chip here should be a free text field maxing at say 4
 * characters. These can duplicate so it is important that these are just free
 * text, though we could use type ahead so the user can see if another tag is
 * already using that chip."
 *
 * ## The chip field
 * The shared `Autocomplete`, in its `enterKeepsTyped` mode: what is typed is the
 * answer and the list only suggests. A suggestion is the chip and the tags that
 * already use it ("CO, HC"; case is ignored, so "Co" and "CO" are one chip). It
 * is taken only by a click, or by an arrow key and then Enter. Enter on typed
 * text, Tab and leaving the field all keep the text as typed and never swap in
 * a suggestion the admin did not pick. The field's own tag is left out of its
 * "used by" list, so a chip nobody else uses suggests nothing.
 *
 * Whether the text is a valid chip is the caller's check (`normalizeTagChip`,
 * the server's own function): this field never truncates or refuses a key.
 *
 * ## The pair
 * Chip (narrow) beside Name, each with its refusal directly under it, in the
 * order a reader meets them on a phone (chip, its refusal, name, its refusal)
 * and on a wide screen (both fields, then the refusals). The caller owns Enter
 * and Escape (`onKeyDown` on the pair); an Enter the combobox used to take a
 * suggestion arrives already prevented, so the caller can tell.
 */

/** The name counter shows from here: close enough to the limit to be worth saying. */
export const NAME_COUNTER_FROM = 30;

/** What a suggestion needs of a listed tag. */
export interface TagChipSource {
  token: string;
  meaning: { chip?: string };
}

/** One suggested chip: its text (as first seen) and the tags that use it. */
export interface ChipSuggestion {
  chip: string;
  tokens: string[];
}

/**
 * The chips already on the list that start with what was typed (ignoring case),
 * each with the tags that use it, `ownToken` left out. Blank text suggests
 * nothing. In list order, so the order is stable while typing.
 */
export function chipSuggestions(
  tags: ReadonlyArray<TagChipSource> | undefined,
  typed: string,
  ownToken: string,
): ChipSuggestion[] {
  const want = typed.trim().toLowerCase();
  if (want === "" || !tags) return [];
  const byChip = new Map<string, ChipSuggestion>();
  for (const tag of tags) {
    const chip = tag.meaning.chip;
    if (chip === undefined || tag.token === ownToken) continue;
    const key = chip.toLowerCase();
    if (!key.startsWith(want)) continue;
    const found = byChip.get(key);
    if (found) found.tokens.push(tag.token);
    else byChip.set(key, { chip, tokens: [tag.token] });
  }
  return [...byChip.values()];
}

export function TagChipField({
  value,
  onChange,
  tags,
  ownToken,
  label,
  busy = false,
  invalid,
  describedBy,
  className,
}: {
  value: string;
  onChange: (chip: string) => void;
  tags: ReadonlyArray<TagChipSource> | undefined;
  /** The tag being edited: it does not count as "using" the chip. */
  ownToken: string;
  /** The field's accessible name. */
  label: string;
  /** A write is in flight: the text holds still but the field keeps focus. */
  busy?: boolean;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
}) {
  const items = useMemo(
    () => (busy ? [] : chipSuggestions(tags, value, ownToken)),
    [tags, value, ownToken, busy],
  );
  return (
    <Autocomplete<ChipSuggestion>
      query={value}
      onQueryChange={(next) => {
        if (!busy) onChange(next);
      }}
      items={items}
      getKey={(s) => s.chip.toLowerCase()}
      getLabel={(s) => s.chip}
      getDescription={(s) => `Used by ${s.tokens.join(", ")}`}
      descriptionBelow
      // A pick is a deliberate click or arrow + Enter; it puts that chip in the field.
      onSelect={(s) => onChange(s.chip)}
      label={label}
      hideWhenEmpty
      enterKeepsTyped
      selectOnFocus
      invalid={invalid}
      describedBy={describedBy}
      inputGeometryClassName="px-3 py-1.5 text-sm"
      className={className}
    />
  );
}

/** What a caller can ask of the pair. */
export interface TagMeaningFieldsHandle {
  focusChip: () => void;
  focusName: () => void;
}

/** The pair: Chip (narrow) and Name, each with its refusal under it. */
export function TagMeaningFields({
  ref,
  token,
  tags,
  chip,
  name,
  onChipChange,
  onNameChange,
  chipError,
  nameError,
  busy,
  onKeyDown,
}: {
  ref?: Ref<TagMeaningFieldsHandle>;
  token: string;
  tags: ReadonlyArray<TagChipSource> | undefined;
  chip: string;
  name: string;
  onChipChange: (chip: string) => void;
  onNameChange: (name: string) => void;
  chipError: string | null;
  nameError: string | null;
  busy: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}) {
  const chipWrapRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const chipErrorId = useId();
  const nameErrorId = useId();
  const counterId = useId();

  useImperativeHandle(ref, () => ({
    // A focus handed back by code never opens the suggestions.
    focusChip: () => focusWithoutOpening(chipWrapRef.current?.querySelector("input")),
    focusName: () => focusWithoutOpening(nameRef.current),
  }));

  const typed = name.trim().length;
  const counterShown = typed >= NAME_COUNTER_FROM;
  // The count joins the error in what the Name field is described by, so a screen
  // reader reaching the field hears "34 of 40" without a live region chattering.
  const nameDescribedBy =
    [counterShown ? counterId : null, nameError ? nameErrorId : null].filter(Boolean).join(" ") ||
    undefined;

  return (
    <div
      onKeyDown={onKeyDown}
      className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-1.5 sm:grid-cols-[8rem_minmax(0,1fr)]"
    >
      <div className="grid min-w-0 gap-1 sm:order-1">
        <span className="text-xs text-ink-2">Chip</span>
        <div ref={chipWrapRef}>
          <TagChipField
            value={chip}
            onChange={onChipChange}
            tags={tags}
            ownToken={token}
            label={`Chip for tag ${token}`}
            busy={busy}
            invalid={Boolean(chipError)}
            describedBy={chipError ? chipErrorId : undefined}
          />
        </div>
      </div>
      <p
        id={chipErrorId}
        role="alert"
        className="text-sm text-neon-pink-text wrap-anywhere empty:hidden sm:order-3 sm:col-span-2"
      >
        {chipError}
      </p>
      <div className="grid min-w-0 gap-1 sm:order-2">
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
          ref={nameRef}
          type="text"
          value={name}
          readOnly={busy}
          aria-label={`Name for tag ${token}`}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameDescribedBy}
          className="w-full min-w-0 px-3 py-1.5 text-sm"
          onChange={(e) => onNameChange(e.target.value)}
        />
      </div>
      <p
        id={nameErrorId}
        role="alert"
        className="text-sm text-neon-pink-text wrap-anywhere empty:hidden sm:order-4 sm:col-span-2"
      >
        {nameError}
      </p>
    </div>
  );
}
