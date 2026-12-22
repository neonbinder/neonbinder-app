import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { MemoryRouter } from "react-router";
import type { BinderSettingsPatch, Container, SmartRule } from "../data/types";

const capabilities = { binderRules: true };

vi.mock("../data/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data/store")>()),
  useCapabilities: () => capabilities,
  searchable: () => false,
  useDrill: () => [],
  useRuleBrands: () => [],
  useSuggestions: () => [],
}));

vi.mock("../catalog/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../catalog/search")>()),
  useSearchText: (q: string) => q,
}));

import BinderSettingsDialog from "./BinderSettingsDialog";
import { PLAIN_LABEL } from "./label";

/**
 * NEO-925 — a smart binder's two new settings (Jason, 2026-12-21): "Show
 * every parallel" under Empty slots ("a display only rule, not a 'could fit'
 * rule") and "Take more than one copy" under Smart rule ("some collectors
 * wall of the cards some only want one copy"; "default to off"). Each saves
 * as it is ticked, like the dialog's other choices; neither shows on a
 * binder without a rule.
 */

const RULE: SmartRule = { version: 1, match: "all", terms: [{ test: { kind: "player", playerIds: ["p1"] } }] };
const PLAIN: Container = { id: "b1", kind: "binder", name: "Slab case", count: null };
const SMART: Container = { ...PLAIN, name: "Wall", smartRule: RULE, ruleNames: { p1: "Ken Griffey Jr." } };

const PARALLELS = /^Show every parallel/;
const COPIES = /^Take more than one copy/;

function draw(container: Container) {
  const onSettings = vi.fn<(patch: BinderSettingsPatch) => void>();
  render(
    <MemoryRouter>
      <Theme>
        <BinderSettingsDialog
          container={container}
          layout={{ sort: null, emptySlots: false }}
          follows={false}
          tooBigToSort={null}
          onSettings={onSettings}
          onSortNow={() => undefined}
          onRule={async () => null}
          onFindCards={() => undefined}
          label={PLAIN_LABEL}
          onEditLabel={() => undefined}
          onEditContainer={() => undefined}
          onClose={() => undefined}
        />
      </Theme>
    </MemoryRouter>,
  );
  return { onSettings };
}

afterEach(() => {
  cleanup();
  capabilities.binderRules = true;
});

describe("a smart binder's parallels and copies settings (NEO-925)", () => {
  it("shows neither on a binder with no rule, nor when the store has no smart rules (the demo)", () => {
    draw(PLAIN);
    expect(screen.queryByRole("checkbox", { name: PARALLELS })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: COPIES })).toBeNull();
    cleanup();
    capabilities.binderRules = false;
    draw(SMART);
    expect(screen.queryByRole("checkbox", { name: PARALLELS })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: COPIES })).toBeNull();
  });

  it("shows both on a smart binder, off by default, each in its own section", () => {
    draw(SMART);
    const parallels = screen.getByRole("checkbox", { name: PARALLELS }) as HTMLInputElement;
    const copies = screen.getByRole("checkbox", { name: COPIES }) as HTMLInputElement;
    expect(parallels.checked).toBe(false);
    expect(copies.checked).toBe(false);
    expect(parallels.closest("fieldset")?.querySelector("legend")?.textContent).toBe("Empty slots");
    expect(copies.closest("section")?.querySelector("h3")?.textContent).toBe("Smart rule");
  });

  it("saves each as it is ticked: true to turn it on, null back to the default", () => {
    const { onSettings } = draw(SMART);
    fireEvent.click(screen.getByRole("checkbox", { name: PARALLELS }));
    expect(onSettings).toHaveBeenLastCalledWith({ allParallels: true });
    fireEvent.click(screen.getByRole("checkbox", { name: COPIES }));
    expect(onSettings).toHaveBeenLastCalledWith({ extraCopies: true });
    cleanup();
    const on = draw({ ...SMART, settings: { allParallels: true, extraCopies: true } });
    const parallels = screen.getByRole("checkbox", { name: PARALLELS }) as HTMLInputElement;
    const copies = screen.getByRole("checkbox", { name: COPIES }) as HTMLInputElement;
    expect(parallels.checked).toBe(true);
    expect(copies.checked).toBe(true);
    fireEvent.click(parallels);
    expect(on.onSettings).toHaveBeenLastCalledWith({ allParallels: null });
    fireEvent.click(copies);
    expect(on.onSettings).toHaveBeenLastCalledWith({ extraCopies: null });
  });

  it("hides the copies choice while the rule is being edited", () => {
    draw(SMART);
    fireEvent.click(screen.getByRole("button", { name: "Edit the rule" }));
    expect(screen.queryByRole("checkbox", { name: COPIES })).toBeNull();
    expect(screen.getByRole("checkbox", { name: PARALLELS })).toBeTruthy();
  });
});
