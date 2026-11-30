import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { PencilSquareIcon } from "@heroicons/react/24/outline";
import { useFieldTestClass } from "../../src/hooks/useFieldTestClass";
import { Textarea } from "../primitives/Textarea";

/**
 * NEO-706 — the app's inline text edit, moved out of `RenameEntityControl`
 * (NEO-96, NEO-569, NEO-667) so a second edit can wear the same pattern: a
 * pencil immediately after the text it edits; pressing it opens a field in the
 * text's place, holding the current text with the caret at the end.
 *
 * Enter saves, Escape cancels, blur saves. An unchanged or emptied field closes
 * with no write, so the old text is never lost by accident. The field wraps and
 * grows (never clips); a refusal renders in a `role="alert"` line and keeps the
 * field open on what was typed. The pencil takes focus back on close.
 *
 * The control draws only the pencil (closed) or the field plus its refusal line
 * (open), as siblings: the host puts them in a wrapping flex row and hides its
 * own copy of the text while `onBusyChange` says `true`, so the field stands in
 * the text's place. The field's wrapper grows from a zero basis to fill the row;
 * the refusal is `order-last basis-full`, a line of its own under the row.
 *
 * ── UNCONTROLLED INPUT (NEO-36 pattern — do not "fix" this back) ─────────────
 * The field is UNCONTROLLED (a ref, read at commit) rather than controlled React
 * state: it lives in Convex-reactive lists that re-render on every update, and
 * those externally-triggered re-renders contend with a controlled field's value.
 * React never reconciles an uncontrolled field's value, so the DOM holds exactly
 * what was typed and commit() reads it directly: what you see is what you save.
 *
 * ── MAESTRO ─────────────────────────────────────────────────────────────────
 * Selectors are visible text or aria-label only. The field additionally carries
 * a per-instance class from useFieldTestClass (mobile-dev-inc/maestro#1083).
 */

/** What a host may ask of the control: put focus in its field, or close it. */
export type InlineTextEditHandle = { focusField: () => void; cancel: () => void };

