import React, { useRef } from "react";
import { Textarea, type TextareaProps } from "./Textarea";

/**
 * NEO-712 — a {@link Textarea} that paints the characters past `limit` pink, so
 * how much has to go is visible at a glance (Jason: "just the characters over
 * 80 should have a pink background so it is immediately visual how many
 * characters need to be removed").
 *
 * ## How the highlight stays under the right letters
 *
 * A textarea cannot colour part of its own text, so a mirror sits behind it:
 * the same text in the same box, drawn invisible, with the over-limit tail in a
 * `<mark>` that carries the pink. The textarea itself is transparent, so the
 * mark shows through behind the letters the operator is typing. The two stay
 * aligned because the mirror is the textarea's twin in everything that moves
 * text:
 *
 *   - the same `inset-0` box (the wrapper is exactly as tall as the textarea,
 *     which sizes to its content with `field-sizing`), the same 1px border
 *     (transparent on the mirror), the same `p-1.5` and `text-sm`, and the
 *     font, letter spacing and line height both inherit;
 *   - the same wrapping: `white-space: pre-wrap` and `overflow-wrap:
 *     anywhere` on both. `anywhere` (unlike `break-word`) also lets a long
 *     unbroken word shrink the box's min-content width, so a 100-character word
 *     wraps inside its tile and never widens the field past it;
 *   - the same scroll: where the textarea can scroll (a browser without
 *     `field-sizing`), `onScroll` copies its `scrollTop` to the mirror, whose
 *     scrollbar is drawn clear so it takes the same width.
 *
 * Only the head of the text is a CSS `content` on the mirror, never DOM text:
 * the field's words appear once in the page, so nothing that reads the page by
 * its text finds them twice. The tail is the `<mark>`'s text, so what is
 * highlighted is exactly characters `limit + 1` onward (`value.length`, the
 * count the length meter and the save refusal use).
 *
 * The mirror is `aria-hidden` and inert: it is paint, not content. The field's
 * own `aria-invalid` / `aria-describedby` stay with the caller. The wrapper
 * carries the field's well colour (the textarea is see-through), and the held
 * look (`disabled`, or `aria-disabled` on a read-only field) is moved to it.
 * Geometry is this component's, so a caller's `className` adds to it and never
 * changes the padding, border or font size the mirror copies.
 */
export interface OverflowTextareaProps
  extends Omit<TextareaProps, "bare" | "label" | "helperText" | "error" | "variant" | "buttonText" | "onButtonClick" | "state" | "value"> {
  value: string;
  /** Characters past this index get the pink background. */
  limit: number;
}

/** What moves text, on the field and its mirror alike (the field also carries `Textarea`'s own 1px border). */
const GEOMETRY = "p-1.5 text-sm";

export const OverflowTextarea = React.forwardRef<HTMLTextAreaElement, OverflowTextareaProps>(
  ({ value, limit, className = "", onScroll, ...props }, ref) => {
    const mirrorRef = useRef<HTMLDivElement | null>(null);
    const head = value.slice(0, limit);
    const tail = value.slice(limit);
    // Held (disabled, or aria-disabled on a read-only field): the well is
    // `bg-button-neutral`, so the mark is a little lighter to read over it.
    const held = props.disabled === true || props["aria-disabled"] === true || props["aria-disabled"] === "true";
    return (
      <div className="relative rounded-md bg-field has-[textarea:disabled]:bg-button-neutral has-[textarea[aria-disabled=true]]:bg-button-neutral">
        <div
          ref={mirrorRef}
          aria-hidden="true"
          data-overflow-mirror=""
          data-head={head}
          className={`pointer-events-none absolute inset-0 select-none overflow-y-auto whitespace-pre-wrap wrap-anywhere border border-transparent text-transparent [scrollbar-color:transparent_transparent] before:content-[attr(data-head)] forced-colors:hidden ${GEOMETRY}`}
        >
          {tail && <mark className={`${held ? "bg-neon-pink/40" : "bg-neon-pink/50"} text-transparent`}>{tail}</mark>}
        </div>
        <Textarea
          {...props}
          bare
          ref={ref}
          value={value}
          onScroll={(e) => {
            if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop;
            onScroll?.(e);
          }}
          className={`relative block w-full resize-none bg-transparent! wrap-anywhere [field-sizing:content] ${GEOMETRY} ${className}`.trim()}
        />
      </div>
    );
  },
);

OverflowTextarea.displayName = "OverflowTextarea";
