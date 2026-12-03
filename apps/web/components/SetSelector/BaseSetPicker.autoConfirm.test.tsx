/**
 * NEO-724 — the wizard's Next lands on an unmapped Base: when the picker
 * pre-picks one set on every marketplace that offers sets, it confirms those
 * picks itself, once. Two candidates, cards at stake or a touched pick leave
 * it for the operator.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { describe, expect, it, vi } from "vitest";

import BaseSetPicker from "./BaseSetPicker";

type PickerProps = React.ComponentProps<typeof BaseSetPicker>;

const TC = { value: "Topps Chrome", platformValue: "tc" };
const TC_TWIN = { value: "Topps Chrome", platformValue: "tc2" };
const OTHER = { value: "Topps Heritage", platformValue: "th" };
const NO_CARDS = { totalCards: 0, slCards: 0, bscCards: 0 };

function renderPicker(overrides: Partial<PickerProps> = {}) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const props: PickerProps = {
    isOpen: true,
    onClose: vi.fn(),
    onConfirm,
    slOptions: [TC],
    bscOptions: [],
    setName: "Topps Chrome",
    manufacturer: "Topps",
    loading: false,
    mode: "initial",
    autoConfirm: true,
    remapNotice: NO_CARDS,
    currentLinks: {},
    presentation: "embedded",
    ...overrides,
  };
  const view = (p: PickerProps) => (
    <Theme>
      <BaseSetPicker {...p} />
    </Theme>
  );
  const utils = render(view(props));
  return { ...utils, onConfirm, props, again: (next: Partial<PickerProps>) => utils.rerender(view({ ...props, ...next })) };
}

describe("BaseSetPicker autoConfirm", () => {
  it("confirms the lone pre-picked SportLots set, once", async () => {
    const { onConfirm, again } = renderPicker();
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].sl).toEqual(TC);
    // A re-render (the host's data moving) never confirms again.
    again({});
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("confirms both sides when each marketplace has its one pre-pick", async () => {
    const { onConfirm } = renderPicker({ bscOptions: [{ value: "Topps Chrome", platformValue: "bsc-tc" }] });
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].sl).toEqual(TC);
    expect(onConfirm.mock.calls[0][0].bsc).toEqual({ value: "Topps Chrome", platformValue: "bsc-tc" });
  });

  it("waits for the options to load", async () => {
    const { onConfirm, again } = renderPicker({ loading: true, slOptions: [] });
    await act(async () => {});
    expect(onConfirm).not.toHaveBeenCalled();
    again({ loading: false, slOptions: [TC] });
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("stops on two candidates that both fit: nothing is pre-picked on that side", async () => {
    const { onConfirm } = renderPicker({ slOptions: [TC, TC_TWIN] });
    await act(async () => {});
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("stops when one side is pre-picked and the other has candidates but no pre-pick", async () => {
    const { onConfirm } = renderPicker({
      bscOptions: [OTHER, { value: "Topps Series Two", platformValue: "b2" }],
    });
    await act(async () => {});
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("stops on a lone option that is not an exact match (never pre-picked)", async () => {
    const { onConfirm } = renderPicker({ slOptions: [OTHER] });
    await act(async () => {});
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("stops when cards ride on the Base's current links and the picks differ", async () => {
    const { onConfirm } = renderPicker({
      remapNotice: { totalCards: 12, slCards: 0, bscCards: 12 },
      currentLinks: { bscId: "old" },
    });
    await act(async () => {});
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("hands its own confirm a second argument saying so; the host's own Next never does", async () => {
    const { onConfirm } = renderPicker({ renderFooter: (a) => <button type="button" onClick={a.confirm}>Host next</button> });
    await act(async () => {});
    expect(onConfirm.mock.calls[0][1]).toEqual({ auto: true });
    fireEvent.click(screen.getByRole("button", { name: "Host next" }));
    await act(async () => {});
    expect(onConfirm.mock.calls[1]).toHaveLength(1);
  });

  it("stops when the checklist offers sections and none is pre-ticked, even with a lone pre-picked set", async () => {
    const sections = [
      { sectionKey: "base", name: "Base", rowCount: 10, kind: "other" as const },
      { sectionKey: "bomb", name: "Bomb Squad", rowCount: 10, kind: "other" as const },
    ];
    const { onConfirm, again } = renderPicker({ checklist: { sections, linkedKeys: [] } });
    await act(async () => {});
    expect(onConfirm).not.toHaveBeenCalled();
    again({});
    await act(async () => {});
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("still confirms when the checklist's one base section is pre-ticked", async () => {
    const sections = [
      { sectionKey: "base", name: "Base", rowCount: 10, kind: "base" as const },
      { sectionKey: "bomb", name: "Bomb Squad", rowCount: 10, kind: "other" as const },
    ];
    const { onConfirm } = renderPicker({ checklist: { sections, linkedKeys: [] } });
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].checklistSectionKeys).toEqual(["base"]);
  });

  it("is off in remap mode, and without the prop", async () => {
    const remap = renderPicker({ mode: "remap" });
    await act(async () => {});
    expect(remap.onConfirm).not.toHaveBeenCalled();
    remap.unmount();
    const plain = renderPicker({ autoConfirm: false });
    await act(async () => {});
    expect(plain.onConfirm).not.toHaveBeenCalled();
  });

  it("leaves the host.s own Next working after it has run", async () => {
    const { onConfirm } = renderPicker({ renderFooter: (a) => <button type="button" onClick={a.confirm}>Host next</button> });
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Host next" }));
    await act(async () => {});
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
