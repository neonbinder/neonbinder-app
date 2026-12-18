/**
 * NEO-856 — `/admin/caption-words`, the words sticker captions are shortened with.
 *
 * What is asserted is what is invisible when it breaks:
 *
 *  1. **Three sections, each with its rows and an Add form**, and an empty list
 *     says so while its Add form stays.
 *  2. **Add, edit and remove send the right call**: no `id` on an add, the row's
 *     `id` on an edit, nothing sent for an edit that changed nothing.
 *  3. **A player is picked before a short name is added**, and an edit keeps
 *     the row's player. The short-name field names the player once picked.
 *  4. **A server refusal shows as it arrived**, announced, with its fields
 *     marked invalid and described by it.
 *  5. **Focus always lands on a control that still exists.**
 *  6. **Every control carries a distinct name and no DOM id**, even when one
 *     word is both an abbreviation and a droppable word.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    captionWords: {
      list: "captionWords.list",
      saveAbbreviation: "captionWords.saveAbbreviation",
      savePlayer: "captionWords.savePlayer",
      saveDroppable: "captionWords.saveDroppable",
      remove: "captionWords.remove",
    },
  },
}));

interface List {
  abbreviations: Array<{ id: string; name: string; short: string }>;
  players: Array<{
    id: string;
    playerId: string;
    playerName: string;
    short: string;
    birthYear?: number;
    careerSummary?: string;
  }>;
  droppable: Array<{ id: string; name: string }>;
}

let listData: List | undefined;
const mockSaveAbbreviation = vi.fn();
const mockSavePlayer = vi.fn();
const mockSaveDroppable = vi.fn();
const mockRemove = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string) =>
    ref === "captionWords.list" ? listData : undefined,
  useMutation: (ref: string) => {
    if (ref === "captionWords.saveAbbreviation") return mockSaveAbbreviation;
    if (ref === "captionWords.savePlayer") return mockSavePlayer;
    if (ref === "captionWords.saveDroppable") return mockSaveDroppable;
    if (ref === "captionWords.remove") return mockRemove;
    return vi.fn();
  },
}));

// The real search is a debounced server query; this one hands the screen a
// player when its button is pressed and keeps the field's accessible name.
vi.mock("@/components/PlayerAutocomplete", () => ({
  PlayerAutocomplete: ({
    label,
    onSelect,
    "aria-invalid": ariaInvalid,
    "aria-describedby": ariaDescribedBy,
  }: {
    label: string;
    onSelect: (p: { _id: string; name: string }) => void;
    "aria-invalid"?: boolean;
    "aria-describedby"?: string;
  }) => (
    <input
      aria-label={label}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      readOnly
      onKeyDown={(e) => {
        if (e.key === "Enter")
          onSelect({ _id: "player-pca", name: "Pete Crow-Armstrong" });
      }}
    />
  ),
}));

import CaptionWordManagement from "./CaptionWordManagement";

const DK = { id: "a1", name: "Diamond King", short: "DK" };
const RP = { id: "a2", name: "Refractor", short: "Ref" };
const PCA = {
  id: "p1",
  playerId: "player-pca",
  playerName: "Pete Crow-Armstrong",
  short: "PCA",
};
const DUAL = { id: "d1", name: "Dual" };
// The same word as RP: one name must not cover two buttons.
const REFRACTOR_DROP = { id: "d2", name: "Refractor" };

const section = (name: string) => screen.getByRole("region", { name });
// An empty refusal slot keeps its alert element (hidden by `empty:hidden` in a
// browser, which happy-dom does not apply), so find the one with words in it.
const shownAlert = async (scope: HTMLElement) =>
  waitFor(() => {
    const hit = within(scope)
      .getAllByRole("alert")
      .find((el) => el.textContent);
    if (!hit) throw new Error("no refusal shown");
    return hit;
  });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: label }), {
    target: { value },
  });
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  listData = { abbreviations: [DK, RP], players: [PCA], droppable: [DUAL] };
  mockSaveAbbreviation.mockReset().mockResolvedValue(null);
  mockSavePlayer.mockReset().mockResolvedValue(null);
  mockSaveDroppable.mockReset().mockResolvedValue(null);
  mockRemove.mockReset().mockResolvedValue(null);
});

describe("CaptionWordManagement list", () => {
  it("says it is loading until the list arrives", () => {
    listData = undefined;
    render(<CaptionWordManagement />);
    expect(screen.getByText("Loading caption words…")).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("shows three sections, each with its rows", () => {
    render(<CaptionWordManagement />);
    const abbreviations = within(section("Abbreviations"));
    expect(abbreviations.getByText("Diamond King")).toBeTruthy();
    expect(abbreviations.getByText("DK")).toBeTruthy();
    expect(abbreviations.getAllByRole("listitem")).toHaveLength(2);
    expect(
      within(section("Player Short Names")).getByText("Pete Crow-Armstrong"),
    ).toBeTruthy();
    expect(within(section("Player Short Names")).getByText("PCA")).toBeTruthy();
    expect(within(section("Droppable Words")).getByText("Dual")).toBeTruthy();
  });

  it("says an empty list is empty and still offers its Add form", () => {
    listData = { abbreviations: [], players: [], droppable: [] };
    render(<CaptionWordManagement />);
    expect(screen.getByText("No abbreviations yet.")).toBeTruthy();
    expect(screen.getByText("No player short names yet.")).toBeTruthy();
    expect(screen.getByText("No droppable words yet.")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add abbreviation" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add short name" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add droppable word" }),
    ).toBeTruthy();
  });
});

describe("abbreviations", () => {
  it("adds one with no id, announces it, clears the form and returns focus to its first field", async () => {
    render(<CaptionWordManagement />);
    type("Word to shorten", "Gold Label");
    type("Shortened to", "GL");
    press("Add abbreviation");
    await waitFor(() =>
      expect(mockSaveAbbreviation).toHaveBeenCalledWith({
        name: "Gold Label",
        short: "GL",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
        "Added Gold Label.",
      ),
    );
    const name = screen.getByRole("textbox", {
      name: "Word to shorten",
    }) as HTMLInputElement;
    expect(name.value).toBe("");
    expect(
      (
        screen.getByRole("textbox", {
          name: "Shortened to",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(name));
  });

  it("adds on Enter in either field", async () => {
    render(<CaptionWordManagement />);
    type("Word to shorten", "Gold Label");
    type("Shortened to", "GL");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Shortened to" }), {
      key: "Enter",
    });
    await waitFor(() => expect(mockSaveAbbreviation).toHaveBeenCalledTimes(1));
  });

  it("edits with the row's id and lands back on Edit", async () => {
    render(<CaptionWordManagement />);
    press("Edit Diamond King");
    const short = screen.getByRole("textbox", {
      name: "Short form of Diamond King",
    });
    expect(
      (
        screen.getByRole("textbox", {
          name: "Rename Diamond King",
        }) as HTMLInputElement
      ).value,
    ).toBe("Diamond King");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Rename Diamond King" }),
      ),
    );
    fireEvent.change(short, { target: { value: "D.K." } });
    press("Save Diamond King");
    await waitFor(() =>
      expect(mockSaveAbbreviation).toHaveBeenCalledWith({
        id: "a1",
        name: "Diamond King",
        short: "D.K.",
      }),
    );
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
      "Saved Diamond King.",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit Diamond King" }),
      ),
    );
  });

  it("sends nothing for an edit that changed nothing, and Escape puts it back", async () => {
    render(<CaptionWordManagement />);
    press("Edit Diamond King");
    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Short form of Diamond King" }),
      {
        key: "Enter",
      },
    );
    expect(mockSaveAbbreviation).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Edit Diamond King" }),
      ).toBeTruthy(),
    );

    press("Edit Diamond King");
    fireEvent.change(
      screen.getByRole("textbox", { name: "Short form of Diamond King" }),
      {
        target: { value: "XX" },
      },
    );
    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Short form of Diamond King" }),
      {
        key: "Escape",
      },
    );
    expect(mockSaveAbbreviation).not.toHaveBeenCalled();
    expect(screen.getByText("DK")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit Diamond King" }),
      ),
    );
  });

  it("Cancel discards the draft", () => {
    render(<CaptionWordManagement />);
    press("Edit Diamond King");
    fireEvent.change(
      screen.getByRole("textbox", { name: "Short form of Diamond King" }),
      {
        target: { value: "XX" },
      },
    );
    press("Cancel editing Diamond King");
    expect(mockSaveAbbreviation).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("textbox", { name: "Short form of Diamond King" }),
    ).toBeNull();
  });

  it("removes with the row's id, announces it, and focus moves to the row that took its place", async () => {
    const { rerender } = render(<CaptionWordManagement />);
    press("Remove Diamond King");
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith({ id: "a1" }));
    await waitFor(() =>
      expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
        "Removed Diamond King.",
      ),
    );
    // The query reflects the write.
    listData = { abbreviations: [RP], players: [PCA], droppable: [DUAL] };
    rerender(<CaptionWordManagement />);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit Refractor" }),
      ),
    );
  });

  it("moves focus to the row that took its place even when the list updates before the remove resolves", async () => {
    let finish: (value: null) => void = () => {};
    mockRemove.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { rerender } = render(<CaptionWordManagement />);
    press("Remove Diamond King");
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith({ id: "a1" }));
    // The query reflects the write while the call is still in flight.
    listData = { abbreviations: [RP], players: [PCA], droppable: [DUAL] };
    rerender(<CaptionWordManagement />);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit Refractor" }),
      ),
    );
    await act(async () => finish(null));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Edit Refractor" }),
    );
  });

  it("puts focus on the Add field when the last row goes before the remove resolves", async () => {
    listData = { abbreviations: [DK], players: [], droppable: [] };
    let finish: (value: null) => void = () => {};
    mockRemove.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { rerender } = render(<CaptionWordManagement />);
    press("Remove Diamond King");
    await waitFor(() => expect(mockRemove).toHaveBeenCalled());
    listData = { abbreviations: [], players: [], droppable: [] };
    rerender(<CaptionWordManagement />);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Word to shorten" }),
      ),
    );
    await act(async () => finish(null));
  });

  it("a refused remove does not leave a stale claim: a later change to the list leaves focus alone", async () => {
    mockRemove.mockRejectedValue(new ConvexError("That word is gone."));
    const { rerender } = render(<CaptionWordManagement />);
    press("Remove Diamond King");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Remove Diamond King" }),
      ),
    );
    // Someone else removes the row later; focus is not stolen from where the admin is.
    const other = screen.getByRole("textbox", { name: "Word to drop" });
    other.focus();
    listData = { abbreviations: [RP], players: [PCA], droppable: [DUAL] };
    rerender(<CaptionWordManagement />);
    expect(document.activeElement).toBe(other);
  });

  it("puts focus on the Add field when the last row is removed", async () => {
    listData = { abbreviations: [DK], players: [], droppable: [] };
    const { rerender } = render(<CaptionWordManagement />);
    press("Remove Diamond King");
    await waitFor(() => expect(mockRemove).toHaveBeenCalled());
    listData = { abbreviations: [], players: [], droppable: [] };
    rerender(<CaptionWordManagement />);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Word to shorten" }),
      ),
    );
  });
});

describe("refusals", () => {
  it("shows an add refusal as the server wrote it, tied to the fields", async () => {
    mockSaveAbbreviation.mockRejectedValue(
      new ConvexError("Short has to be shorter than the word."),
    );
    render(<CaptionWordManagement />);
    type("Word to shorten", "Gold");
    type("Shortened to", "Golden");
    press("Add abbreviation");
    const alert = await shownAlert(section("Abbreviations"));
    expect(alert.textContent).toBe("Short has to be shorter than the word.");
    for (const name of ["Word to shorten", "Shortened to"]) {
      const field = screen.getByRole("textbox", { name });
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    }
    // What was typed stays, and the first field has focus.
    expect(
      (
        screen.getByRole("textbox", {
          name: "Shortened to",
        }) as HTMLInputElement
      ).value,
    ).toBe("Golden");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Word to shorten" }),
      ),
    );
    // Typing clears it.
    type("Shortened to", "Gl");
    expect(alert.textContent).toBe("");
  });

  it("shows an edit refusal on its row and keeps the row open", async () => {
    mockSaveDroppable.mockRejectedValue(
      new ConvexError("Dual is already a droppable word."),
    );
    render(<CaptionWordManagement />);
    press("Edit droppable Dual");
    fireEvent.change(
      screen.getByRole("textbox", { name: "Rename droppable Dual" }),
      {
        target: { value: "Dual2" },
      },
    );
    press("Save droppable Dual");
    const row = screen
      .getByRole("textbox", { name: "Rename droppable Dual" })
      .closest("li")!;
    const alert = await shownAlert(row);
    expect(alert.textContent).toBe("Dual is already a droppable word.");
    expect(
      screen
        .getByRole("textbox", { name: "Rename droppable Dual" })
        .getAttribute("aria-describedby"),
    ).toBe(alert.id);
  });

  it("shows a remove refusal on its row and returns focus to Remove", async () => {
    mockRemove.mockRejectedValue(new ConvexError("That word is gone."));
    render(<CaptionWordManagement />);
    press("Remove Diamond King");
    const row = screen
      .getByRole("button", { name: "Edit Diamond King" })
      .closest("li")!;
    expect((await shownAlert(row)).textContent).toBe("That word is gone.");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Remove Diamond King" }),
      ),
    );
  });

  it("says something plain when the failure was not the server's sentence", async () => {
    mockSaveAbbreviation.mockRejectedValue(new Error("Server Error"));
    render(<CaptionWordManagement />);
    type("Word to shorten", "Gold");
    type("Shortened to", "G");
    press("Add abbreviation");
    expect((await shownAlert(section("Abbreviations"))).textContent).toBe(
      "Couldn't save that. Try again.",
    );
  });
});

describe("player short names", () => {
  it("won't add until a player is picked, and drops that refusal once one is", async () => {
    render(<CaptionWordManagement />);
    type("Short name for the player", "PCA");
    press("Add short name");
    expect(mockSavePlayer).not.toHaveBeenCalled();
    const alert = await shownAlert(section("Player Short Names"));
    expect(alert.textContent).toBe("Pick a player first.");
    // The refusal belongs to the search, not to the short name that was typed.
    const search = screen.getByRole("textbox", { name: "Find a player" });
    expect(search.getAttribute("aria-invalid")).toBe("true");
    expect(search.getAttribute("aria-describedby")).toBe(alert.id);
    const shortName = screen.getByRole("textbox", {
      name: "Short name for the player",
    });
    expect(shortName.getAttribute("aria-invalid")).toBeNull();
    expect(shortName.getAttribute("aria-describedby")).toBeNull();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Find a player" }), {
      key: "Enter",
    });
    await waitFor(() =>
      expect(
        within(section("Player Short Names"))
          .getAllByRole("alert")
          .some((el) => el.textContent),
      ).toBe(false),
    );
  });

  it("adds for the picked player, then goes back to the search", async () => {
    listData = { abbreviations: [], players: [], droppable: [] };
    render(<CaptionWordManagement />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Find a player" }), {
      key: "Enter",
    });
    // The pick shows as a chip and focus moves to the short name.
    expect(screen.getByText("Pete Crow-Armstrong")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Find a player" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", {
          name: "Short name for Pete Crow-Armstrong",
        }),
      ),
    );
    expect(
      screen.queryByRole("textbox", { name: "Short name for the player" }),
    ).toBeNull();
    type("Short name for Pete Crow-Armstrong", "PCA");
    press("Add short name");
    await waitFor(() =>
      expect(mockSavePlayer).toHaveBeenCalledWith({
        playerId: "player-pca",
        short: "PCA",
      }),
    );
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
      "Added short name for Pete Crow-Armstrong.",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Find a player" }),
      ),
    );
  });

  it("lets the picked player be changed", async () => {
    render(<CaptionWordManagement />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Find a player" }), {
      key: "Enter",
    });
    await act(async () => {});
    press("Change player");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Find a player" }),
      ),
    );
    expect(screen.queryByRole("button", { name: "Change player" })).toBeNull();
  });

  it("edits only the short name, keeping the row's player", async () => {
    render(<CaptionWordManagement />);
    press("Edit Pete Crow-Armstrong");
    type("Short name of Pete Crow-Armstrong", "PC-A");
    press("Save Pete Crow-Armstrong");
    await waitFor(() =>
      expect(mockSavePlayer).toHaveBeenCalledWith({
        id: "p1",
        playerId: "player-pca",
        short: "PC-A",
      }),
    );
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
      "Saved short name for Pete Crow-Armstrong.",
    );
  });

  it("removes a short name", async () => {
    render(<CaptionWordManagement />);
    press("Remove Pete Crow-Armstrong");
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith({ id: "p1" }));
  });
});

describe("droppable words", () => {
  it("adds, edits and removes with the right calls", async () => {
    render(<CaptionWordManagement />);
    type("Word to drop", "Refractor");
    press("Add droppable word");
    await waitFor(() =>
      expect(mockSaveDroppable).toHaveBeenCalledWith({ name: "Refractor" }),
    );

    press("Edit droppable Dual");
    type("Rename droppable Dual", "Duals");
    press("Save droppable Dual");
    await waitFor(() =>
      expect(mockSaveDroppable).toHaveBeenCalledWith({
        id: "d1",
        name: "Duals",
      }),
    );

    press("Remove droppable Dual");
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith({ id: "d1" }));
  });
});

describe("two players with one name", () => {
  const BOB_OLD = {
    id: "p10",
    playerId: "bob-1",
    playerName: "Bob Allen",
    short: "BA",
    birthYear: 1990,
    careerSummary: "Dodgers 2014–19 · Brewers 2020–21",
  };
  const BOB_NONE = {
    id: "p11",
    playerId: "bob-2",
    playerName: "Bob Allen",
    short: "BoA",
    careerSummary: "",
  };
  const BOB_NONE_TOO = {
    id: "p12",
    playerId: "bob-3",
    playerName: "Bob Allen",
    short: "Bo",
    careerSummary: "",
  };

  it("tells them apart on screen and in every button's name, and leaves a lone name bare", () => {
    listData = {
      abbreviations: [],
      players: [BOB_OLD, BOB_NONE, PCA],
      droppable: [],
    };
    render(<CaptionWordManagement />);
    const list = within(section("Player Short Names"));
    expect(
      list.getByText("b. 1990 · Dodgers 2014–19 · Brewers 2020–21"),
    ).toBeTruthy();
    expect(list.getByText("Nothing on file yet")).toBeTruthy();
    expect(
      list.getByRole("button", {
        name: "Remove Bob Allen, born 1990, Dodgers 2014 to 2019, Brewers 2020 to 2021",
      }),
    ).toBeTruthy();
    expect(
      list.getByRole("button", {
        name: "Remove Bob Allen, nothing on file yet",
      }),
    ).toBeTruthy();
    expect(
      list.getByRole("button", { name: "Edit Pete Crow-Armstrong" }),
    ).toBeTruthy();
    const names = list
      .getAllByRole("button")
      .map((el) => el.getAttribute("aria-label") ?? el.textContent);
    expect(new Set(names).size).toBe(names.length);
  });

  it("two that still read alike take their place in the list", async () => {
    listData = {
      abbreviations: [],
      players: [BOB_NONE, BOB_NONE_TOO],
      droppable: [],
    };
    render(<CaptionWordManagement />);
    press("Edit Bob Allen, nothing on file yet (2 of 2)");
    expect(
      screen.getByRole("textbox", {
        name: "Short name of Bob Allen, nothing on file yet (2 of 2)",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Edit Bob Allen, nothing on file yet (1 of 2)",
      }),
    ).toBeTruthy();
    press("Cancel editing Bob Allen, nothing on file yet (2 of 2)");
    press("Remove Bob Allen, nothing on file yet (1 of 2)");
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith({ id: "p11" }));
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
      "Removed short name for Bob Allen, nothing on file yet (1 of 2).",
    );
  });
});

describe("names", () => {
  it("gives every button and field a distinct name and no DOM id", () => {
    listData = {
      abbreviations: [DK, RP],
      players: [PCA],
      droppable: [DUAL, REFRACTOR_DROP],
    };
    render(<CaptionWordManagement />);
    press("Edit Refractor");
    const names = [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("textbox"),
    ].map((el) => el.getAttribute("aria-label") ?? el.textContent);
    expect(new Set(names).size).toBe(names.length);
    const interactive = [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("textbox"),
    ];
    expect(interactive.filter((el) => el.id)).toEqual([]);
  });

  it("keeps the busy buttons focusable while a write is in flight", async () => {
    let finish: (value: null) => void = () => {};
    mockSaveAbbreviation.mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );
    render(<CaptionWordManagement />);
    type("Word to shorten", "Gold");
    type("Shortened to", "G");
    press("Add abbreviation");
    const busy = await screen.findByRole("button", { name: "Adding…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    // A second press does not send a second write.
    fireEvent.click(busy);
    expect(mockSaveAbbreviation).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
  });
});
