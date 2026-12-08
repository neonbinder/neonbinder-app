import type { Ref } from "react";
import { TAG_CHIP_CHOICES, chipChoiceLabel } from "./tag-chip-choices";

/**
 * NEO-743 — the one picker for "match this tag to a chip", shared by the Tidy
 * Up tile and Admin → Tags. A native select: the choices are a fixed handful
 * (the chips NB can read a tag as), so type-ahead would add nothing.
 *
 * It only holds a choice. Writing it is the caller's button, never the
 * change event: a keyboard user arrowing through a closed select fires a
 * change for each option, and each one would otherwise be a global write.
 */
export default function TagChipSelect({
  value,
  onChange,
  placeholder,
  disabled,
  selectRef,
  invalid,
  describedBy,
  className = "",
  ...aria
}: {
  value: string;
  onChange: (chip: string) => void;
  /** The empty option's text. */
  placeholder: string;
  /** Held while a write is in flight (a disabled select would drop focus). */
  disabled?: boolean;
  selectRef?: Ref<HTMLSelectElement>;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
  "aria-label": string;
  "data-tag-focus"?: string;
}) {
  return (
    <select
      ref={selectRef}
      value={value}
      aria-label={aria["aria-label"]}
      data-tag-focus={aria["data-tag-focus"]}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      onChange={(e) => {
        if (disabled) return;
        onChange(e.target.value);
      }}
      className={`min-w-0 rounded-md border border-field-rule bg-field px-2 py-1.5 text-sm text-ink focus-outline ${className}`.trim()}
    >
      <option value="">{placeholder}</option>
      {TAG_CHIP_CHOICES.map((chip) => (
        <option key={chip} value={chip}>
          {chipChoiceLabel(chip)}
        </option>
      ))}
    </select>
  );
}
