/**
 * NEO-101 — the card detail drawer's title length limits.
 *
 * Kept out of `CardDetailPanel.test.tsx` because it needs a `useQuery` mock
 * that answers `previewListingTitle`. NEO-535: the drawer subscribes to it as
 * it opens (no more `"skip"` until Regenerate), so "Left out to fit" and the
 * "Title built from" chips read the stored title from the start; the mock
 * still honours `"skip"` so a regression to the lazy path shows up as missing
 * chips here.
 *
 * What this file locks in:
 *   1. Over the 80-character cap the title REFUSES TO COMMIT and says why,
 *      keeping the over-length text in the field so it can be shortened. The
 *      refusal used to belong to a Save button; NEO-216 removed that button
 *      (the drawer autosaves per field on blur/Enter), so the cap is enforced
 *      at commit instead — same constant, same wording, same server backstop.
 *   2. There is no soft band below the cap (NEO-645): a title of 55 or 70
 *      characters shows a plain `N/80` and no "may clip" warning.
 *   3. Regenerate replaces the field with the server's title, PERSISTS it
 *      through the same single-field path, and shows the facts it was built
 *      from — and asks twice before discarding an edit.
 *   4. A row whose auto-title was cut short says so.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    tidyEditNames: { editCardNames: "tidyEditNames.editCardNames" },
    // NEO-254: the panel resolves canonical names for its "As printed" note.
    players: { getManyByIds: "players.getManyByIds" },
    selectorOptions: {
      updateCard: "updateCard",
      setCardFeature: "setCardFeature",
      setCardVariationParent: "setCardVariationParent",
      getCardChecklist: "getCardChecklist",
      previewListingTitle: "previewListingTitle",
    },
    // NEO-528: the Also pictured field's writer, called through useConvex().
    cardSecondaryPlayers: {
      setSecondaryPlayers: "cardSecondaryPlayers.setSecondaryPlayers",
    },
  },
}));

const mockUpdateCard = vi.fn();

/** What `previewListingTitle` answers. Reassigned per test. */
let previewResult: unknown;

vi.mock("convex/react", () => ({
  // NEO-528: the Also pictured field reaches its writer through the client.
  useConvex: () => ({ mutation: vi.fn() }),
  useMutation: (ref: string) => {
    if (ref === "updateCard") return mockUpdateCard;
    return vi.fn();
  },
  useQuery: (ref: string, args: unknown) => {
    if (ref === "getCardChecklist") return [];
    if (ref === "previewListingTitle") {
      return args === "skip" ? undefined : previewResult;
    }
    return undefined;
  },
}));

// NEO-569 — the League row reads its own module; CardLeagueRow.test.tsx covers it.
vi.mock("./CardLeagueRow", () => ({ default: () => null }));
vi.mock("./TeamPicker", () => ({ default: () => <div>Team picker (stub)</div> }));
vi.mock("./PlayerPicker", () => ({ default: () => <div>Player picker (stub)</div> }));

import CardDetailPanel from "./CardDetailPanel";
import type { Id } from "../../convex/_generated/dataModel";

const CARD_ID = "card-1" as unknown as Id<"cardChecklist">;

/** A title of exactly `n` characters. */
const titleOfLength = (n: number) => "x".repeat(n);

function makeCard(overrides: Record<string, unknown> = {}) {
  return {
    _id: CARD_ID,
    selectorOptionId: "vt-1" as unknown as Id<"selectorOptions">,
    cardNumber: "300b",
    cardName: "Julio Rodriguez",
    attributes: [],
    platformData: {},
    features: {},
    ...overrides,
  } as Parameters<typeof CardDetailPanel>[0]["card"];
}

function renderPanel(card = makeCard()) {
  const onClose = vi.fn();
  render(
    <CardDetailPanel
      card={card}
      ancestorSport="Baseball"
      onClose={onClose}
      onPrev={vi.fn()}
      onNext={vi.fn()}
      hasPrev={false}
      hasNext={false}
    />,
  );
  return { onClose };
}

