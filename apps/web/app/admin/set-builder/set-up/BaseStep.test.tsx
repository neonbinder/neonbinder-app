/**
 * NEO-681 — Close on the Base form moves on only when the Base is mapped.
 */
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import BaseStep from "./BaseStep";

const hoisted = vi.hoisted(() => ({ askAgain: vi.fn(), mounts: 0 }));

vi.mock("@/components/SetUp/footer-host", () => ({ StepFooter: () => null }));
vi.mock("@/components/SetSelector/BaseMappingForm", () => ({
  default: function MockForm({
    onClose,
    mode,
    autoConfirm,
  }: {
    onClose: (reason: "mapped" | "dismissed", detail?: { auto?: boolean }) => void;
    mode: string;
    autoConfirm?: boolean;
  }) {
    // One id per mount, so a test can tell a remount from a re-render.
    const [instance] = useState(() => ++hoisted.mounts);
    return (
      <div data-testid="form" data-mode={mode} data-instance={instance} data-auto={String(!!autoConfirm)}>
        <button type="button" onClick={() => onClose("dismissed")}>
          Form close
        </button>
        <button type="button" onClick={() => onClose("mapped")}>
          Form mapped
        </button>
        <button type="button" onClick={() => onClose("mapped", { auto: true })}>
          Form mapped by itself
        </button>
      </div>
    );
  },
}));

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.search}|${JSON.stringify(location.state)}`}</p>;
}

/** The step in a router, as it is when Next pushed the entry (or not). */
function render(ui: ReactElement, state: unknown = null) {
  return rtlRender(
    <MemoryRouter initialEntries={[{ pathname: "/", search: "?step=base", state }]}>
      {ui}
      <Where />
    </MemoryRouter>,
  );
}

/**
 * The step as Next opens it: the page is on another entry, then pushes this one with `state`
 * (a PUSH, as the real Next does). A render at an initial entry is a POP, as a Forward or a refresh is.
 */
function renderPushed(ui: ReactElement, state: unknown) {
  function PushThenShow() {
    const navigate = useNavigate();
    const location = useLocation();
    const pushed = useRef(false);
    useEffect(() => {
      if (pushed.current) return;
      pushed.current = true;
      navigate({ search: "?step=base" }, { state });
    }, [navigate]);
    return location.search === "?step=base" ? ui : null;
  }
  return rtlRender(
    <MemoryRouter initialEntries={["/"]}>
      <PushThenShow />
      <Where />
    </MemoryRouter>,
  );
}

const go = { next: vi.fn(), back: vi.fn(), to: vi.fn() };
const setId = "set1" as Id<"selectorOptions">;
const driver = { askAgain: hoisted.askAgain } as never;
const facts = (baseMapped: boolean) =>
  ({ base: { _id: "base1" }, baseMapped }) as never;

beforeEach(() => {
  go.next.mockClear();
  hoisted.askAgain.mockClear();
  hoisted.mounts = 0;
});

describe("Base step Close", () => {
  it("stays when nothing is mapped", () => {
    render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).not.toHaveBeenCalled();
    expect(hoisted.askAgain).not.toHaveBeenCalled();
  });

  it("goes on once a Base is mapped, asking the wizard's fetch driver for the Base's lines", () => {
    render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Form mapped" }));
    expect(hoisted.askAgain).toHaveBeenCalledTimes(1);
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("goes on from a re-map that is closed, because the Base is already mapped", () => {
    render(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("shows the mapping form for an already-mapped Base, not a summary", () => {
    render(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    expect(screen.getByRole("button", { name: "Form close" })).toBeTruthy();
    expect(screen.getByTestId("form").getAttribute("data-mode")).toBe("remap");
    expect(screen.queryByText("Base is mapped.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Re-map Base" })).toBeNull();
  });

  it("opens the form in initial mode when the Base is not mapped yet", () => {
    render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    expect(screen.getByTestId("form").getAttribute("data-mode")).toBe(
      "initial",
    );
  });

  it("keeps initial mode and the same form when the pick flips the Base to mapped", () => {
    const { rerender: rerenderIn } = render(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    const rerender = (ui: ReactElement) =>
      rerenderIn(
        <MemoryRouter initialEntries={[{ pathname: "/", search: "?step=base" }]}>{ui}<Where /></MemoryRouter>,
      );
    const before = screen.getByTestId("form").getAttribute("data-instance");
    rerender(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    const form = screen.getByTestId("form");
    expect(form.getAttribute("data-mode")).toBe("initial");
    expect(form.getAttribute("data-instance")).toBe(before);
  });

  it("keeps remap mode and the same form when the Base turns unmapped", () => {
    const { rerender: rerenderIn } = render(
      <BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />,
    );
    const rerender = (ui: ReactElement) =>
      rerenderIn(
        <MemoryRouter initialEntries={[{ pathname: "/", search: "?step=base" }]}>{ui}<Where /></MemoryRouter>,
      );
    const before = screen.getByTestId("form").getAttribute("data-instance");
    rerender(
      <BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />,
    );
    const form = screen.getByTestId("form");
    expect(form.getAttribute("data-mode")).toBe("remap");
    expect(form.getAttribute("data-instance")).toBe(before);
  });
});

describe("Base step save-and-skip (NEO-724)", () => {
  const auto = () => screen.getByTestId("form").getAttribute("data-auto");

  it("asks the form to save a lone pre-pick when Next brought the admin to an unmapped Base", () => {
    renderPushed(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />, { from: "fetch", advance: true });
    expect(auto()).toBe("true");
  });

  it("does not on a browser Forward onto the entry Next pushed (a pop), even if its state still says advance", () => {
    render(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />, { from: "fetch", advance: true });
    expect(auto()).toBe("false");
  });

  it("does not when the admin arrived any other way (a rail link, Back, a pasted link)", () => {
    render(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />, { from: "fetch" });
    expect(auto()).toBe("false");
    // a rail link carries no state at all
  });

  it("does not for a Base that is already mapped (a re-map)", () => {
    renderPushed(<BaseStep setId={setId} facts={facts(true)} go={go} driver={driver} />, { from: "fetch", advance: true });
    expect(auto()).toBe("false");
  });

  it("clears the marker from its history entry, keeping where Back pops to, so a Back or a refresh never saves", () => {
    renderPushed(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />, { from: "fetch", advance: true });
    expect(screen.getByTestId("where").textContent).toBe('?step=base|{"from":"fetch"}');
  });

  it("goes on through the form's own mapped close: the fetch driver asked, then the next step", () => {
    renderPushed(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />, { from: "fetch", advance: true });
    fireEvent.click(screen.getByRole("button", { name: "Form mapped" }));
    expect(hoisted.askAgain).toHaveBeenCalledTimes(1);
    expect(go.next).toHaveBeenCalledTimes(1);
  });

  it("says a save the picker made on its own to the wizard, and says nothing for the operator's own Next", () => {
    renderPushed(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />, { from: "fetch", advance: true });
    fireEvent.click(screen.getByRole("button", { name: "Form mapped by itself" }));
    expect(go.next).toHaveBeenLastCalledWith({ linkedBase: true });
    go.next.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Form mapped" }));
    expect(go.next).toHaveBeenLastCalledWith();
  });

  it("stays when the form closes unmapped (two candidates, a refusal, an error)", () => {
    renderPushed(<BaseStep setId={setId} facts={facts(false)} go={go} driver={driver} />, { from: "fetch", advance: true });
    fireEvent.click(screen.getByRole("button", { name: "Form close" }));
    expect(go.next).not.toHaveBeenCalled();
  });
});
