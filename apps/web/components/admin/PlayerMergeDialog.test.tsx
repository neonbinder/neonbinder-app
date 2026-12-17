/**
 * NEO-726 — the "Merge into…" dialog. `convex/react` is module-mocked and
 * routed by the (string-mocked) function reference, as `RemoveSyncLinks.test.tsx`
 * does: `useQuery` answers the picker's search, `useConvex().query` answers the
 * one-shot preview, `useMutation` is the paged `mergeStep`.
 */
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    players: { search: "players.search" },
    playerMerge: {
      mergePreview: "playerMerge.mergePreview",
      mergeStep: "playerMerge.mergeStep",
    },
  },
}));

const searchArgs: unknown[] = [];
let searchRows: unknown[] | undefined;
const previewQuery = vi.fn();
const mergeStepMutation = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (ref !== "players.search") return undefined;
    searchArgs.push(args);
    return args === "skip" ? undefined : searchRows;
  },
  useMutation: () => mergeStepMutation,
  useConvex: () => ({ query: previewQuery }),
}));

import PlayerMergeDialog, { type PlayerMerged } from "./PlayerMergeDialog";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const OPEN_ID = "p-open";
const OTHER_ID = "p-other";

const side = (over: Record<string, unknown> = {}) => ({
  name: "Ken Griffey",
  sport: "Baseball",
  managingStintLabel: "Manager",
  birthDate: null,
  birthYear: 1969,
  isHallOfFame: false,
  linkedToMlb: false,
  extraSports: [] as string[],
  aliases: [] as string[],
  stints: [] as unknown[],
  cardCount: 3,
  cardCountCapped: false,
  cameoCount: 0,
  cameoCountCapped: false,
  wikidataId: null,
  ...over,
});

/** `keep` is the picked player, `merge` the open one (before any swap). */
const previewOf = (over: Record<string, unknown> = {}) => {
  const keep = side({ name: "Ken Griffey Jr." });
  const merge = side({ name: "Ken Griffey", birthYear: 1970 });
  return {
    keep,
    merge,
    result: { ...keep },
    conflicts: [] as { field: string; kept: string; dropped: string }[],
    differs: { names: false, sports: false },
    fingerprint: "fp-1",
    ...over,
  };
};

const searchRow = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  _id: id,
  name,
  sportValue: "Baseball",
  birthYear: 1969,
  stints: [{ label: "Mariners" }, { label: "Reds" }],
  ...over,
});

const stepMoved = (moved: number, next: { phase: string; cursor: string | null } | null) => ({
  status: "continue",
  moved,
  next,
});
const MERGED = { status: "merged" };

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const onMerged = vi.fn<(m: PlayerMerged) => void>();
const onCloseSpy = vi.fn();

/** A trigger that opens the dialog, as `PlayerDetail`'s "Merge into…" does. */
function Host() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Merge into…
      </button>
      {open && (
        <PlayerMergeDialog
          playerId={OPEN_ID as never}
          playerName="Ken Griffey"
          playerBirthYear={1970}
          onClose={() => {
            onCloseSpy();
            setOpen(false);
          }}
          onMerged={onMerged}
        />
      )}
    </div>
  );
}