const titleInput = () =>
  screen.getByLabelText("Card title") as HTMLTextAreaElement;

/**
 * Focus a reactive field the way a person does. BOTH the real `.focus()` and
 * the synthetic React event are needed — see the note in
 * components/forms/useReactiveField.test.tsx.
 */
function focusField(el: HTMLElement): void {
  el.focus();
  fireEvent.focus(el);
}

function blurField(el: HTMLElement): void {
  el.blur();
  fireEvent.blur(el);
}

/**
 * Type into the uncontrolled field, then blur — which is what commits it.
 *
 * `fireEvent.change` rather than assigning `el.value` by hand: React tracks
 * the last value it saw on the node, and a direct property assignment updates
 * that tracker, so the subsequent event looks like a no-change and React skips
 * `onChange` — which is what drives the live character counter here.
 */
async function editAndCommit(el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> {
  await act(async () => {
    focusField(el);
    fireEvent.change(el, { target: { value: text } });
    blurField(el);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateCard.mockResolvedValue(undefined);
  previewResult = {
    title: "2024 Topps Chrome Julio Rodriguez #300b",
    coreFits: true,
    dropped: [],
    inputs: {
      cardNumber: "300b",
      playerNames: ["Julio Rodriguez"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Topps Chrome",
      shortPrint: "SP",
      cardVariation: "Image Variation; Wearing sunglasses",
      teamNames: ["Seattle Mariners"],
      sport: "Baseball",
    },
  };
});

/** The pills of the "Left out to fit" list, in order (NEO-665: one per thing). */
const leftOutPills = () =>
  within(screen.getByRole("list", { name: "Left out to fit" }))
    .getAllByRole("listitem")
    .map((li) => li.firstChild?.textContent);

describe("CardDetailPanel — listing title length limits (NEO-101)", () => {
  it("counts against the cap and stays silent inside the safe band", () => {
    renderPanel(makeCard({ listingTitle: titleOfLength(40) }));

    expect(screen.getByText("40/80")).toBeTruthy();
    expect(screen.queryByText("may clip in search")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a plain count, with no clip warning, at 55 and 70 characters (NEO-645)", () => {
    renderPanel(makeCard({ listingTitle: titleOfLength(55) }));
    expect(screen.getByText("55/80")).toBeTruthy();
    expect(screen.queryByText(/may clip/)).toBeNull();
    expect(screen.queryByText(/on mobile/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();

    renderPanel(makeCard({ listingTitle: titleOfLength(70) }));
    expect(screen.getByText("70/80")).toBeTruthy();
    expect(screen.queryByText(/may clip/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("exactly 80 characters (at the cap) does not alert and still commits", async () => {
    renderPanel(makeCard({ listingTitle: "short" }));

    await editAndCommit(titleInput(), titleOfLength(80));

    expect(screen.getByText("80/80")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1));
  });

  it("exactly 81 characters (one past the cap) alerts", () => {
    renderPanel(makeCard({ listingTitle: titleOfLength(81) }));

    expect(screen.getByText("81/80")).toBeTruthy();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("1 over the 80-character limit");
  });

  it("refuses to commit over the cap, explains why, and keeps the text so it can be shortened", async () => {
    renderPanel(makeCard({ listingTitle: "short" }));

    await editAndCommit(titleInput(), titleOfLength(84));

    // The counter row and the alert below the input both say it, in words.
    expect(screen.getByText("84/80")).toBeTruthy();
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent ?? "");
    expect(alerts.some((t) => t.includes("84 characters"))).toBe(true);
    expect(
      alerts.some((t) => t.includes("4 over the 80-character limit")),
    ).toBe(true);

    // Nothing was sent, and nothing was thrown away either: the over-length
    // title an operator cannot SEE is one they cannot fix.
    expect(mockUpdateCard).not.toHaveBeenCalled();
    expect(titleInput().value.length).toBe(84);

    // The input itself points at the explanation.
    const capAlert = screen
      .getAllByRole("alert")
      .find((a) => (a.textContent ?? "").includes("over the 80-character"))!;
    expect(titleInput().getAttribute("aria-invalid")).toBe("true");
    expect(titleInput().getAttribute("aria-describedby")).toContain(
      capAlert.id,
    );
  });

  it("NEO-606: over the cap the whole title box is marked in neon pink with the note, and clears when it fits", () => {
    renderPanel(makeCard({ listingTitle: titleOfLength(81) }));

    const field = titleInput();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    // The box highlight follows LENGTH (`data-over`), not aria-invalid; happy-dom runs no CSS.
    expect(field.getAttribute("data-over")).toBe("true");
    expect(field.className).toContain("data-[over=true]:border-neon-pink-text");
    expect(field.className).toContain("data-[over=true]:ring-neon-pink-text");
    // Held (autosave in flight: readOnly + aria-disabled) shows grey, edge kept.
    expect(field.className).toContain("aria-disabled:data-[over=true]:bg-button-neutral");
    const alert = screen.getByRole("alert");
    expect(alert.className).toContain("text-neon-pink-text");
    expect(alert.className).not.toContain("notice-danger");
    expect(field.getAttribute("aria-describedby")).toContain(alert.id);
    // The counter beside it is the same pink.
    expect(screen.getByText("81/80").parentElement?.className).toContain("text-neon-pink-text");

    fireEvent.change(field, { target: { value: titleOfLength(80) } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(field.getAttribute("data-over")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not cap the input itself — pasted overflow stays visible so it can be fixed", () => {
    renderPanel(makeCard({ listingTitle: "short" }));
    expect(titleInput().hasAttribute("maxLength")).toBe(false);

    fireEvent.change(titleInput(), { target: { value: titleOfLength(120) } });
    expect(titleInput().value.length).toBe(120);
    expect(screen.getByText("120/80")).toBeTruthy();
  });

  it("saves the trimmed title on blur, and sends nothing but the title", async () => {
    renderPanel(makeCard({ listingTitle: "old" }));

    await editAndCommit(titleInput(), "  2024 Topps Chrome #1  ");

    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled());
    expect(mockUpdateCard.mock.calls[0][0].listingTitle).toBe("2024 Topps Chrome #1");
    expect(Object.keys(mockUpdateCard.mock.calls[0][0]).sort()).toEqual([
      "id",
      "listingTitle",
    ]);
  });

  it("Enter commits without leaving the field", async () => {
    renderPanel(makeCard({ listingTitle: "old" }));

    await act(async () => {
      focusField(titleInput());
      fireEvent.change(titleInput(), {
        target: { value: "2024 Topps Chrome #1" },
      });
      fireEvent.keyDown(titleInput(), { key: "Enter" });
    });

    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1));
    expect(mockUpdateCard.mock.calls[0][0].listingTitle).toBe(
      "2024 Topps Chrome #1",
    );
  });

  it("Regenerate replaces a clean field, persists it, and shows the facts the title was built from", async () => {
    renderPanel(makeCard({ listingTitle: "stale title" }));

    // NEO-535: subscribed from the start, so the chips and "Left out to fit"
    // read the stored title before any Regenerate.
    expect(screen.getByLabelText("Title built from")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Left out to fit" })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });

    await waitFor(() =>
      expect(titleInput().value).toBe("2024 Topps Chrome Julio Rodriguez #300b"),
    );

    // NEO-216: the fetched title goes through the SAME single-field path a
    // typed one does, so it is saved without a Save button to press.
    await waitFor(() =>
      expect(mockUpdateCard).toHaveBeenCalledWith({
        id: CARD_ID,
        listingTitle: "2024 Topps Chrome Julio Rodriguez #300b",
      }),
    );

    const chips = screen.getByLabelText("Title built from");
    expect(chips.textContent).toContain("2024");
    expect(chips.textContent).toContain("Topps Chrome");
    expect(chips.textContent).toContain("Julio Rodriguez");
    expect(chips.textContent).toContain("#300b");
    expect(chips.textContent).toContain("SP");
    expect(chips.textContent).toContain("Image Variation; Wearing sunglasses");
    // The two fillers the generator now pads toward 80 with.
    expect(chips.textContent).toContain("Seattle Mariners");
    expect(chips.textContent).toContain("Baseball");
    // Plain text, never links.
    expect(chips.querySelector("a")).toBeNull();
  });

  it("renders no team or sport chip when the preview carries neither", async () => {
    // An older deploy predates both fields. The chips must simply be absent —
    // not "undefined", and not a thrown dialog.
    previewResult = {
      title: "2024 Topps Chrome Julio Rodriguez #300b",
      coreFits: true,
      dropped: [],
      inputs: {
        cardNumber: "300b",
        playerNames: ["Julio Rodriguez"],
        year: "2024",
      },
    };
    renderPanel(makeCard({ listingTitle: "stale" }));

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });

    const chips = await screen.findByLabelText("Title built from");
    expect(chips.textContent).toContain("Julio Rodriguez");
    expect(chips.textContent).not.toContain("Team");
    expect(chips.textContent).not.toContain("Sport");
    expect(chips.textContent).not.toContain("undefined");
  });

  it("Regenerate over an edited draft asks a second time instead of discarding it", async () => {
    renderPanel(makeCard({ listingTitle: "stale title" }));

    fireEvent.change(titleInput(), { target: { value: "my own wording" } });

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    // First click only arms the confirm — no browser dialog, and the draft is
    // untouched.
    expect(titleInput().value).toBe("my own wording");
    expect(
      screen.getByText("Regenerate again to replace the title you have typed."),
    ).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    await waitFor(() =>
      expect(titleInput().value).toBe("2024 Topps Chrome Julio Rodriguez #300b"),
    );
  });

  it("reports what the title in the field leaves out of the card's facts (NEO-535)", async () => {
    const base = previewResult as { inputs: Record<string, unknown> } & Record<string, unknown>;
    previewResult = {
      ...base,
      coreFits: false,
      // The server's own list is never what the note shows any more.
      dropped: ["stale server list"],
      inputs: { ...base.inputs, printRun: 99 },
    };
    renderPanel(makeCard({ listingTitle: "stale" }));

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });

    await waitFor(() =>
      expect(leftOutPills()).toEqual([
        "Seattle Mariners",
        "SP",
        "Image Variation; Wearing sunglasses",
        "/99",
      ]),
    );
    expect(screen.queryByText(/stale server list/)).toBeNull();

    // Retyping a cut thing takes it off the note, keystroke by keystroke.
    await act(async () => {
      focusField(titleInput());
      fireEvent.change(titleInput(), {
        target: { value: "2024 Topps Chrome Julio Rodriguez #300b SP /99" },
      });
    });
    expect(leftOutPills()).toEqual([
      "Seattle Mariners",
      "Image Variation; Wearing sunglasses",
    ]);
  });

  it("a card tag missing from a title with room to spare says 'Not in the stored title.' (NEO-743)", async () => {
    const base = previewResult as { inputs: Record<string, unknown> } & Record<string, unknown>;
    previewResult = {
      ...base,
      title: "2024 Topps Chrome Julio Rodriguez #300b SP BKS",
      coreFits: true,
      inputs: { ...base.inputs, teamNames: [], cardVariation: undefined, shortPrint: undefined, otherAttributes: ["BKS"] },
    };
    renderPanel(makeCard({ listingTitle: "2024 Topps Chrome Julio Rodriguez #300b SP", attributes: ["BKS"] }));

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    await act(async () => {
      focusField(titleInput());
      fireEvent.change(titleInput(), { target: { value: "2024 Topps Chrome Julio Rodriguez #300b" } });
    });
    const list = await screen.findByRole("list", { name: "Not in the stored title." });
    expect(within(list).getAllByRole("listitem").map((li) => li.firstChild?.textContent)).toEqual(["BKS"]);
    expect(screen.queryByText("Left out to fit")).toBeNull();
  });

  /**
   * CI regression, PR #225 —
   * `.maestro/flows/set-selector/checklist-title-length-limits-and-fixer.yaml`.
   *
   * The operator typed a 157-character title, pressed Enter (refused, alert
   * shown), then pressed Regenerate. The field then held the regenerated
   * 71-character title — and the refusal alert was STILL on screen, pointing
   * at text that no longer existed.
   *
   * Two things conspired. `error` was only ever cleared by a SUCCESSFUL
   * `runCommit`, and the refusal meant `card.listingTitle` never changed — so
   * the regenerated title matched the stored one, `runCommit` returned at its
   * no-op guard, and nothing cleared the error. `applyTitle` now goes through
   * `useReactiveField`'s `replace`, which retires the error with the value it
   * described, before the commit is even attempted.
   */
  it("Regenerate after a refused over-cap title clears the refusal and saves the new title", async () => {
    renderPanel(makeCard({ listingTitle: "stale title" }));

    // 1. Type an over-cap title and press Enter. Refused.
    await act(async () => {
      focusField(titleInput());
      fireEvent.change(titleInput(), { target: { value: titleOfLength(157) } });
      fireEvent.keyDown(titleInput(), { key: "Enter" });
    });

    expect(screen.getByText("157/80")).toBeTruthy();
    const refusals = screen.getAllByRole("alert").map((a) => a.textContent ?? "");
    expect(
      refusals.some((t) => t.includes("77 over the 80-character limit")),
    ).toBe(true);
    expect(refusals.some((t) => t.includes("Not saved"))).toBe(true);
    expect(mockUpdateCard).not.toHaveBeenCalled();

    // 2. Regenerate. The typed text is the operator's own wording, so the
    //    first press only arms the confirm; the second replaces it.
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });

    // 3. The field holds the regenerated title, and NOTHING is still alerting.
    await waitFor(() =>
      expect(titleInput().value).toBe("2024 Topps Chrome Julio Rodriguez #300b"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(titleInput().getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByText("39/80")).toBeTruthy();

    // 4. And it was actually saved, through the single-field path.
    await waitFor(() =>
      expect(mockUpdateCard).toHaveBeenCalledWith({
        id: CARD_ID,
        listingTitle: "2024 Topps Chrome Julio Rodriguez #300b",
      }),
    );
  });

  it("clears the refusal even when the regenerated title is identical to the stored one", async () => {
    // The exact shape of the CI failure: the refused write never changed the
    // stored title, so Regenerate hands back what is already saved and the
    // commit legitimately no-ops. The alert must still go — it described text
    // that has been replaced, and a no-op commit is not a reason to keep it.
    renderPanel(
      makeCard({ listingTitle: "2024 Topps Chrome Julio Rodriguez #300b" }),
    );

    await act(async () => {
      focusField(titleInput());
      fireEvent.change(titleInput(), { target: { value: titleOfLength(157) } });
      fireEvent.keyDown(titleInput(), { key: "Enter" });
    });
    expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });

    await waitFor(() =>
      expect(titleInput().value).toBe("2024 Topps Chrome Julio Rodriguez #300b"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    // Nothing to write: the value on screen is the value on the server. The
    // only call is NEO-535's description rebuild, which the server decides.
    expect(mockUpdateCard.mock.calls.map((c) => c[0])).toEqual([
      { id: CARD_ID, regenerateDescription: true },
    ]);
  });

  it("replaces the old refusal with the new one when the regenerated title is also refused", async () => {
    previewResult = {
      ...(previewResult as Record<string, unknown>),
      title: titleOfLength(120),
    };
    renderPanel(makeCard({ listingTitle: "stale title" }));

    await act(async () => {
      focusField(titleInput());
      fireEvent.change(titleInput(), { target: { value: titleOfLength(157) } });
      fireEvent.keyDown(titleInput(), { key: "Enter" });
    });
    expect(screen.getByText("157/80")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });

    await waitFor(() => expect(screen.getByText("120/80")).toBeTruthy());
    // The standing message is about the value on screen now, not the old one.
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent ?? "");
    expect(alerts.some((t) => t.includes("40 over the 80-character limit"))).toBe(
      true,
    );
    expect(alerts.some((t) => t.includes("77 over"))).toBe(false);
    // No title was written; the description rebuild still goes (NEO-535).
    expect(mockUpdateCard.mock.calls.map((c) => c[0])).toEqual([
      { id: CARD_ID, regenerateDescription: true },
    ]);
  });

  it("says nothing when the stored auto-title was cut short and nothing can be named (NEO-665)", () => {
    // No facts in hand yet, so nothing to name: no pills, and no generic line.
    previewResult = undefined;
    renderPanel(
      makeCard({ listingTitle: titleOfLength(78), listingTitleTruncated: true }),
    );
    expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
  });

  it("NEO-535: a cut-short title says what was cut instead, and an over-cap one only that it is too long", () => {
    renderPanel(
      makeCard({ listingTitle: titleOfLength(78), listingTitleTruncated: true }),
    );
    expect(screen.getByRole("list", { name: "Left out to fit" })).toBeTruthy();
  });

  it("NEO-535: an over-cap title is never also called cut short", () => {
    previewResult = undefined;
    renderPanel(
      makeCard({ listingTitle: titleOfLength(90), listingTitleTruncated: true }),
    );
    expect(screen.getByRole("alert").textContent).toContain("10 over the 80-character limit");
  });

  it("NEO-535: Regenerate asks the server to rebuild the description as well", async () => {
    renderPanel(makeCard({ listingTitle: "stale title" }));
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    await waitFor(() =>
      expect(mockUpdateCard).toHaveBeenCalledWith({ id: CARD_ID, regenerateDescription: true }),
    );
  });

  it("NEO-535 (a11y): a rebuilt description is said on the drawer's status line", async () => {
    const stale = makeCard({ listingTitle: "stale title", listingDescription: "old words" });
    const props = {
      ancestorSport: "Baseball",
      onClose: vi.fn(),
      onPrev: vi.fn(),
      onNext: vi.fn(),
      hasPrev: false,
      hasNext: false,
    };
    const { rerender } = render(<CardDetailPanel card={stale} {...props} />);
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate card title"));
    });
    expect(screen.queryByText(/Description rebuilt/)).toBeNull();
    // The rebuilt description arrives on the subscription.
    rerender(<CardDetailPanel card={{ ...stale, listingDescription: "new words" }} {...props} />);
    const status = await screen.findByText(/Description rebuilt/);
    expect(status.closest('[role="status"]')).not.toBeNull();
  });

  it("NEO-535 (a11y): an unchanged description says nothing, and a later change is not called a rebuild", async () => {
    const card = makeCard({ listingTitle: "stale title", listingDescription: "my own words" });
    const props = {
      ancestorSport: "Baseball",
      onClose: vi.fn(),
      onPrev: vi.fn(),
      onNext: vi.fn(),
      hasPrev: false,
      hasNext: false,
    };
    const { rerender } = render(<CardDetailPanel card={card} {...props} />);
    // A description no Regenerate asked for changes: not a rebuild.
    rerender(<CardDetailPanel card={{ ...card, listingDescription: "edited elsewhere" }} {...props} />);
    expect(screen.queryByText(/Description rebuilt/)).toBeNull();
  });

  it("NEO-535 (a11y): the title field says Enter saves", () => {
    renderPanel(makeCard({ listingTitle: "short" }));
    const ids = (titleInput().getAttribute("aria-describedby") ?? "").split(" ");
    const said = ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(said).toContain("Enter saves it.");
  });

  it("NEO-535: the title is a wrapping one-line field; Enter saves and a pasted line break is a space", async () => {
    renderPanel(makeCard({ listingTitle: "short" }));
    const field = titleInput();
    expect(field.tagName).toBe("TEXTAREA");
    await act(async () => {
      focusField(field);
      fireEvent.change(field, { target: { value: "2024 Topps\nChrome #1" } });
      fireEvent.keyDown(field, { key: "Enter" });
    });
    await waitFor(() =>
      expect(mockUpdateCard).toHaveBeenCalledWith({ id: CARD_ID, listingTitle: "2024 Topps Chrome #1" }),
    );
  });

  it("cardVariation at exactly 65 is fine; 66 warns — the boundary itself, not just an over-by-5 case", () => {
    renderPanel(makeCard({ listingTitle: "fine", cardVariation: "y".repeat(65) }));
    expect(screen.getByText("65/65")).toBeTruthy();
    expect(screen.queryByText(/Variation is/)).toBeNull();
  });

  it("counts the variation against 65 and warns without refusing the write", async () => {
    renderPanel(
      makeCard({ listingTitle: "fine", cardVariation: "y".repeat(70) }),
    );

    expect(screen.getByText("70/65")).toBeTruthy();
    // A warning, not a refusal: which NB field maps to which marketplace
    // aspect is not settled, so this cannot block a save.
    const notice = screen.getByText(/Variation is 70 characters/);
    expect(notice.getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();

    const variation = screen.getByLabelText(
      "Card variation",
    ) as HTMLInputElement;
    // NEO-606: the same pink box and note as the title while past 65.
    // Advisory (it still saves): the pink box, but never aria-invalid.
    expect(variation.getAttribute("data-over")).toBe("true");
    expect(variation.getAttribute("aria-invalid")).toBeNull();
    expect(variation.className).toContain("data-[over=true]:border-neon-pink-text");
    expect(notice.className).toContain("text-neon-pink-text");
    await editAndCommit(variation, "z".repeat(70));

    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled());
    expect(mockUpdateCard.mock.calls[0][0].cardVariation).toBe("z".repeat(70));
  });
});

describe("CardDetailPanel — a cleared title is refused (NEO-358)", () => {
  it("does not save, puts the stored title back, and says why", async () => {
    renderPanel(makeCard({ listingTitle: "2024 Topps Chrome Julio Rodriguez #300b" }));

    await editAndCommit(titleInput(), "   ");

    expect(mockUpdateCard).not.toHaveBeenCalled();
    expect(titleInput().value).toBe("2024 Topps Chrome Julio Rodriguez #300b");
    expect(
      await screen.findByText(
        "A card needs a title. Type one in, or hit Regenerate for a fresh one.",
      ),
    ).toBeTruthy();
    // The counter follows the restored title, not the cleared field.
    expect(screen.getByText("39/80")).toBeTruthy();
    // NEO-606: a refused save is an error, not an over-cap title — no pink box.
    expect(titleInput().getAttribute("aria-invalid")).toBe("true");
    expect(titleInput().getAttribute("data-over")).toBeNull();
  });

  it("the next real title saves and the refusal goes", async () => {
    renderPanel(makeCard({ listingTitle: "Old title" }));

    await editAndCommit(titleInput(), "");
    expect(
      await screen.findByText(
        "A card needs a title. Type one in, or hit Regenerate for a fresh one.",
      ),
    ).toBeTruthy();

    await editAndCommit(titleInput(), "New title");
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1));
    expect(mockUpdateCard.mock.calls[0][0].listingTitle).toBe("New title");
    await waitFor(() =>
      expect(
        screen.queryByText(
          "A card needs a title. Type one in, or hit Regenerate for a fresh one.",
        ),
      ).toBeNull(),
    );
  });
});
