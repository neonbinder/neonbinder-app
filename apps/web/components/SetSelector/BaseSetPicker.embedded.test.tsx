/**
 * NEO-681 — the Base picker shown inline in a wizard step: no popup chrome, no
 * focus grab, no Escape, and the host's own footer in place of Cancel/Confirm.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { describe, expect, it, vi } from "vitest";

import BaseSetPicker from "./BaseSetPicker";
import type { RenderDialogFooter } from "../modules/DialogFrame";

type PickerProps = React.ComponentProps<typeof BaseSetPicker>;

const SL = [{ value: "Topps Chrome", platformValue: "tc" }];

function renderPicker(overrides: Partial<PickerProps> = {}) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const utils = render(
    <Theme>
      <button type="button">Opener</button>
      <BaseSetPicker
        isOpen
        onClose={onClose}
        onConfirm={onConfirm}
        slOptions={SL}
        bscOptions={[]}
        setName="Topps Chrome"
        manufacturer="Topps"
        loading={false}
        {...overrides}
      />
    </Theme>,
  );
  return { ...utils, onConfirm, onClose };
}

const hostFooter: RenderDialogFooter = (a) => (
  <div>
    <button type="button" onClick={a.cancel}>
      Wizard back
    </button>
    <button
      type="button"
      onClick={a.confirm}
      disabled={!a.canConfirm}
      aria-busy={a.busy || undefined}
    >
      {`Wizard next: ${a.confirmLabel}`}
    </button>
  </div>
);

describe("BaseSetPicker — embedded in a wizard step", () => {
  it("renders inline as a named group: no dialog, no scrim, heading kept", () => {
    const { container } = renderPicker({ presentation: "embedded" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("group", { name: "Map Base" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Map Base" })).toBeTruthy();
    expect(container.querySelector(".fixed")).toBeNull();
    // The popup's own buttons are still its own until a host takes over.
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("does not take focus on open, and Escape does nothing", () => {
    const { onClose } = renderPicker({ presentation: "embedded" });
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(screen.getByRole("group", { name: "Map Base" }), {
      key: "Escape",
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not close on a click outside its panel", () => {
    const { onClose } = renderPicker({ presentation: "embedded" });
    fireEvent.click(screen.getByRole("group", { name: "Map Base" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not trap Tab", () => {
    renderPicker({ presentation: "embedded" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const confirm = screen.getByRole("button", { name: "Next" });
    confirm.focus();
    // Past the last control, the browser decides: nothing wraps it back.
    expect(fireEvent.keyDown(confirm, { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(confirm);
    cancel.focus();
    expect(fireEvent.keyDown(cancel, { key: "Tab", shiftKey: true })).toBe(true);
  });
});

describe("BaseSetPicker — renderFooter", () => {
  it("replaces Cancel and Confirm with the host's buttons, keeping the status line", () => {
    renderPicker({ presentation: "embedded", renderFooter: hostFooter });

    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirm Base Set" })).toBeNull();
    expect(screen.getByRole("button", { name: "Wizard back" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Wizard next: Next" })).toBeTruthy();
  });

  it("hands over the dialog's own state: label, and canConfirm follows the pick", () => {
    // Nothing pre-selects: a name that is not an exact match.
    renderPicker({
      presentation: "embedded",
      renderFooter: hostFooter,
      slOptions: [{ value: "Something Else", platformValue: "x" }],
    });
    const next = screen.getByRole("button", {
      name: "Wizard next: Next",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);

    fireEvent.click(screen.getByRole("option", { name: /Something Else/ }));
    expect(next.disabled).toBe(false);
  });

  it("confirm() does what the dialog's own Confirm does, and shows busy while it runs", async () => {
    let finish: () => void = () => {};
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderPicker({ presentation: "embedded", renderFooter: hostFooter, onConfirm });

    const next = screen.getByRole("button", { name: "Wizard next: Next" });
    await act(async () => {
      fireEvent.click(next);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith({
      sl: SL[0],
      bsc: undefined,
    });
    const busy = screen.getByRole("button", { name: "Wizard next: Saving..." });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    // A second press while it is in flight is the dialog's own no-op.
    fireEvent.click(busy);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish();
    });
    expect(
      screen.getByRole("button", { name: "Wizard next: Next" }),
    ).toBeTruthy();
  });

  it("cancel() is the dialog's own onClose", () => {
    const { onClose } = renderPicker({
      presentation: "embedded",
      renderFooter: hostFooter,
    });
    fireEvent.click(screen.getByRole("button", { name: "Wizard back" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("works as a popup too: the host's buttons sit inside the modal", () => {
    renderPicker({ renderFooter: hostFooter });
    const dialog = screen.getByRole("dialog", { name: "Select Base Set" });
    expect(dialog.contains(screen.getByRole("button", { name: "Wizard back" }))).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("embedded: named Map Base like its step, at the step's heading size and inset; the popup keeps Select Base Set", () => {
    const { unmount } = renderPicker({ presentation: "embedded" });
    const heading = screen.getByRole("heading", { name: "Map Base" });
    expect(heading.className).toContain("text-lg");
    const group = screen.getByRole("group", { name: "Map Base" });
    expect(group.innerHTML).not.toContain("px-6");
    unmount();

    renderPicker({});
    expect(screen.getByRole("heading", { name: "Select Base Set" }).className).toContain("text-xl");
    expect(screen.getByRole("dialog", { name: "Select Base Set" }).innerHTML).toContain("px-6");
  });
});

describe("BaseSetPicker — the wizard's re-map footer (NEO-708, NEO-724)", () => {
  const TWO_SL = [
    { value: "Topps Chrome", platformValue: "tc" },
    { value: "Topps Chrome Update", platformValue: "tcu" },
  ];
  const remap = (overrides: Partial<PickerProps> = {}) =>
    renderPicker({
      presentation: "embedded",
      mode: "remap",
      renderFooter: hostFooter,
      slOptions: TWO_SL,
      currentLinks: { slId: "tc" },
      ...overrides,
    });
  const footerBtn = (label: string) =>
    screen.getByRole("button", { name: `Wizard next: ${label}` });

  it("reads Next whether the picks are what the Base holds or differ from it (NEO-724)", () => {
    remap();
    expect(footerBtn("Next")).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome Update/ }));
    expect(footerBtn("Next")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Wizard next: Re-map Base Set" })).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome(?! Update)/ }));
    expect(footerBtn("Next")).toBeTruthy();
  });

  it("reads Next when the Base holds a different set than the pick", () => {
    remap({ currentLinks: { slId: "something-else" } });
    expect(footerBtn("Next")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Wizard next: Re-map Base Set" })).toBeNull();
  });

  it("checklist sections count for the status, not the label: a changed tick still reads Next", () => {
    remap({
      slOptions: [],
      currentLinks: {},
      checklist: {
        sections: [
          { sectionKey: "base", name: "Base" },
          { sectionKey: "base rated prospects", name: "Base Rated Prospects" },
        ],
        linkedKeys: ["base"],
      },
    });
    expect(footerBtn("Next")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Next will keep the current mapping.");
    fireEvent.click(screen.getByRole("option", { name: /Base Rated Prospects/ }));
    expect(footerBtn("Next")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Next will link these picks.");
  });

  it("the popup keeps Re-map Base Set / Confirm Base Set, and the wizard reads Next for a first map too", () => {
    const { unmount } = renderPicker({
      mode: "remap",
      slOptions: TWO_SL,
      currentLinks: { slId: "tc" },
    });
    expect(screen.getByRole("button", { name: "Re-map Base Set" })).toBeTruthy();
    unmount();

    const popupInitial = renderPicker({ mode: "initial" });
    expect(screen.getByRole("button", { name: "Confirm Base Set" })).toBeTruthy();
    popupInitial.unmount();

    remap({ mode: "initial" });
    expect(footerBtn("Next")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Wizard next: Confirm Base Set" })).toBeNull();
  });

  it("reads Next for a BSC candidate equal to the held BSC id and for one that is not", () => {
    const { unmount } = remap({
      slOptions: [],
      bscOptions: [{ value: "Topps Chrome", platformValue: "tc-bsc" }],
      currentLinks: { bscId: "tc-bsc" },
    });
    fireEvent.click(screen.getByLabelText("BSC base candidate: Topps Chrome"));
    expect(footerBtn("Next")).toBeTruthy();
    unmount();

    remap({
      slOptions: [],
      bscOptions: [{ value: "Topps Chrome", platformValue: "tc-bsc" }],
      currentLinks: { bscId: "some-other-slug" },
    });
    fireEvent.click(screen.getByLabelText("BSC base candidate: Topps Chrome"));
    expect(footerBtn("Next")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Next will link these picks.");
  });

  it("pressing Next hands the unchanged picks to the confirm", async () => {
    const { onConfirm } = remap();
    await act(async () => {
      fireEvent.click(footerBtn("Next"));
    });
    expect(onConfirm).toHaveBeenCalledWith({ sl: TWO_SL[0], bsc: undefined });
  });

  it("describes itself by the re-map notice too, once it has loaded", () => {
    const notice = {
      totalCards: 12,
      slCards: 12,
      bscCards: 0,
      currentSlLabel: "Topps Chrome",
    };
    const { unmount } = remap({ remapNotice: notice });
    const group = screen.getByRole("group", { name: "Map Base" });
    expect(group.getAttribute("aria-describedby")).toBe(
      "base-set-picker-description base-set-picker-notice",
    );
    expect(
      document.getElementById("base-set-picker-notice")?.textContent,
    ).toContain("Currently mapped: SportLots — Topps Chrome");
    expect(screen.queryByRole("alert")).toBeNull();
    unmount();

    remap({ remapNotice: undefined });
    expect(
      screen.getByRole("group", { name: "Map Base" }).getAttribute("aria-describedby"),
    ).toBe("base-set-picker-description");
    expect(document.getElementById("base-set-picker-notice")).toBeNull();
  });

  it("states the impact only while the picks differ; matching picks keep just the Currently mapped line", () => {
    const notice = {
      totalCards: 12,
      slCards: 5,
      bscCards: 7,
      currentSlLabel: "Topps Chrome",
    };
    remap({ remapNotice: notice });
    const block = () => document.getElementById("base-set-picker-notice");
    // The pick equals the current mapping: no impact sentence, no breakdown.
    expect(block()?.textContent).toBe("Currently mapped: SportLots — Topps Chrome");
    expect(screen.queryByText(/those cards will move to the new set/)).toBeNull();
    expect(screen.queryByText(/through SportLots,/)).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome Update/ }));
    expect(
      screen.getByText(
        "12 cards are linked through the current mapping; those cards will move to the new set.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("5 through SportLots, 7 through BSC.")).toBeTruthy();
    expect(block()?.textContent).toContain("Currently mapped: SportLots — Topps Chrome");

    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome(?! Update)/ }));
    expect(screen.queryByText(/those cards will move to the new set/)).toBeNull();
  });

  it("the zero-cards sentence follows the same rule", () => {
    remap({
      remapNotice: { totalCards: 0, slCards: 0, bscCards: 0, currentSlLabel: "Topps Chrome" },
    });
    expect(screen.queryByText("No cards are linked through the current mapping yet.")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome Update/ }));
    expect(
      screen.getByText("No cards are linked through the current mapping yet."),
    ).toBeTruthy();
  });

  it("renders no notice block, and no dangling describedby, when matching picks leave it empty", () => {
    remap({ remapNotice: { totalCards: 12, slCards: 12, bscCards: 0 } });
    expect(document.getElementById("base-set-picker-notice")).toBeNull();
    expect(
      screen.getByRole("group", { name: "Map Base" }).getAttribute("aria-describedby"),
    ).toBe("base-set-picker-description");

    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome Update/ }));
    expect(document.getElementById("base-set-picker-notice")).not.toBeNull();
    expect(
      screen.getByRole("group", { name: "Map Base" }).getAttribute("aria-describedby"),
    ).toBe("base-set-picker-description base-set-picker-notice");
  });

  it("announces the footer label flip in a visually hidden status, and says nothing visible", () => {
    remap();
    const status = () => screen.getByRole("status");
    expect(status().textContent).toBe("Next will keep the current mapping.");
    expect(status().querySelector(".sr-only")).not.toBeNull();

    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome Update/ }));
    expect(status().textContent).toBe("Next will link these picks.");

    fireEvent.click(screen.getByRole("option", { name: /Topps Chrome(?! Update)/ }));
    expect(status().textContent).toBe("Next will keep the current mapping.");
  });

  it("a first map in the wizard says, visually hidden, that Next links the picks", () => {
    const { unmount } = remap({ mode: "initial" });
    expect(screen.getByRole("status").textContent).toBe("Next will link these picks.");
    expect(screen.getByRole("status").querySelector(".sr-only")).not.toBeNull();
    unmount();
  });

  it("no announcement outside the wizard: the popup stays empty", () => {

    renderPicker({ mode: "remap", slOptions: TWO_SL, currentLinks: { slId: "tc" } });
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
