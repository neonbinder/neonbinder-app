import { type Ref } from "react";
import { useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import InlineTextEdit, { type InlineTextEditHandle } from "../forms/InlineTextEdit";
import { VARIANT_TYPE_RENAME_REFUSED } from "../../convex/variantRole";

/**
 * NEO-96: inline rename for a single `selectorOptions` row's display value.
 *
 * Until now `value` was write-once — set at insert and never patched anywhere
 * in the codebase — so a typo in a sport, year, manufacturer, set or variant
 * name was permanent. (`renamePlatformLabel` renames a MARKETPLACE label, which
 * is a different thing.) Renaming only became safe once entities referenced the
 * sport ROW instead of copying its label: before that, a rename would silently
 * orphan every team/player holding the old string, and break SKU generation and
 * enrichment, which both keyed off the display name.
 *
 * ── WHERE THIS LIVES (read before moving it) ────────────────────────────────
 * A pencil icon immediately after SetAttributesPanel's header title, which is
 * the name it renames. That adjacency IS the affordance: an earlier revision
 * put a "Rename" text link over by the SET ATTRIBUTES heading, far from the
 * name, where nobody would connect the two.
 *
 * The panel targets exactly one row — the deepest current selection, at ANY
 * level — so rename reaches sports, years, manufacturers, sets and variants.
 *
 * Do not put it back on the selector rows: it was there first, one per row in
 * every column, which was a lot of permanent weight for a rare action. An
 * EntitySelector row is also a single full-width <button>, and a <button>
 * inside a <button> is invalid HTML that browsers reparent, detaching the
 * click handler — so it could only ever be a sibling, never inline with the
 * name the way it is here.
 *
 * ── UNCONTROLLED INPUT (NEO-36 pattern — do not "fix" this back) ─────────────
 * The name field is UNCONTROLLED (a ref, read at commit) rather than controlled
 * React state, for the same reason as CardChecklist's add-card form: this row
 * lives in a Convex-reactive list that re-renders on every selectorOptions
 * update, and those externally-triggered re-renders contend with a controlled
 * input's value. React never reconciles an uncontrolled input's value, so the
 * DOM holds exactly what was typed and commit() reads it directly: what you
 * see is what you save.
 *
 * ── PRE-FILLED, IN THE TITLE'S PLACE (NEO-667) ─────────────────────────────
 * Jason, 2026-11-25: the editor "should open up a text area where the title
 * label is before you hit edit instead of opening this tiny text area to the
 * right of it. The text area should also contain the current title right away
 * so that it can be inline edited easily."
 *
 * So the field opens holding the current name (`defaultValue`, still
 * uncontrolled: the NEO-36 note above stands), with the caret at the end so one
 * word can be fixed without retyping the rest. It is a textarea that takes the
 * title's width and wraps (never clips) a long name; the host hides the title
 * while this control is busy (`onBusyChange`) so the field stands in its place.
 * Enter still saves (a name is one line, so Enter never inserts a newline) and
 * Escape cancels. Saving an unchanged or emptied field is still a no-op that
 * closes the editor, so the old name is never lost by accident.
 *
 * (NEO-96 once opened it EMPTY with the name as a placeholder, because a
 * caret placed by a click made a backspace-based E2E clear leave a tail. The
 * specs now `fill`, which replaces, so that reason is gone.)
 *
 * ── MAESTRO ─────────────────────────────────────────────────────────────────
 * Selectors are visible text or aria-label only. The input additionally carries
 * a per-instance class from useFieldTestClass: maestro-web's `inputText` builds
 * an XPath from `id` → `class` → positional index, and every row here would
 * otherwise share one Tailwind className, so typing would land in the first
 * row's input rather than the one the test tapped (mobile-dev-inc/maestro#1083).
 *
 * Interaction mirrors MultiSourcePanel's Chip, the existing inline-rename
 * precedent: Enter commits, Escape reverts, blur commits, errors surface in a
 * role="alert" rather than being swallowed.
 *
 * ── EVERY ROW IS RENAMEABLE (NEO-239) ───────────────────────────────────────
 * `variantType` rows used to be refused a rename outright, because the BSC
 * checklist fetch re-derived its `variant` facet from the value. That facet now
 * comes off the row's tagged BSC slot, so no marketplace query reads a title.
 *
 * ── A VARIANT TYPE'S TITLE IS ITS KIND (NEO-334) ────────────────────────────
 * Jason, 2026-10-10: the type titled "Base" is the set's Base, "Insert(s)" is
 * an Insert type, "Parallel(s)" a Parallel type (`variantTypeKind`). So a
 * rename of a variant type can change what it is, and the server refuses that
 * while rows sit beneath it, as well as a second "Base" and a title whose
 * singular or plural a sibling already holds. Each refusal is a sentence
 * written for the operator; it renders on its own line under the panel header
 * (`order-last basis-full` in the header's wrapping row), because those
 * sentences are too long for the slot beside the field.
 */

/*
 * NEO-706: the editor itself (pencil, field, Enter/Escape/blur, refusal line,
 * focus) moved to `components/forms/InlineTextEdit.tsx`, unchanged, so a second
 * inline edit wears the same pattern. This wrapper keeps what is specific to a
 * selectorOptions rename: the mutation, its labels and its refusal wording. The
 * notes above describe the behaviour, which has not changed.
 */

/**
 * The server's refusal payload for a rename it would not accept. Matched
 * structurally rather than with `instanceof ConvexError` so a mocked/rethrown
 * error in a test, or a version skew in the convex client, still surfaces the
 * server's own words. NEO-334 brought the code back: a variant type whose
 * rename would change its kind with rows beneath it, a second "Base", or a
 * same-word sibling ("Promos" beside "Promo").
 */
function refusalMessage(e: unknown): string | null {
  if (typeof e !== "object" || e === null) return null;
  const data = (e as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const { code, message } = data as { code?: unknown; message?: unknown };
  if (code !== VARIANT_TYPE_RENAME_REFUSED) return null;
  return typeof message === "string" && message.length > 0
    ? message
    : "This name can't be changed.";
}
/** NEO-569 — what a host may ask of the control: put focus in its name field. */
export type RenameEntityHandle = InlineTextEditHandle;

export default function RenameEntityControl({
  id,
  currentValue,
  disabled,
  onBusyChange,
  ref,
}: {
  id: Id<"selectorOptions">;
  currentValue: string;
  disabled?: boolean;
  /**
   * NEO-569 — told `true` while the name field is open or its save is in
   * flight, and `false` when neither (and on unmount). A host that can unmount
   * this control (the Attributes panel shutting) holds off while it is `true`:
   * the refusal line and the typed name live in this control's own state, and a
   * collapse would drop both and leave focus on <body>.
   */
  onBusyChange?: (busy: boolean) => void;
  /**
   * NEO-569 — a press on the host's toggle while this control is busy is
   * refused; the host sends focus here so the refusal (the field's
   * `aria-describedby`) is read, rather than leaving it on the toggle.
   */
  ref?: Ref<RenameEntityHandle>;
}) {
  const rename = useMutation(api.selectorOptions.renameSelectorOption);
  return (
    <InlineTextEdit
      ref={ref}
      currentValue={currentValue}
      disabled={disabled}
      onBusyChange={onBusyChange}
      editLabel={`Rename ${currentValue}`}
      fieldLabel={`Edit name for ${currentValue}`}
      // A sibling-name collision is the expected failure here and the user needs
      // to see why their rename didn't take. A variantType refusal (NEO-334)
      // arrives as a structured ConvexError whose own message explains why the
      // title is load-bearing — render that, not a generic.
      describeError={(e) => refusalMessage(e) ?? (e instanceof Error ? e.message : "Rename failed")}
      onSave={async (value) => {
        await rename({ id, value });
      }}
    />
  );
}
