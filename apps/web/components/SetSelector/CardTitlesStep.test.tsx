/**
 * NEO-335 / NEO-535 — the wizard's "Card titles" step: grouping, "Left out to
 * fit" read from each field's text, the meters, inline edits, over-cap rows,
 * recompute on a team change, and that nothing here blocks a save.
 *
 * Deciding lives in `card-titles.ts` (its own test); this pins what the
 * operator sees and what the wizard is told.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import type { TitleContext } from "../../convex/features/listingInputs";
import CardTitlesStep from "./CardTitlesStep";
import type { PreviewCardForTitles, TitleAnswer } from "./card-titles";
import type { TeamAnswer } from "./teams-on-cards";

afterEach(() => {
  vi.useRealTimers();
});

/** "2026 Topps <this>" is 69 characters: titles keep the surname, not the first name. */
const FIRST_NAME_SET = "Chrome Update Series Sapphire Edition Platinum Anniversary";
/** "2026 Topps <this>" is 84 characters: every title stays over the cap. */
const OVER_SET = `${FIRST_NAME_SET} Collectors Box`;
const LONG_VARIATION =
  "Image Variation; Wearing a throwback uniform with the 1970s powder blue logo";

const CONTEXT: TitleContext = {
  sportValue: "Baseball",
  setNameValue: FIRST_NAME_SET,
  inheritedFeatures: { manufacturer: "Topps", season: "2026" },
  setTeamNames: [],
  players: [
    { printed: "Shohei Ohtani", name: "Shohei Ohtani" },
    { printed: "Julio Rodriguez", name: "Julio Rodriguez" },
  ],
  teams: [],
};

const SHORT: TitleContext = { ...CONTEXT, setNameValue: "Chrome" };
const OVER: TitleContext = { ...CONTEXT, setNameValue: OVER_SET };

/**
 * Every "Left out to fit" line on the step, in page order (NEO-665). The step's
 * lists are unnamed (`listNamed={false}`, so a field's description keeps the
 * pills), so each line is found by its visible label; its `<ul>` follows it.
 */
function leftOutUls(): HTMLElement[] {
  return screen
    .queryAllByText("Left out to fit")
    .map((label) => label.nextElementSibling as HTMLElement);
}

/** The step's "Left out to fit" lines, as their pills: the item text, not the screen-reader ", " after it. */
function leftOutLists(): string[][] {
  return leftOutUls().map((list) =>
    within(list)
      .getAllByRole("listitem")
      .map((li) => li.firstChild?.textContent ?? ""),
  );
}

function card(n: string, extra: Partial<PreviewCardForTitles> = {}): PreviewCardForTitles {
  return { cardNumber: n, cardName: `Card #${n}`, players: ["Shohei Ohtani"], ...extra };
}

function setup(props: {
  cards: PreviewCardForTitles[];
  titleContext?: TitleContext;
  teamAnswers?: Array<TeamAnswer | undefined>;
  answers?: Array<TitleAnswer | undefined>;
  names?: React.ComponentProps<typeof CardTitlesStep>["names"];
  headingId?: string;
  disabled?: boolean;
}) {
  const onAnswersChange = vi.fn();
  const onWizardKey = vi.fn();
  const element = (p: typeof props) => (
    // The wizard's own key handler, to prove Enter/Escape stay in the field.
    <div onKeyDown={(e) => onWizardKey(e.key)}>
      <CardTitlesStep
        cards={p.cards}
        titleContext={p.titleContext ?? CONTEXT}
        teamAnswers={p.teamAnswers}
        names={p.names}
        headingId={p.headingId}
        answers={p.answers ?? []}
        onAnswersChange={onAnswersChange}
        disabled={p.disabled}
      />
    </div>
  );
  const utils = render(element(props));
  return {
    ...utils,
    onAnswersChange,
    onWizardKey,
    rerenderWith: (next: Partial<typeof props>) => utils.rerender(element({ ...props, ...next })),
  };
}