export default function InlineTextEdit({
  currentValue,
  onSave,
  editLabel,
  fieldLabel,
  disabled,
  ariaDisabled,
  describedBy,
  describeError,
  onBusyChange,
  onSaved,
  ref,
}: {
  currentValue: string;
  /** Saves the new text; a throw is shown as the refusal and keeps the field open. */
  onSave: (value: string) => Promise<void>;
  /** The pencil's accessible name and title. */
  editLabel: string;
  /** The open field's accessible name. */
  fieldLabel: string;
  /** Native `disabled` on the pencil. */
  disabled?: boolean;
  /**
   * The pencil reads as disabled to a screen reader and does nothing, but stays
   * focusable (a keyboard operator parked on it is not thrown to `<body>`).
   */
  ariaDisabled?: boolean;
  /** `aria-describedby` on the pencil: the id of text that says why it is held. */
  describedBy?: string;
  /** The refusal line for a thrown error. Default: the error's message. */
  describeError?: (e: unknown) => string;
  /**
   * NEO-569 — told `true` while the field is open or its save is in flight, and
   * `false` when neither (and on unmount). A host that can unmount this control
   * holds off while it is `true`: the refusal line and the typed text live in
   * this control's own state, and a collapse would drop both and leave focus on
   * <body>.
   */
  onBusyChange?: (busy: boolean) => void;
  /**
   * Called once a save has gone through and the field has closed. A host that
   * passes it owns where focus goes next, so the pencil is not refocused after
   * a save (it still is after Escape or an unchanged close).
   */
  onSaved?: () => void;
  /**
   * NEO-569 — a press on the host's toggle while this control is busy is
   * refused; the host sends focus here so the refusal (the field's
   * `aria-describedby`) is read, rather than leaving it on the toggle.
   */
  ref?: Ref<InlineTextEditHandle>;
}) {
  const fieldClass = useFieldTestClass();
  const errorId = useId();

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Guards the focus-restore effect below so it only fires on a genuine
  // editing->not-editing transition, never on this component's own initial
  // mount (where `editing` is already false and there is nothing to restore
  // focus FROM).
  const wasEditingRef = useRef(false);
  // Set by a successful save when the host owns the focus that follows it.
  const hostOwnsFocusRef = useRef(false);

  // Closing unmounts the field; it remounts holding the current text, so there
  // is nothing to reset.
  const cancel = () => {
    setEditing(false);
    setError(null);
  };

  useImperativeHandle(ref, () => ({
    focusField: () => inputRef.current?.focus({ preventScroll: true }),
    cancel,
  }));

  // Focus goes into the field with the caret after the text (NEO-667): the
  // text is already there to edit, not to replace.
  useEffect(() => {
    const field = inputRef.current;
    if (!editing || !field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editing]);

  // Held in a ref so a host passing a fresh callback each render does not
  // re-run the effect below (and so flicker `false` then `true`).
  const onBusyChangeRef = useRef(onBusyChange);
  useEffect(() => {
    onBusyChangeRef.current = onBusyChange;
  });
  const busy = editing || saving;
  useEffect(() => {
    onBusyChangeRef.current?.(busy);
  }, [busy]);
  useEffect(() => () => onBusyChangeRef.current?.(false), []);

  // The field unmounts the instant `editing` goes false (commit succeeding,
  // or Escape reverting) and the pencil button takes its place — with nothing
  // to move focus onto it, the browser drops focus to <body>. Same shape as
  // every other busy/unmount focus-park case in this codebase; here the
  // return target is simply the control that opened the editor. After a save
  // the host that passed `onSaved` places focus itself.
  useEffect(() => {
    if (wasEditingRef.current && !editing) {
      if (hostOwnsFocusRef.current) hostOwnsFocusRef.current = false;
      else buttonRef.current?.focus();
    }
    wasEditingRef.current = editing;
  }, [editing]);

  // Auto-grow fallback (NEO-667): `[field-sizing:content]` is not in every
  // browser, and the field is `overflow-hidden` (no scrollbar, rows={1}), so
  // without this long text would clip on one line. Size to the content.
  const grow = () => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  };
  useEffect(() => {
    if (editing) grow();
  }, [editing]);
  // A rotation or resize changes the wrapping width without any input, so the
  // height set above would go stale and clip the text: re-measure on resize.
  useEffect(() => {
    const field = inputRef.current;
    if (!editing || !field || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => grow());
    observer.observe(field);
    return () => observer.disconnect();
  }, [editing]);

  const commit = async () => {
    // Read the live DOM value (uncontrolled input) — see the NEO-36 note above.
    // A textarea keeps a pasted newline where the old single-line input stripped
    // it: the text stays one line, so a line break becomes one space.
    const trimmed = (inputRef.current?.value ?? "").replace(/(?:\r?\n)+/g, " ").trim();
    if (saving) return;
    if (!trimmed || trimmed === currentValue) {
      setEditing(false);
      setError(null);
      return;
    }
    setSaving(true);
    setError(null);
    let saved = false;
    try {
      await onSave(trimmed);
      saved = true;
      hostOwnsFocusRef.current = onSaved !== undefined;
      setEditing(false);
    } catch (e) {
      // Surface it: the user needs to see why their edit didn't take.
      setError(describeError ? describeError(e) : e instanceof Error ? e.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
    if (saved) onSaved?.();
  };

  // Android soft keyboards send Enter as a `beforeinput` of type
  // `insertLineBreak` rather than a keydown Enter. React's `onBeforeInput` is
  // built on keypress/textInput and carries no `inputType`, so this listens for
  // the native event. Read through a ref so the listener always sees the latest
  // `commit` (its `saving` guard) without re-binding.
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  useEffect(() => {
    const field = inputRef.current;
    if (!editing || !field) return;
    const onBeforeInput = (e: Event) => {
      if ((e as InputEvent).inputType !== "insertLineBreak") return;
      e.preventDefault();
      void commitRef.current();
    };
    field.addEventListener("beforeinput", onBeforeInput);
    return () => field.removeEventListener("beforeinput", onBeforeInput);
  }, [editing]);

  if (!editing) {
    return (
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-disabled={ariaDisabled ? true : undefined}
        aria-describedby={describedBy}
        onClick={() => {
          if (ariaDisabled) return;
          setEditing(true);
        }}
        aria-label={editLabel}
        title={editLabel}
        // min-w-6 min-h-6: a bare 16x16 icon is a ~16x16 hit target, under
        // WCAG 2.5.8's 24x24 CSS pixel minimum. NEO-306: no chip — the pencil
        // stays small beside the text it edits — but it wears the panel's one
        // focus ring (2px #00C2FF, offset). The old `focus:outline-none` with
        // only a colour change was a focus indicator in name only.
        className="shrink-0 inline-flex items-center justify-center min-w-6 min-h-6 rounded text-ink-3 hover:text-neon-green-text focus-outline disabled:opacity-50 aria-disabled:opacity-50"
      >
        <PencilSquareIcon className="w-4 h-4" aria-hidden="true" />
      </button>
    );
  }

  // A fragment, not one wrapper: the refusal is a SIBLING of the field in the
  // host's wrapping flex row, so `basis-full` gives it a line of its own and
  // `order-last` puts that line under the whole row.
  //
  // The field's wrapper grows from a zero basis to fill the row (the text it
  // stands in for is hidden by the host), and wraps whatever follows it onto
  // the next line only when there is no room beside it.
  return (
    <>
      <div className="grow basis-0 min-w-32">
        <Textarea
          bare
          ref={inputRef}
          rows={1}
          defaultValue={currentValue}
          // readOnly + aria-disabled, not disabled: this field's own onKeyDown
          // triggers commit() directly (Enter), which sets `saving` true
          // synchronously — a native `disabled` on the still-focused field
          // would force-blur it to <body> for the duration of the save
          // round-trip. readOnly blocks edits without removing focusability;
          // aria-disabled still announces the busy state.
          readOnly={saving}
          aria-disabled={saving || undefined}
          aria-label={fieldLabel}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          // A refusal describes the text that was refused; once the operator
          // edits, it no longer does. (Uncontrolled field — this reads nothing,
          // it only clears.) A blur-commit that is refused keeps the editor
          // OPEN in this error state on purpose: closing it would hide the
          // reason and drop what they typed.
          onChange={() => error && setError(null)}
          onInput={grow}
          enterKeyHint="done"
          // One line tall to start, then as tall as the text needs
          // (`field-sizing`, as CardTitlesStep's boxes do); `wrap-anywhere`
          // breaks a long unbroken token rather than clipping or widening the
          // page (NEO-499). Type matches the text it replaces.
          className={`${fieldClass("rename")} block w-full min-w-0 resize-none overflow-hidden px-2 py-1 text-sm font-semibold leading-snug wrap-anywhere [field-sizing:content]`}
          onKeyDown={(e) => {
            // Stop the row's own handlers from seeing these — the row is a
            // sibling button and Enter would otherwise also select it.
            e.stopPropagation();
            // An Enter that confirms an IME composition is not a save. Safari
            // sends that Enter after compositionend (isComposing already false)
            // with keyCode 229, so both signals are checked.
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              // The text is one line: Enter saves rather than adding a newline.
              e.preventDefault();
              void commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            }
          }}
          onBlur={() => void commit()}
        />
      </div>
      {error && (
        <p
          id={errorId}
          role="alert"
          className="order-last basis-full max-w-prose text-xs leading-snug text-neon-pink-text"
        >
          {error}
        </p>
      )}
    </>
  );
}