const openDialog = () => {
  render(<Host />);
  const trigger = screen.getByRole("button", { name: "Merge into…" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
};

/** Search for the other player and pick them; resolves once the preview shows. */
async function pickOther() {
  searchRows = [searchRow(OPEN_ID, "Ken Griffey"), searchRow(OTHER_ID, "Ken Griffey Jr.")];
  const input = screen.getByRole("combobox", { name: "Player to keep" });
  fireEvent.change(input, { target: { value: "griffey" } });
  const option = await screen.findByRole("option", { name: /Ken Griffey Jr\./ });
  fireEvent.mouseDown(option);
  await screen.findByRole("group", { name: "Merge preview" });
}

const yesMerge = () => screen.getByRole("button", { name: /Yes, merge|Merging…/ });

async function openToPreview(preview: unknown = previewOf()) {
  previewQuery.mockResolvedValue(preview);
  const trigger = openDialog();
  await pickOther();
  await screen.findByRole("heading", { name: /\?$/ }).catch(() => undefined);
  return trigger;
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const status = () =>
  screen
    .getAllByRole("status")
    .map((el) => el.textContent ?? "")
    .join("|");

beforeEach(() => {
  searchArgs.length = 0;
  searchRows = undefined;
  previewQuery.mockReset();
  mergeStepMutation.mockReset();
  onMerged.mockReset();
  onCloseSpy.mockReset();
});

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------------------
// Picker
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog picker", () => {
  it("opens with focus on the search field and titled for the open player", () => {
    openDialog();
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: "Player to keep" }),
    );
    expect(
      screen.getByRole("heading", { name: "Merge Ken Griffey into another player" }),
    ).toBeTruthy();
  });

  it("does not search until something is typed", () => {
    openDialog();
    expect(searchArgs.every((a) => a === "skip")).toBe(true);
  });

  it("searches the typed text, after the debounce", async () => {
    openDialog();
    fireEvent.change(screen.getByRole("combobox", { name: "Player to keep" }), {
      target: { value: "  griffey " },
    });
    await waitFor(() =>
      expect(searchArgs).toContainEqual({ query: "griffey", limit: 11 }),
    );
  });

  it("leaves the open player out of the choices", async () => {
    openDialog();
    searchRows = [searchRow(OPEN_ID, "Ken Griffey"), searchRow(OTHER_ID, "Ken Griffey Jr.")];
    fireEvent.change(screen.getByRole("combobox", { name: "Player to keep" }), {
      target: { value: "griffey" },
    });
    await screen.findByRole("option", { name: /Ken Griffey Jr\./ });
    const names = screen.getAllByRole("option").map((o) => o.textContent ?? "");
    expect(names).toHaveLength(1);
    expect(names[0]).toContain("Ken Griffey Jr.");
  });

  it("describes each choice as sport, birth year and teams", async () => {
    openDialog();
    searchRows = [searchRow(OTHER_ID, "Ken Griffey Jr.")];
    fireEvent.change(screen.getByRole("combobox", { name: "Player to keep" }), {
      target: { value: "griffey" },
    });
    const option = await screen.findByRole("option", { name: /Ken Griffey Jr\./ });
    expect(option.textContent).toContain("Baseball · b. 1969 · Mariners · Reds");
  });

  it("says 'no birth year' for a choice without one", async () => {
    openDialog();
    searchRows = [searchRow(OTHER_ID, "Ken Griffey Jr.", { birthYear: undefined })];
    fireEvent.change(screen.getByRole("combobox", { name: "Player to keep" }), {
      target: { value: "griffey" },
    });
    const option = await screen.findByRole("option", { name: /Ken Griffey Jr\./ });
    expect(option.textContent).toContain("Baseball · no birth year · Mariners · Reds");
  });

  it("reads the preview for the picked player kept and the open player merged away", async () => {
    await openToPreview();
    expect(previewQuery).toHaveBeenCalledTimes(1);
    expect(previewQuery).toHaveBeenCalledWith("playerMerge.mergePreview", {
      keepId: OTHER_ID,
      mergeId: OPEN_ID,
    });
  });
});

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog preview", () => {
  it("titles the step with who goes into whom and moves focus to the title", async () => {
    await openToPreview();
    const title = await screen.findByRole("heading", {
      name: "Merge Ken Griffey (b. 1970) into Ken Griffey Jr. (b. 1969)?",
    });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it("shows a comparing line while the preview loads", async () => {
    const pending = deferred<unknown>();
    previewQuery.mockReturnValue(pending.promise);
    openDialog();
    await pickOther().catch(() => undefined);
    expect(await screen.findByText("Comparing the two players…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, merge" })).toBeNull();
  });

  it("reads the final question as the title before the preview loads, in the always-there status", async () => {
    const pending = deferred<unknown>();
    previewQuery.mockReturnValue(pending.promise);
    openDialog();
    await pickOther().catch(() => undefined);
    const title = await screen.findByRole("heading", {
      name: "Merge Ken Griffey (b. 1970) into Ken Griffey Jr. (b. 1969)?",
    });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(status()).toBe("Comparing the two players…");
    await act(async () => pending.resolve(previewOf()));
    await waitFor(() => expect(status()).toBe(""));
    expect(screen.getByRole("heading", { name: "Merge Ken Griffey (b. 1970) into Ken Griffey Jr. (b. 1969)?" })).toBe(
      title,
    );
  });

  it("lists the merged-away player's cards under What moves", async () => {
    await openToPreview(
      previewOf({ merge: side({ name: "Ken Griffey", cardCount: 12 }) }),
    );
    const moves = screen.getByRole("heading", { name: "What moves" }).parentElement!;
    expect(moves.textContent).toContain("12 cards");
  });

  it("singularises one card", async () => {
    await openToPreview(previewOf({ merge: side({ name: "Ken Griffey", cardCount: 1 }) }));
    const moves = screen.getByRole("heading", { name: "What moves" }).parentElement!;
    expect(moves.textContent).toContain("1 card");
    expect(moves.textContent).not.toContain("1 cards");
  });

  it("marks a capped card count with a plus", async () => {
    await openToPreview(
      previewOf({
        merge: side({ name: "Ken Griffey", cardCount: 2000, cardCountCapped: true }),
      }),
    );
    const moves = screen.getByRole("heading", { name: "What moves" }).parentElement!;
    expect(moves.textContent).toContain("2,000+ cards");
  });

  it("names an alias the merge gains for a differing name", async () => {
    const keep = side({ name: "Ken Griffey Jr." });
    await openToPreview(
      previewOf({ keep, result: { ...keep, aliases: ["Ken Griffey"] } }),
    );
    const moves = screen.getByRole("heading", { name: "What moves" }).parentElement!;
    expect(moves.textContent).toContain("Alias: Ken Griffey");
  });

  it("reads a managing stint as each side's sport calls it, lowercased (NEO-771)", async () => {
    const managing = (team: string, fromYear: number) => ({
      teamId: `t-${team}`,
      team,
      fromYear,
      toYear: fromYear + 1,
      role: "manager",
    });
    const keep = side({
      name: "Ken Griffey Jr.",
      sport: "Football",
      managingStintLabel: "Head coach",
      stints: [managing("Bengals", 2001)],
    });
    const merge = side({ name: "Ken Griffey", stints: [managing("Reds", 1990)] });
    await openToPreview(
      previewOf({
        keep,
        merge,
        result: { ...keep, stints: [managing("Bengals", 2001), managing("Reds", 1990)] },
      }),
    );
    expect(screen.getByRole("group", { name: "Kept player: Ken Griffey Jr." }).textContent).toContain(
      "Bengals · 2001–2002 · head coach",
    );
    expect(screen.getByRole("group", { name: "Merged-away player: Ken Griffey" }).textContent).toContain(
      "Reds · 1990–1991 · manager",
    );
    // What moves reads the result, which is the kept row's sport.
    const moves = screen.getByRole("heading", { name: "What moves" }).parentElement!;
    expect(moves.textContent).toContain("Stint: Reds · 1990–1991 · head coach");
  });

  it("reads a coach stint as 'coach' on every sport (NEO-858)", async () => {
    const coaching = (team: string, fromYear: number) => ({
      teamId: `t-${team}`,
      team,
      fromYear,
      toYear: fromYear + 1,
      role: "coach",
    });
    const keep = side({
      name: "Ken Griffey Jr.",
      sport: "Football",
      managingStintLabel: "Head coach",
      stints: [coaching("Bengals", 2001)],
    });
    const merge = side({ name: "Ken Griffey", stints: [coaching("Reds", 1990)] });
    await openToPreview(
      previewOf({ keep, merge, result: { ...keep, stints: [coaching("Bengals", 2001), coaching("Reds", 1990)] } }),
    );
    expect(screen.getByRole("group", { name: "Kept player: Ken Griffey Jr." }).textContent).toContain(
      "Bengals · 2001–2002 · coach",
    );
    expect(screen.getByRole("group", { name: "Merged-away player: Ken Griffey" }).textContent).toContain(
      "Reds · 1990–1991 · coach",
    );
  });

  it("gives a playing stint no role word: the server sends its role as null (NEO-858)", async () => {
    const playing = (team: string, fromYear: number) => ({
      teamId: `t-${team}`,
      team,
      fromYear,
      toYear: fromYear + 1,
      role: null,
    });
    const keep = side({ name: "Ken Griffey Jr.", stints: [playing("Mariners", 1989)] });
    const merge = side({ name: "Ken Griffey", stints: [playing("Reds", 1990)] });
    await openToPreview(
      previewOf({ keep, merge, result: { ...keep, stints: [playing("Mariners", 1989), playing("Reds", 1990)] } }),
    );
    expect(screen.getByText("Mariners · 1989–1990", { exact: true })).toBeTruthy();
    expect(screen.getByText("Reds · 1990–1991", { exact: true })).toBeTruthy();
    expect(screen.getByText("Stint: Reds · 1990–1991", { exact: true })).toBeTruthy();
  });

  it("says nothing moves when the merged-away player holds nothing", async () => {
    await openToPreview(previewOf({ merge: side({ name: "Ken Griffey", cardCount: 0 }) }));
    expect(screen.getByText("No cards or details to move.")).toBeTruthy();
  });

  it("lists each conflict under 'Where they differ', above 'What moves'", async () => {
    await openToPreview(
      previewOf({
        conflicts: [{ field: "Birth year", kept: "1969", dropped: "1970" }],
      }),
    );
    const differ = screen.getByRole("heading", { name: "Where they differ" });
    expect(screen.getByText("Birth year: 1969 (kept), 1970 (dropped)")).toBeTruthy();
    const moves = screen.getByRole("heading", { name: "What moves" });
    expect(
      differ.compareDocumentPosition(moves) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("omits 'Where they differ' when nothing conflicts", async () => {
    await openToPreview();
    expect(screen.queryByRole("heading", { name: "Where they differ" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Both have a value" })).toBeNull();
  });

  it("states that the merge cannot be undone", async () => {
    await openToPreview();
    expect(
      screen.getByText(
        "Ken Griffey (b. 1970) is deleted once everything has moved. There is no undo.",
      ),
    ).toBeTruthy();
  });

  it("keeps the preview it read, without asking again, while the operator waits", async () => {
    await openToPreview();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(previewQuery).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Swap
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog swap", () => {
  it("offers to keep the other player, with their birth year", async () => {
    await openToPreview();
    expect(
      screen.getByRole("button", { name: "Keep Ken Griffey, b. 1970 instead" }),
    ).toBeTruthy();
  });

  it("re-reads the preview the other way round and re-titles", async () => {
    await openToPreview();
    const swapped = previewOf({
      keep: side({ name: "Ken Griffey", birthYear: 1970 }),
      merge: side({ name: "Ken Griffey Jr." }),
      fingerprint: "fp-2",
    });
    previewQuery.mockResolvedValue(swapped);
    fireEvent.click(screen.getByRole("button", { name: /Keep Ken Griffey, b\. 1970 instead/ }));
    await screen.findByRole("heading", { name: "Merge Ken Griffey Jr. (b. 1969) into Ken Griffey (b. 1970)?" });
    expect(previewQuery).toHaveBeenCalledTimes(2);
    expect(previewQuery).toHaveBeenLastCalledWith("playerMerge.mergePreview", {
      keepId: OPEN_ID,
      mergeId: OTHER_ID,
    });
  });

  it("holds the old preview's confirm off while the new one loads", async () => {
    await openToPreview();
    const pending = deferred<unknown>();
    previewQuery.mockReturnValue(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: /instead/ }));
    expect(await screen.findByText("Comparing the two players…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, merge" })).toBeNull();
    // The swapped title is already final while the new preview loads.
    expect(
      screen.getByRole("heading", { name: "Merge Ken Griffey Jr. (b. 1969) into Ken Griffey (b. 1970)?" }),
    ).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Different names / sports warning (R1)
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog different-players warning", () => {
  const warning = (text: RegExp) => screen.queryByText(text);

  it("shows nothing for the same name and sport", async () => {
    await openToPreview();
    expect(warning(/Different names/)).toBeNull();
    expect(warning(/Different sports/)).toBeNull();
  });

  it("warns about the sports, both named side by side, and Merge stays allowed", async () => {
    await openToPreview(
      previewOf({
        differs: { names: false, sports: true },
        merge: side({ name: "Ken Griffey", birthYear: 1970, sport: "Soccer" }),
      }),
    );
    const line = screen.getByText("Different sports: Soccer (goes away) → Baseball (keeps)");
    expect(warning(/Different names/)).toBeNull();
    expect(yesMerge().getAttribute("aria-disabled")).toBeNull();
    expect(yesMerge().getAttribute("aria-describedby")).toBe(line.parentElement!.id);
  });

  it("warns about the names", async () => {
    await openToPreview(
      previewOf({
        differs: { names: true, sports: false },
        merge: side({ name: "Bassel Jradi", birthYear: 1993 }),
      }),
    );
    expect(
      screen.getByText("Different names: Bassel Jradi (goes away) → Ken Griffey Jr. (keeps)"),
    ).toBeTruthy();
    expect(warning(/Different sports/)).toBeNull();
  });

  it("warns about both, names first, sits under the title, and joins the refusal in aria-describedby", async () => {
    await openToPreview(
      previewOf({
        differs: { names: true, sports: true },
        merge: side({ name: "Bassel Jradi", sport: "Soccer" }),
        refusal: "No.",
      }),
    );
    const names = screen.getByText(/^Different names:/);
    const sports = screen.getByText(/^Different sports:/);
    expect(names.compareDocumentPosition(sports) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const title = screen.getByRole("heading", { level: 2 });
    expect(
      title.compareDocumentPosition(names) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(title.nextElementSibling).toBe(names.parentElement);
    expect(yesMerge().getAttribute("aria-describedby")).toBe(
      `${screen.getByRole("alert").id} ${names.parentElement!.id}`,
    );
  });
});

// ---------------------------------------------------------------------------
// Refusal
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog refusal", () => {
  it("shows the refusal as an alert and refuses Yes, merge", async () => {
    await openToPreview(previewOf({ refusal: "These two are both linked to MLB." }));
    expect(screen.getByRole("alert").textContent).toBe("These two are both linked to MLB.");
    const yes = screen.getByRole("button", { name: "Yes, merge" });
    expect(yes.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(yes);
    expect(mergeStepMutation).not.toHaveBeenCalled();
  });

  it("points Yes, merge at the refusal, so its reason is read with the button", async () => {
    await openToPreview(previewOf({ refusal: "These two are both linked to MLB." }));
    const refusal = screen.getByRole("alert");
    expect(refusal.id).not.toBe("");
    expect(yesMerge().getAttribute("aria-describedby")).toBe(refusal.id);
  });

  it("gives Yes, merge no description when nothing refuses or differs", async () => {
    await openToPreview();
    expect(yesMerge().hasAttribute("aria-describedby")).toBe(false);
  });

  it("shows the MLB and Wikidata refusals in full on one alert", async () => {
    const refusal =
      "These two are linked to different MLB players, so they're two people. If one link is wrong, Remove Sync Links on that player first, then merge.";
    await openToPreview(previewOf({ refusal }));
    expect(screen.getByRole("alert").textContent).toBe(refusal);
  });

  it("drops the no-undo line when the merge is refused", async () => {
    await openToPreview(previewOf({ refusal: "No." }));
    expect(screen.queryByText(/There is no undo/)).toBeNull();
  });

  it("still lets the operator swap away from a refused pair", async () => {
    await openToPreview(previewOf({ refusal: "No." }));
    previewQuery.mockResolvedValue(previewOf({ fingerprint: "fp-2" }));
    fireEvent.click(screen.getByRole("button", { name: /instead/ }));
    await waitFor(() => expect(previewQuery).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("No.")).toBeNull());
  });
});

// ---------------------------------------------------------------------------
// Running the merge
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog merge loop", () => {
  it("feeds each answer's next back in until merged, then reports the result", async () => {
    await openToPreview(previewOf({ fingerprint: "fp-9" }));
    mergeStepMutation
      .mockResolvedValueOnce(stepMoved(3, { phase: "cameos", cursor: null }))
      .mockResolvedValueOnce(stepMoved(0, { phase: "binders", cursor: "b1" }))
      .mockResolvedValueOnce(stepMoved(0, { phase: "questions", cursor: null }))
      .mockResolvedValueOnce(stepMoved(0, { phase: "finish", cursor: null }))
      .mockResolvedValueOnce(MERGED);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
    const args = mergeStepMutation.mock.calls.map((c) => c[0]);
    expect(args).toEqual([
      { keepId: OTHER_ID, mergeId: OPEN_ID, fingerprint: "fp-9", phase: "cards", cursor: null },
      { keepId: OTHER_ID, mergeId: OPEN_ID, fingerprint: "fp-9", phase: "cameos", cursor: null },
      { keepId: OTHER_ID, mergeId: OPEN_ID, fingerprint: "fp-9", phase: "binders", cursor: "b1" },
      { keepId: OTHER_ID, mergeId: OPEN_ID, fingerprint: "fp-9", phase: "questions", cursor: null },
      { keepId: OTHER_ID, mergeId: OPEN_ID, fingerprint: "fp-9", phase: "finish", cursor: null },
    ]);
    expect(onMerged).toHaveBeenCalledWith({
      keepId: OTHER_ID,
      keepName: "Ken Griffey Jr.",
      keepBirthYear: 1969,
      mergeName: "Ken Griffey",
    });
  });

  it("reports 'Moving cards… N of M' as cards move, then each phase's line", async () => {
    await openToPreview(previewOf({ merge: side({ name: "Ken Griffey", cardCount: 10 }) }));
    const gates = Array.from({ length: 6 }, () => deferred<unknown>());
    gates.forEach((g) => mergeStepMutation.mockReturnValueOnce(g.promise));
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));

    await waitFor(() => expect(status()).toContain("Moving cards… 0 of 10"));
    await act(async () => gates[0].resolve(stepMoved(4, { phase: "cards", cursor: "c1" })));
    await waitFor(() => expect(status()).toContain("Moving cards… 4 of 10"));
    await act(async () => gates[1].resolve(stepMoved(6, { phase: "cameos", cursor: null })));
    await waitFor(() => expect(status()).toContain("Moving cameos…"));
    await act(async () => gates[2].resolve(stepMoved(0, { phase: "binders", cursor: null })));
    await waitFor(() => expect(status()).toContain("Updating binders…"));
    await act(async () => gates[3].resolve(stepMoved(0, { phase: "questions", cursor: null })));
    await waitFor(() => expect(status()).toContain("Updating MLB questions…"));
    await act(async () => gates[4].resolve(stepMoved(0, { phase: "finish", cursor: null })));
    await waitFor(() => expect(status()).toContain("Finishing up…"));
    await act(async () => gates[5].resolve(MERGED));
    await waitFor(() => expect(onMerged).toHaveBeenCalled());
  });

  it("announces phases only: the moved count is aria-hidden, the phase text is not", async () => {
    await openToPreview(previewOf({ merge: side({ name: "Ken Griffey", cardCount: 10 }) }));
    const gates = [deferred<unknown>(), deferred<unknown>()];
    gates.forEach((g) => mergeStepMutation.mockReturnValueOnce(g.promise));
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(status()).toContain("Moving cards… 0 of 10"));
    const region = screen.getByText(/Moving cards…/, { selector: "p" });
    const spoken = () => {
      const copy = region.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
      return copy.textContent?.trim();
    };
    expect(spoken()).toBe("Moving cards…");
    await act(async () => gates[0].resolve(stepMoved(4, { phase: "cards", cursor: "c1" })));
    await waitFor(() => expect(status()).toContain("Moving cards… 4 of 10"));
    expect(spoken()).toBe("Moving cards…");
    expect(region.querySelector('[aria-hidden="true"]')?.textContent).toBe("4 of 10");
    await act(async () => gates[1].resolve(MERGED));
  });

  it("shows the finishing line before the last answer", async () => {
    await openToPreview();
    const gate = deferred<unknown>();
    mergeStepMutation
      .mockResolvedValueOnce(stepMoved(3, { phase: "finish", cursor: null }))
      .mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(status()).toContain("Finishing up…"));
    await act(async () => gate.resolve(MERGED));
    await waitFor(() => expect(onMerged).toHaveBeenCalled());
  });

  it("leaves out 'of M' when the card count is capped", async () => {
    await openToPreview(
      previewOf({
        merge: side({ name: "Ken Griffey", cardCount: 2000, cardCountCapped: true }),
      }),
    );
    const gate = deferred<unknown>();
    mergeStepMutation
      .mockResolvedValueOnce(stepMoved(500, { phase: "cards", cursor: "c1" }))
      .mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(status()).toContain("Moving cards… 500"));
    expect(status()).not.toContain(" of ");
    await act(async () => gate.resolve(MERGED));
  });

  it("never counts past the card total", async () => {
    await openToPreview(previewOf({ merge: side({ name: "Ken Griffey", cardCount: 5 }) }));
    const gate = deferred<unknown>();
    mergeStepMutation
      .mockResolvedValueOnce(stepMoved(9, { phase: "cards", cursor: "c1" }))
      .mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(status()).toContain("Moving cards… 5 of 5"));
    await act(async () => gate.resolve(MERGED));
  });

  it("refuses presses while it runs: confirm reads Merging…, cancel and swap are aria-disabled", async () => {
    await openToPreview();
    const gate = deferred<unknown>();
    mergeStepMutation.mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await screen.findByRole("button", { name: "Merging…" });
    expect(yesMerge().getAttribute("aria-disabled")).toBe("true");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(cancel);
    fireEvent.click(screen.getByRole("button", { name: /instead/ }));
    fireEvent.click(yesMerge());
    expect(onCloseSpy).not.toHaveBeenCalled();
    expect(previewQuery).toHaveBeenCalledTimes(1);
    expect(mergeStepMutation).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve(MERGED));
  });

  it("errors, and does not call onMerged, after five identical answers that moved nothing", async () => {
    await openToPreview();
    mergeStepMutation.mockResolvedValue(stepMoved(0, { phase: "cards", cursor: "stuck" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
    expect(onMerged).not.toHaveBeenCalled();
    // first answer seeds the run, then five repeats trip the guard.
    expect(mergeStepMutation).toHaveBeenCalledTimes(6);
    expect(
      screen.getByText(/The merge stopped before it finished\. Press Yes, merge to carry on/),
    ).toBeTruthy();
  });

  it("does not trip the stall guard while cards keep moving on the same cursor", async () => {
    await openToPreview(previewOf({ merge: side({ name: "Ken Griffey", cardCount: 100 }) }));
    for (let i = 0; i < 7; i++) {
      mergeStepMutation.mockResolvedValueOnce(stepMoved(1, { phase: "cards", cursor: "same" }));
    }
    mergeStepMutation.mockResolvedValueOnce(MERGED);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
  });

  it("errors when the server says continue without saying where", async () => {
    await openToPreview();
    mergeStepMutation.mockResolvedValueOnce(stepMoved(1, null));
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
    expect(onMerged).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Errors and resume
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog errors", () => {
  it("shows a ConvexError's message in an alert and frees the buttons", async () => {
    await openToPreview();
    mergeStepMutation.mockRejectedValueOnce(
      new ConvexError("These players changed while you were looking. Reopen to compare again."),
    );
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "These players changed while you were looking. Reopen to compare again.",
    );
    expect(yesMerge().getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("falls back to the carry-on line for an error that is not the server's message", async () => {
    await openToPreview();
    mergeStepMutation.mockRejectedValueOnce(new Error("Server Error: boom"));
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "The merge stopped before it finished. Press Yes, merge to carry on where it left off.",
    );
    expect(alert.textContent).not.toContain("boom");
  });

  it("pressing Yes, merge again after an error runs the merge again and clears the alert", async () => {
    await openToPreview();
    mergeStepMutation.mockRejectedValueOnce(new ConvexError("Try again."));
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await screen.findByRole("alert");
    mergeStepMutation.mockResolvedValueOnce(MERGED);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
    expect(mergeStepMutation).toHaveBeenCalledTimes(2);
    expect(mergeStepMutation.mock.calls[1][0]).toMatchObject({ phase: "cards", cursor: null });
  });

  it("does not report a merge that failed", async () => {
    await openToPreview();
    mergeStepMutation.mockRejectedValueOnce(new ConvexError("Nope."));
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await screen.findByRole("alert");
    expect(onMerged).not.toHaveBeenCalled();
  });

  it("shows the gone line with only Cancel when the preview comes back null", async () => {
    await openToPreview(null);
    expect(
      await screen.findByText("One of these players is gone, so there is nothing to merge."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, merge" })).toBeNull();
    expect(screen.queryByRole("button", { name: /instead/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("shows the read's own failure when the preview cannot be read, with only Cancel", async () => {
    previewQuery.mockRejectedValue(new Error("network"));
    openDialog();
    await pickOther().catch(() => undefined);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Could not compare these players.");
    expect(screen.queryByRole("button", { name: "Yes, merge" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Focus and keyboard
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog focus and keyboard", () => {
  it("cancels on Escape and returns focus to the trigger", async () => {
    const trigger = openDialog();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Player to keep" }), {
      key: "Escape",
    });
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("cancels on Cancel in the preview and returns focus to the trigger", async () => {
    const trigger = await openToPreview();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(mergeStepMutation).not.toHaveBeenCalled();
  });

  it("refuses Escape while the merge runs", async () => {
    await openToPreview();
    const gate = deferred<unknown>();
    mergeStepMutation.mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await screen.findByRole("button", { name: "Merging…" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Merging…" }), { key: "Escape" });
    expect(onCloseSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    await act(async () => gate.resolve(MERGED));
  });

  it("does not close on a click on the scrim while the merge runs", async () => {
    await openToPreview();
    const gate = deferred<unknown>();
    mergeStepMutation.mockReturnValueOnce(gate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await screen.findByRole("button", { name: "Merging…" });
    const dialog = screen.getByRole("dialog");
    fireEvent.click(dialog.parentElement ?? dialog);
    expect(onCloseSpy).not.toHaveBeenCalled();
    await act(async () => gate.resolve(MERGED));
  });

  it("makes the page behind inert while open and releases it on close", async () => {
    const trigger = openDialog();
    expect(trigger.closest("[inert]") ?? trigger.hasAttribute("inert")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Player to keep" }), {
      key: "Escape",
    });
    await waitFor(() => expect(trigger.closest("[inert]")).toBeNull());
  });
});

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

describe("PlayerMergeDialog success", () => {
  it("hands the kept player's id and both names to the host, once", async () => {
    await openToPreview();
    mergeStepMutation.mockResolvedValueOnce(MERGED);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
    expect(onMerged).toHaveBeenCalledWith({
      keepId: OTHER_ID,
      keepName: "Ken Griffey Jr.",
      keepBirthYear: 1969,
      mergeName: "Ken Griffey",
    });
  });

  it("after a swap, keeps the open player and names them as kept", async () => {
    await openToPreview();
    previewQuery.mockResolvedValue(
      previewOf({
        keep: side({ name: "Ken Griffey", birthYear: 1970 }),
        merge: side({ name: "Ken Griffey Jr." }),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /instead/ }));
    await screen.findByRole("heading", { name: "Merge Ken Griffey Jr. (b. 1969) into Ken Griffey (b. 1970)?" });
    mergeStepMutation.mockResolvedValueOnce(MERGED);
    fireEvent.click(screen.getByRole("button", { name: "Yes, merge" }));
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
    expect(onMerged).toHaveBeenCalledWith({
      keepId: OPEN_ID,
      keepName: "Ken Griffey",
      keepBirthYear: 1970,
      mergeName: "Ken Griffey Jr.",
    });
    expect(mergeStepMutation.mock.calls[0][0]).toMatchObject({
      keepId: OPEN_ID,
      mergeId: OTHER_ID,
    });
  });
});
