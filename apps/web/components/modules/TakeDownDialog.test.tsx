import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Theme } from "@radix-ui/themes";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";
import { writeWithTakeDown, type ListingComesDownData, type TakeDownArgs } from "@/lib/marketplace/take-down";
import Overlay from "@/app/collection/prototypes/p1/Overlay";
import Modal from "@/app/collection/prototypes/p2/Modal";
import { movesIntoTakeDown, useTakeDownHost } from "./TakeDownDialog";

/**
 * NEO-973 — the take-down warning itself: its name, where the keyboard is,
 * Escape, one question after another, what a host going away answers, and
 * where the keyboard goes back to.
 */
const data = (platform: "ebay" | "myslabs"): ListingComesDownData => ({
  code: "LISTING_COMES_DOWN",
  platforms: [platform],
  reasons: [{ platform, reason: "noPhoto", count: 1 }],
  message: `${platform} listings need a photo, and this is the last one. The listing comes down on the next sync.`,
});

/** A write refused until `platform` is confirmed. */
const gated = (platform: "ebay" | "myslabs") =>
  vi.fn(async (args: TakeDownArgs) => {
    if (!args.takeDown?.includes(platform)) throw Object.assign(new Error("refused"), { data: data(platform) });
    return "landed";
  });

const results: string[] = [];
function Rig({ sends }: { sends: Record<string, ReturnType<typeof gated>> }) {
  const host = useTakeDownHost();
  const press = (name: string) =>
    void writeWithTakeDown(sends[name], {}, host.prompt()).then(
      () => results.push(`${name} landed`),
      (e: Error) => results.push(`${name} ${e.message}`),
    );
  return (
    <>
      {Object.keys(sends).map((name) => (
        <button key={name} type="button" onClick={() => press(name)}>
          {name}
        </button>
      ))}
      {host.dialog}
    </>
  );
}

const press = async (name: string) => {
  const button = screen.getByRole("button", { name });
  button.focus();
  await act(async () => {
    fireEvent.click(button);
  });
};
const warning = () => screen.queryByRole("dialog", { name: /^Take .+\?$/ });
const answer = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

afterEach(() => {
  cleanup();
  results.length = 0;
});

describe("the take-down warning", () => {
  it("is named by its question, says the server's words and opens on Cancel", async () => {
    render(
      <Theme>
        <Rig sends={{ Remove: gated("ebay") }} />
      </Theme>,
    );
    await press("Remove");
    const dialog = screen.getByRole("dialog", { name: "Take this off eBay?" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByText(data("ebay").message)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Yes, take it down" })).toBeTruthy();
    // In <body>, inside a Radix theme, with the page behind it inert.
    expect(dialog.closest(".radix-themes")?.parentElement).toBe(document.body);
    const page = screen.getByText("Remove").closest("body > *")!;
    expect(page.hasAttribute("inert")).toBe(true);
    await expectAccessibleInBothModes(dialog, { label: "the take-down warning" });
    await answer("Cancel");
    expect(warning()).toBeNull();
    expect(page.hasAttribute("inert")).toBe(false);
    await frame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove" }));
    expect(results).toEqual(["Remove Nothing changed."]);
  });

  it("a yes sends the write again with takeDown and gives the keyboard back", async () => {
    const send = gated("ebay");
    render(
      <Theme>
        <Rig sends={{ Remove: send }} />
      </Theme>,
    );
    await press("Remove");
    await answer("Yes, take it down");
    await frame();
    expect(send.mock.calls.map((c) => c[0])).toEqual([{}, { takeDown: ["ebay"] }]);
    expect(results).toEqual(["Remove landed"]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove" }));
  });

  it("two writes at once are asked one after the other, each answered for itself", async () => {
    const first = gated("ebay");
    const second = gated("myslabs");
    render(
      <Theme>
        <Rig sends={{ One: first, Two: second }} />
      </Theme>,
    );
    await press("One");
    await press("Two");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await answer("Cancel");
    expect(screen.getByRole("dialog", { name: "Take this off MySlabs?" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await answer("Yes, take it down");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(results).toEqual(["One Nothing changed.", "Two landed"]);
  });

  it("a screen that goes away answers Cancel", async () => {
    const send = gated("ebay");
    function Leaving() {
      const [there, setThere] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setThere(false)}>
            Leave
          </button>
          {there && <Rig sends={{ Remove: send }} />}
        </>
      );
    }
    render(
      <Theme>
        <Leaving />
      </Theme>,
    );
    await press("Remove");
    await act(async () => {
      fireEvent.click(screen.getByText("Leave"));
    });
    expect(warning()).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(results).toEqual(["Remove Nothing changed."]);
  });

  it.each([
    ["a card drawer", "drawer"],
    ["a modal", "modal"],
  ])("Escape closes only the warning over %s", async (_name, kind) => {
    const closeUnder = vi.fn();
    render(
      <Theme>
        {kind === "drawer" ? (
          <Overlay labelledBy="under" onClose={closeUnder}>
            <h2 id="under">Under</h2>
            <Rig sends={{ Remove: gated("ebay") }} />
          </Overlay>
        ) : (
          <Modal labelledBy="under" onClose={closeUnder}>
            <h2 id="under">Under</h2>
            <Rig sends={{ Remove: gated("ebay") }} />
          </Modal>
        )}
      </Theme>,
    );
    await press("Remove");
    // The warning is reachable: not inside anything inert.
    expect(warning()!.closest("[inert]")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    });
    expect(warning()).toBeNull();
    expect(closeUnder).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Under" })).toBeTruthy();
    expect(results).toEqual(["Remove Nothing changed."]);
  });

  it("finds its control again when the row was redrawn meanwhile", async () => {
    const send = gated("ebay");
    function Page({ round }: { round: number }) {
      const host = useTakeDownHost();
      return (
        <>
          <button
            key={round}
            type="button"
            aria-label="Remove line"
            onClick={() => void writeWithTakeDown(send, {}, host.prompt()).catch(() => {})}
          >
            Remove
          </button>
          {host.dialog}
        </>
      );
    }
    const page = (round: number) => (
      <Theme>
        <Page round={round} />
      </Theme>
    );
    const { rerender } = render(page(0));
    await press("Remove line");
    const before = screen.getByRole("button", { name: "Remove line", hidden: true });
    rerender(page(1));
    await answer("Cancel");
    await frame();
    const after = screen.getByRole("button", { name: "Remove line" });
    expect(after).not.toBe(before);
    await waitFor(() => expect(document.activeElement).toBe(after));
  });
});

describe("movesIntoTakeDown", () => {
  it("is true only for something inside the warning", async () => {
    render(
      <Theme>
        <Rig sends={{ Remove: gated("ebay") }} />
      </Theme>,
    );
    await press("Remove");
    expect(movesIntoTakeDown(screen.getByRole("button", { name: "Cancel" }))).toBe(true);
    expect(movesIntoTakeDown(document.body)).toBe(false);
    expect(movesIntoTakeDown(null)).toBe(false);
  });
});
