import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { useTakeDownHost } from "@/components/modules/TakeDownDialog";
import { writeWithTakeDown, type TakeDownArgs } from "@/lib/marketplace/take-down";
import { CopyList } from "./CardDetail";
import type { Container, Copy, MoveResult } from "./data/types";

/**
 * NEO-973 — where the keyboard is after a move that had to be confirmed at the
 * take-down warning and folded its line into a twin: the same place as after
 * an unconfirmed one, the twin's Move button.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("convex/react", () => ({}));

const TWIN: Copy = {
  id: "copy-1",
  cardId: "c-1",
  variantId: "vt-base",
  setId: "set-chrome",
  homeId: "main",
  homeKind: "binder",
  homeName: "Main",
  upForTrade: false,
  quantity: 2,
  acquiredAt: "2026-10-01",
  notes: "",
};
const MOVER: Copy = { ...TWIN, id: "copy-2", homeId: "binder-pc", homeName: "PC binder", quantity: 1 };
const HOMES: Container[] = [
  { id: "main", kind: "binder", system: "main", name: "Main", count: null },
  { id: "binder-pc", kind: "binder", name: "PC binder", count: null },
];
const BEFORE = [TWIN, MOVER];
const FOLDED = [{ ...TWIN, quantity: 3 }];
const NAME = "#1 Shohei Ohtani";

afterEach(cleanup);

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
const settle = async () => {
  await frame();
  await frame();
};

/**
 * The server: refuses until `takeDown` is sent, then answers when `land` is
 * called. `draws` is whether the line folds ahead of the server (an optimistic
 * update) or only with its answer.
 */
function rig(draws: boolean, gated: boolean) {
  let land!: () => void;
  const answered = new Promise<void>((done) => (land = done));
  function List() {
    const [copies, setCopies] = useState(BEFORE);
    const host = useTakeDownHost();
    const send = async (args: TakeDownArgs): Promise<MoveResult> => {
      if (draws) setCopies(FOLDED);
      if (gated && !args.takeDown) {
        await Promise.resolve();
        setCopies(BEFORE);
        throw Object.assign(new Error("refused"), {
          data: { code: "LISTING_COMES_DOWN", platforms: ["ebay"], reasons: [], message: "It comes down." },
        });
      }
      await answered;
      setCopies(FOLDED);
      return { copyId: TWIN.id, folded: true, split: false, undo: async () => {} };
    };
    return (
      <>
        <CopyList
          name={NAME}
          copies={copies}
          names={copies.map((c) => c.homeName ?? "")}
          homes={HOMES}
          onMove={() => writeWithTakeDown(send, {}, host.prompt())}
          onRemove={() => {}}
        />
        {host.dialog}
      </>
    );
  }
  render(
    <Theme>
      <MemoryRouter>
        <List />
      </MemoryRouter>
    </Theme>,
  );
  return { land };
}

/** Press Move on the line that will fold, and send its panel. */
async function move() {
  const open = screen.getByRole("button", { name: `Move ${NAME}, PC binder` });
  open.focus();
  fireEvent.click(open);
  await act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Move PC binder" }));
  });
}

const twin = () =>
  within(screen.getByRole("region", { name: `Your copies of ${NAME}` })).getByRole("button", {
    name: `Move ${NAME}, Main`,
  });

describe("the keyboard after a move that folds its line away", () => {
  it("unconfirmed: the twin's Move button", async () => {
    const { land } = rig(false, false);
    await move();
    await act(async () => land());
    await settle();
    expect(document.activeElement).toBe(twin());
  });

  it.each([
    ["the line folds as the write is drawn", true],
    ["the line folds when the server answers", false],
  ])("confirmed at the warning, %s: the same place", async (_name, draws) => {
    const { land } = rig(draws, true);
    await move();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, take it down" }));
    });
    // A frame goes by before the server answers, as on any round trip.
    await settle();
    await act(async () => land());
    await settle();
    expect(document.activeElement).toBe(twin());
  });
});