describe("CardTitlesStep — what is on screen", () => {
  test("renders nothing when no new card needs a look", () => {
    const { container } = setup({ cards: [card("1")], titleContext: SHORT });
    expect(container.textContent).toBe("");
  });

  test("the two approved leads, each with its own fields and meters", () => {
    setup({
      cards: [card("1"), card("2", { cardVariation: LONG_VARIATION })],
    });
    expect(screen.getByRole("heading", { name: "Variation's too long to list. Trim it to 65." }))
      .toBeTruthy();
    expect(
      screen.getByRole("heading", {
        name: "These titles had to leave something out or still run long. Check what went, then keep 'em or make 'em yours.",
      }),
    ).toBeTruthy();

    const variation = screen.getByRole("textbox", { name: "Variation for #2 Card #2" });
    expect((variation as HTMLInputElement).value).toBe(LONG_VARIATION);
    expect(screen.getByText(`${LONG_VARIATION.length}/65`)).toBeTruthy();

    const title = screen.getByRole("textbox", { name: "Title for #1 Card #1" }) as HTMLInputElement;
    expect(title.value).toBe(`2026 Topps ${FIRST_NAME_SET} Ohtani #1`);
    expect(screen.getAllByText(`${title.value.length}/80`).length).toBeGreaterThan(0);
  });

  test("identical drops share one line with a count; each card's own name sits under its field", () => {
    setup({
      cards: [
        card("1", { isRelic: true }),
        card("2", { players: ["Julio Rodriguez"], isRelic: true }),
      ],
    });
    // NEO-609: a variation is never cut, so the shared drop is a RELIC.
    expect(leftOutLists()).toEqual([["RELIC"], ["Shohei"], ["#2", "Julio"]]);
    const shared = leftOutUls()[0].parentElement!;
    expect(shared.textContent).toContain("(2 cards)");
    expect(shared.textContent).not.toMatch(/Shohei|Julio/);
  });

  test("NEO-535: retyping a cut word takes it off the note", () => {
    setup({ cards: [card("1")] });
    expect(leftOutLists()).toEqual([["Shohei"]]);
    fireEvent.change(screen.getByRole("textbox", { name: "Title for #1 Card #1" }), {
      target: { value: `2026 Topps Chrome Shohei Ohtani #1` },
    });
    expect(leftOutLists().flat()).not.toContain("Shohei");
    // What the operator's own words now leave out is what the pills say.
    expect(leftOutLists()).toEqual([["Update Series Sapphire Edition Platinum Anniversary"]]);
  });

  test("NEO-535: a title the builder could not fit arrives over the cap, said once, never cut", () => {
    setup({ cards: [card("1")], titleContext: OVER });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" }) as HTMLTextAreaElement;
    expect(field.value).toContain(OVER_SET);
    expect(field.value.length).toBeGreaterThan(80);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Too long to list as-is.");
    expect(screen.getByText(`${field.value.length}/80`)).toBeTruthy();
  });

  test("two rows the same words would name get distinct field names", () => {
    setup({ cards: [card("7"), card("7")] });
    expect(screen.getByRole("textbox", { name: "Title for #7 Card #7, card 1 of 2" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Title for #7 Card #7, card 2 of 2" })).toBeTruthy();
  });
});

describe("CardTitlesStep — inline edit", () => {
  test("typing makes the title theirs: meter follows, 'Use generated title' appears, blur tells the wizard", () => {
    const { onAnswersChange } = setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(field, { target: { value: "2026 Topps Chrome Ohtani #1 RC" } });
    expect(screen.getByText("30/80")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use generated title for #1 Card #1" })).toBeTruthy();
    fireEvent.blur(field);
    expect(onAnswersChange).toHaveBeenLastCalledWith([{ listingTitle: "2026 Topps Chrome Ohtani #1 RC" }]);
  });

  test("'Use generated title' puts the generated title back", () => {
    const { onAnswersChange } = setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" }) as HTMLInputElement;
    const generated = field.value;
    fireEvent.change(field, { target: { value: "Mine #1" } });
    fireEvent.blur(field);
    fireEvent.click(screen.getByRole("button", { name: "Use generated title for #1 Card #1" }));
    expect(field.value).toBe(generated);
    fireEvent.blur(field);
    expect(onAnswersChange).toHaveBeenLastCalledWith([undefined]);
  });

  test("past the cap: 'Too long to list as-is.' as a polite status, never an alert", () => {
    setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(field, { target: { value: "t".repeat(84) } });
    expect(screen.getByRole("status").textContent).toBe("Too long to list as-is.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("84/80")).toBeTruthy();
  });

  test("Enter settles in place and never reaches the wizard", () => {
    const { onAnswersChange, onWizardKey } = setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(field, { target: { value: "Mine #1" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onAnswersChange).toHaveBeenLastCalledWith([{ listingTitle: "Mine #1" }]);
    expect(onWizardKey).not.toHaveBeenCalled();
  });

  test("Escape undoes what was typed since focus, in place; with nothing to undo it is the wizard's", () => {
    const { onWizardKey } = setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" }) as HTMLInputElement;
    const generated = field.value;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "Mine #1" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field.value).toBe(generated);
    expect(onWizardKey).not.toHaveBeenCalled();

    fireEvent.keyDown(field, { key: "Escape" });
    expect(onWizardKey).toHaveBeenCalledWith("Escape");
  });

  test("an edit settles on its own a beat after typing stops, and on unmount", () => {
    vi.useFakeTimers();
    const { onAnswersChange, unmount } = setup({ cards: [card("1"), card("2")] });
    const first = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(first, { target: { value: "Mine #1" } });
    expect(onAnswersChange).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(onAnswersChange).toHaveBeenLastCalledWith([{ listingTitle: "Mine #1" }, undefined]);

    const second = screen.getByRole("textbox", { name: "Title for #2 Card #2" });
    fireEvent.change(second, { target: { value: "Mine #2" } });
    unmount();
    expect(onAnswersChange).toHaveBeenLastCalledWith([
      { listingTitle: "Mine #1" },
      { listingTitle: "Mine #2" },
    ]);
  });

  test("a title is one line: a pasted newline becomes a space", () => {
    setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" }) as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "2026 Topps\n  Chrome #1" } });
    expect(field.value).toBe("2026 Topps Chrome #1");
  });

  test("a variation trimmed in place answers every card that prints it", () => {
    const { onAnswersChange } = setup({
      cards: [
        card("1", { cardVariation: LONG_VARIATION }),
        card("2", { cardVariation: LONG_VARIATION }),
      ],
      titleContext: SHORT,
    });
    const field = screen.getByRole("textbox", { name: "Variation for #1 Card #1 and 1 more card" });
    fireEvent.change(field, { target: { value: "Throwback uniform" } });
    expect(screen.getByText("17/65")).toBeTruthy();
    fireEvent.blur(field);
    expect(onAnswersChange).toHaveBeenLastCalledWith([
      { cardVariation: "Throwback uniform" },
      { cardVariation: "Throwback uniform" },
    ]);
    const list = screen.getByRole("list", { name: "Cards for #1 Card #1 and 1 more card" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("CardTitlesStep — recomputed from the team answers", () => {
  test("an untouched row follows a team answer; an edited one keeps the operator's words", () => {
    const teamId = "t1" as Id<"teams">;
    const names = { teamNameById: new Map([[teamId, "Los Angeles Dodgers"]]) };
    const { rerenderWith } = setup({ cards: [card("1"), card("2")], names });
    expect(screen.queryByText(/Los Angeles Dodgers/)).toBeNull();

    const second = screen.getByRole("textbox", { name: "Title for #2 Card #2" });
    fireEvent.change(second, { target: { value: "Mine #2" } });

    rerenderWith({ teamAnswers: [{ teamIds: [teamId] }, { teamIds: [teamId] }] });
    // Both fields lack the team now: it is the line they share.
    const lists = leftOutLists();
    expect(lists[0]).toContain("Los Angeles Dodgers");
    expect(leftOutUls()[0].parentElement?.textContent).toContain("(2 cards)");
    expect(lists.slice(1)).toContainEqual(["Shohei"]);
    expect(
      (screen.getByRole("textbox", { name: "Title for #2 Card #2" }) as HTMLInputElement).value,
    ).toBe("Mine #2");
  });
});

describe("CardTitlesStep — never blocks", () => {
  test("nothing on the step is a button that saves, disables or gates anything", () => {
    setup({ cards: [card("1"), card("2", { cardVariation: LONG_VARIATION })] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(field, { target: { value: "t".repeat(90) } });
    const buttons = screen.queryAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual(["Use generated title"]);
    expect(document.querySelector("[disabled]")).toBeNull();
  });
});

describe("CardTitlesStep — accessibility wiring", () => {
  test("'Use generated title' hands focus to its field instead of dropping it on <body>", () => {
    setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(field, { target: { value: "Mine #1" } });
    const reset = screen.getByRole("button", { name: "Use generated title for #1 Card #1" });
    reset.focus();
    fireEvent.click(reset);
    expect(screen.queryByRole("button", { name: "Use generated title for #1 Card #1" })).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  test("'Use generated title' clears the 24px target floor", () => {
    setup({ cards: [card("1")] });
    fireEvent.change(screen.getByRole("textbox", { name: "Title for #1 Card #1" }), {
      target: { value: "Mine #1" },
    });
    const reset = screen.getByRole("button", { name: "Use generated title for #1 Card #1" });
    // NEO-535: the house NeonButton at Radix size 1, whose height is 24px.
    expect(reset.className).toContain("neon-button");
    expect(reset.className).toContain("rt-r-size-1");
  });

  test("while the step saves, the field and 'Use generated title' read as held, with no caller fade", () => {
    const { rerenderWith } = setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(field, { target: { value: "Mine #1" } });
    const reset = screen.getByRole("button", { name: "Use generated title for #1 Card #1" });
    expect(reset.getAttribute("aria-disabled")).toBeNull();
    expect(reset.style.cursor).toBe("");

    rerenderWith({ disabled: true });
    // The button's held look is NeonButton's own (aria-disabled → neutral fill).
    expect(reset.getAttribute("aria-disabled")).toBe("true");
    expect(reset.style.cursor).toBe("not-allowed");
    // The field's is the Textarea primitive's (aria-disabled variants), never an opacity.
    expect(field.getAttribute("aria-disabled")).toBe("true");
    expect(field.hasAttribute("readonly")).toBe(true);
    expect(field.className).toContain("aria-disabled:bg-button-neutral");
    expect(field.className).not.toMatch(/(^|\s)opacity-/);
    // The guard holds: pressing it while held keeps the typed title.
    fireEvent.click(reset);
    expect((field as HTMLTextAreaElement).value).toBe("Mine #1");
  });

  test("headingId lands on the titles lead when there are titles, for the wizard's Next", () => {
    setup({
      cards: [card("1"), card("2", { cardVariation: LONG_VARIATION })],
      headingId: "titles-lead",
    });
    expect(document.getElementById("titles-lead")?.textContent).toBe(
      "These titles had to leave something out or still run long. Check what went, then keep 'em or make 'em yours.",
    );
  });

  test("headingId lands on the variation lead when only variations are on the step", () => {
    setup({
      // A variation is never cut (NEO-609), so only a short title leaves it
      // as the sole fault.
      cards: [card("2", { players: [], cardVariation: "v".repeat(66) })],
      titleContext: { ...SHORT, setNameValue: "X", inheritedFeatures: {} },
      headingId: "titles-lead",
    });
    expect(document.getElementById("titles-lead")?.textContent).toBe(
      "Variation's too long to list. Trim it to 65.",
    );
  });

  test("each field is described by its own 'Left out to fit' line and its meter", () => {
    setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    const ids = (field.getAttribute("aria-describedby") ?? "").split(" ");
    const texts = ids.map((id) => document.getElementById(id)?.textContent);
    expect(texts).toContain("Left out to fitShohei");
    expect(texts.some((t) => /\/80/.test(t ?? ""))).toBe(true);
    // The over-cap status joins only once the title is over.
    fireEvent.change(field, { target: { value: "t".repeat(84) } });
    const after = (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(after).toContain("Too long to list as-is.");
  });

  test("a code the cut left out is listed under the field, and describes it", () => {
    setup({ cards: [card("1", { attributes: ["UER"] })] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    const texts = (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(texts.some((t) => /^Left out to fit.*UER/.test(t ?? ""))).toBe(true);
  });

  test("a group of cards is described by the drop they share; its <li> stays a list item", () => {
    setup({
      cards: [
        card("1", { isRelic: true }),
        card("2", { players: ["Julio Rodriguez"], isRelic: true }),
      ],
    });
    const group = screen.getByRole("group");
    const line = document.getElementById(group.getAttribute("aria-describedby")!);
    expect(line?.textContent).toMatch(/^Left out to fitRELIC/);
    expect(group.tagName).toBe("DIV");
    expect(group.parentElement?.tagName).toBe("LI");
    expect(within(group).getAllByRole("textbox")).toHaveLength(2);
  });
});

describe("CardTitlesStep — the meter is neutral until past the cap", () => {
  test("a title near 80 shows a plain N/80, with no 'may clip' band", () => {
    setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" }) as HTMLTextAreaElement;
    expect(field.value.length).toBeGreaterThanOrEqual(70);
    const meter = screen.getByText(`${field.value.length}/80`);
    expect(meter.parentElement?.className).toContain("text-ink-3");
    expect(screen.queryByText(/may clip/)).toBeNull();
  });

  test("past 80 it turns the over colour and says by how much", () => {
    setup({ cards: [card("1")] });
    fireEvent.change(screen.getByRole("textbox", { name: "Title for #1 Card #1" }), {
      target: { value: "t".repeat(84) },
    });
    const meter = screen.getByText("84/80");
    // NEO-606: neon pink is the app's error colour; the counter paints the pink text role directly, not the danger notice role.
    expect(meter.parentElement?.className).toContain("text-neon-pink-text");
    expect(meter.parentElement?.className).not.toContain("notice-danger");
    expect(screen.getByText("4 over")).toBeTruthy();
  });

  test("NEO-606: past the cap the whole box is marked, in neon pink, and clears as soon as it fits", () => {
    setup({ cards: [card("1")] });
    const field = screen.getByRole("textbox", { name: "Title for #1 Card #1" });
    fireEvent.change(field, { target: { value: "t".repeat(84) } });
    // happy-dom does not run the stylesheet: the invalid look is the
    // `aria-invalid:` utilities, which apply exactly while the attribute is set.
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("data-over")).toBe("true");
    expect(field.className).toContain("data-[over=true]:border-neon-pink-text");
    expect(field.className).toContain("data-[over=true]:ring-neon-pink-text");
    // Held (the step saving) keeps the pink edge and shows the grey fill.
    expect(field.className).toContain("aria-disabled:data-[over=true]:bg-button-neutral");
    // The note is pink text and tied to the box.
    const note = screen.getByRole("status");
    expect(note.textContent).toBe("Too long to list as-is.");
    expect(note.className).toContain("text-neon-pink-text");
    expect(note.className).not.toContain("notice-danger");
    expect(field.getAttribute("aria-describedby")).toContain(note.id);
    // Back under the cap: the box and the note both let go.
    fireEvent.change(field, { target: { value: "t".repeat(80) } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(field.getAttribute("data-over")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(field.getAttribute("aria-describedby")).not.toContain(note.id);
  });

  test("NEO-606: a variation past 65 gets the pink box but is advisory, so never aria-invalid", () => {
    setup({
      cards: [card("1", { cardVariation: LONG_VARIATION })],
      titleContext: SHORT,
    });
    const field = screen.getByRole("textbox", { name: "Variation for #1 Card #1" });
    expect(field.getAttribute("data-over")).toBe("true");
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(field.className).toContain("data-[over=true]:border-neon-pink-text");
    fireEvent.change(field, { target: { value: "Throwback uniform" } });
    expect(field.getAttribute("data-over")).toBeNull();
  });
});
