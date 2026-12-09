// Origin: .maestro/flows/set-selector/topps-chrome-add-feature.yaml (Maestro suite retired in NEO-341; see git history)
// A set's Reprint feature toggles from its attributes panel, saves (toast),
// and re-hydrates from the stored value after a reload.
//
// R7a: a per-worker hand-made set (`rpt-<worker>`, Baseball > 2024 > Topps,
// no marketplace ids) with nothing beneath it. Since NEO-773 a set-level
// feature save follows down onto every row below holding the old value or
// none, so a flip on the real 2024 Topps Chrome set (the spec's old home)
// wrote Reprint across its rows while other specs read and built them.
// The spec still flips the toggle twice, so the stored value restores.
//
// Beyond the flow: Maestro cannot observe the toggle's state, so the flow
// proves re-hydration only as "still saveable after a reload". The toggle is
// a pressed button (aria-pressed), so here the persisted value itself is
// asserted after the reload.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { columnHeading, drillToCustom, openAttributesPanel, setBuilderReady } from "../../support/set-builder";

test(
  "Set attributes panel — toggle the Reprint feature, verify the save toast and its re-hydration across a reload (per-worker hand-made set)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const target = {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set: `rpt-${env.WORKER_INDEX}`,
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // R9: drillToCustom stops at the set row, so nothing is made beneath it.
    await drillToCustom(page, target);
    await expect(columnHeading(page, "Variant Types")).toBeVisible();
    // The panel remembers whether it was left open: a genuine "is it open?" branch.
    await openAttributesPanel(page);

    const reprint = page.getByRole("button", { name: "Value for Reprint" });
    await expect(reprint).toBeVisible();
    await expectAccessible(page, { label: "Hand-made set attributes panel" });
    const wasOn = (await reprint.getAttribute("aria-pressed")) === "true";
    await reprint.click();
    await expect(page.getByText(/Saved Reprint/)).toBeVisible();
    await expect(reprint).toHaveAttribute("aria-pressed", String(!wasOn));

    // A fresh page load and re-drill re-hydrates the panel from the stored value.
    await drillToCustom(page, target);
    await expect(columnHeading(page, "Variant Types")).toBeVisible();
    await openAttributesPanel(page);
    await expect(reprint).toHaveAttribute("aria-pressed", String(!wasOn));

    // Still saveable; this second flip restores the original value.
    await reprint.click();
    await expect(page.getByText(/Saved Reprint/)).toBeVisible();
    await expect(reprint).toHaveAttribute("aria-pressed", String(wasOn));
  },
);
