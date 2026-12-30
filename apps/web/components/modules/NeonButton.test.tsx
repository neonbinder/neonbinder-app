/**
 * NEO-356 — NeonButton is the one place a button's colour is decided. These
 * lock in what each variant paints (as role variables, so it follows the
 * mode), the outline form, and the disabled look in both modes, including the
 * `aria-disabled` path a caller uses to keep a button in the tab order.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import NeonButton, { neonButtonPaint, type NeonButtonVariant } from "./NeonButton";

const HUE: Record<NeonButtonVariant, string> = {
  primary: "green",
  secondary: "blue",
  tertiary: "purple",
  quaternary: "yellow",
  negative: "pink",
};

const prop = (el: HTMLElement, name: string) => el.style.getPropertyValue(name);

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe("NeonButton variants", () => {
  for (const variant of Object.keys(HUE) as NeonButtonVariant[]) {
    const hue = HUE[variant];

    it(`${variant} fills with neon ${hue}, its hover role and its on-neon ink`, () => {
      render(<NeonButton variant={variant}>Go</NeonButton>);
      const button = screen.getByRole("button", { name: "Go" });
      expect(prop(button, "--nb-fill")).toBe(`var(--neon-${hue})`);
      expect(prop(button, "--nb-fill-hover")).toBe(`var(--neon-${hue}-hover)`);
      expect(prop(button, "--nb-ink")).toBe(`var(--on-neon-${hue})`);
      expect(prop(button, "--nb-edge")).toBe("transparent");
    });

    it(`${variant} outline draws the hue as text and edge, filling under the pointer`, () => {
      render(
        <NeonButton variant={variant} outline>
          Go
        </NeonButton>,
      );
      const button = screen.getByRole("button", { name: "Go" });
      expect(prop(button, "--nb-fill")).toBe("transparent");
      expect(prop(button, "--nb-ink")).toBe(`var(--neon-${hue}-text)`);
      expect(prop(button, "--nb-edge")).toBe(`var(--neon-${hue}-text)`);
      expect(prop(button, "--nb-fill-hover")).toBe(`var(--neon-${hue})`);
      expect(prop(button, "--nb-ink-hover")).toBe(`var(--on-neon-${hue})`);
      expect(prop(button, "--nb-edge-hover")).toBe(`var(--neon-${hue})`);
    });
  }

  it("is primary by default, a Radix solid button at size 2, with the app's focus outline", () => {
    render(<NeonButton>Save</NeonButton>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(prop(button, "--nb-fill")).toBe("var(--neon-green)");
    expect(button.className).toContain("neon-button");
    expect(button.className).toContain("focus-outline");
    expect(button.className).toContain("rt-r-size-2");
  });

  it("paints only with role variables, never a literal colour", () => {
    for (const variant of Object.keys(HUE) as NeonButtonVariant[]) {
      for (const outline of [false, true]) {
        for (const value of Object.values(neonButtonPaint(variant, outline))) {
          expect(value).toMatch(/^(var\(--[a-z0-9-]+\)|transparent)$/);
        }
      }
    }
  });

  it("keeps the caller's className, style, type, handlers and aria attributes", () => {
    const onClick = vi.fn();
    render(
      <NeonButton
        variant="negative"
        type="submit"
        className="w-full"
        style={{ marginTop: "4px" }}
        aria-label="Delete the binder"
        onClick={onClick}
      >
        Delete
      </NeonButton>,
    );
    const button = screen.getByRole("button", { name: "Delete the binder" });
    expect(button.getAttribute("type")).toBe("submit");
    expect(button.className).toContain("w-full");
    expect(button.style.marginTop).toBe("4px");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("`dashed` marks an outline for the dashed edge, and does nothing to a fill", () => {
    render(
      <>
        <NeonButton variant="quaternary" outline dashed>
          Seen
        </NeonButton>
        <NeonButton variant="quaternary" outline>
          Quick
        </NeonButton>
        <NeonButton variant="quaternary" dashed>
          Fill
        </NeonButton>
      </>,
    );
    const seen = screen.getByRole("button", { name: "Seen" });
    expect(seen.className).toContain("neon-button-dashed");
    expect(seen.className).toContain("focus-outline");
    // The same paint as a solid outline: the class only changes how the edge is drawn.
    expect(prop(seen, "--nb-edge")).toBe("var(--neon-yellow-text)");
    for (const name of ["Quick", "Fill"]) {
      expect(screen.getByRole("button", { name }).className).not.toContain("neon-button-dashed");
    }
  });

  it("forwards its ref to the button", () => {
    const ref = { current: null as HTMLButtonElement | null };
    render(<NeonButton ref={ref}>Focus me</NeonButton>);
    expect(ref.current).toBe(screen.getByRole("button", { name: "Focus me" }));
  });
});

describe("NeonButton disabled", () => {
  it("dark: a fill swaps to the neutral button fill and quiet ink, like light (NEO-482)", () => {
    document.documentElement.dataset.theme = "dark";
    render(
      <NeonButton variant="secondary" disabled>
        Preview
      </NeonButton>,
    );
    const button = screen.getByRole("button", { name: "Preview" });
    // A dimmed neon read as the same hue, still pressable: the fill goes grey.
    expect(button.style.backgroundColor).toBe("var(--button-neutral)");
    expect(button.style.color).toBe("var(--ink-3)");
    expect(button.style.opacity).toBe("");
    expect(button.style.cursor).toBe("not-allowed");
  });

  it("light: a fill swaps to the neutral button fill and quiet ink, at full opacity", () => {
    document.documentElement.dataset.theme = "light";
    render(
      <NeonButton variant="negative" disabled>
        Cancel
      </NeonButton>,
    );
    const button = screen.getByRole("button", { name: "Cancel" });
    expect(button.style.backgroundColor).toBe("var(--button-neutral)");
    expect(button.style.color).toBe("var(--ink-3)");
    expect(button.style.opacity).toBe("");
    expect(button.style.cursor).toBe("not-allowed");
  });

  it("aria-disabled looks the same as disabled but stays in the tab order", () => {
    document.documentElement.dataset.theme = "dark";
    render(<NeonButton aria-disabled>Confirm</NeonButton>);
    const button = screen.getByRole("button", { name: "Confirm" });
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.style.backgroundColor).toBe("var(--button-neutral)");
    expect(button.style.cursor).toBe("not-allowed");
  });

  it("aria-disabled in light takes the neutral fill too", () => {
    document.documentElement.dataset.theme = "light";
    render(
      <NeonButton variant="tertiary" aria-disabled="true">
        Shuffle
      </NeonButton>,
    );
    const button = screen.getByRole("button", { name: "Shuffle" });
    expect(button.style.backgroundColor).toBe("var(--button-neutral)");
  });

  for (const mode of ["dark", "light"] as const) {
    it(`${mode}: an outline fades to half, keeping its hue`, () => {
      document.documentElement.dataset.theme = mode;
      render(
        <NeonButton variant="secondary" outline disabled>
          Back
        </NeonButton>,
      );
      const button = screen.getByRole("button", { name: "Back" });
      expect(button.style.opacity).toBe("0.5");
      expect(button.style.color).toBe("var(--neon-blue-text)");
      expect(button.style.cursor).toBe("not-allowed");
    });
  }

  it("a disabled dashed outline fades like any outline, with no solid ring over its dashes", () => {
    render(
      <NeonButton variant="tertiary" outline dashed disabled>
        Seen
      </NeonButton>,
    );
    const button = screen.getByRole("button", { name: "Seen" });
    expect(button.style.opacity).toBe("0.5");
    expect(button.style.boxShadow).toBe("none");
    expect(button.style.color).toBe("var(--neon-purple-text)");
    expect(button.style.cursor).toBe("not-allowed");
  });

  it("an enabled button sets no disabled look", () => {
    render(<NeonButton aria-disabled={false}>Go</NeonButton>);
    const button = screen.getByRole("button", { name: "Go" });
    expect(button.style.opacity).toBe("");
    expect(button.style.cursor).toBe("");
  });
});

describe("NeonButton forced-colours edge (NEO-1098)", () => {
  const classesFor = (props: { outline?: boolean; dashed?: boolean; forcedColorsDotted?: boolean }) => {
    const { unmount } = render(<NeonButton {...props}>Go</NeonButton>);
    const classes = screen.getByRole("button", { name: "Go" }).className.split(" ");
    unmount();
    return classes;
  };

  it("marks only a dashed outline that asks for it", () => {
    expect(classesFor({ outline: true, dashed: true, forcedColorsDotted: true })).toContain("neon-button-forced-dotted");
    expect(classesFor({ outline: true, dashed: true })).not.toContain("neon-button-forced-dotted");
    // No dashed edge to redraw.
    expect(classesFor({ outline: true, forcedColorsDotted: true })).not.toContain("neon-button-forced-dotted");
    expect(classesFor({ dashed: true, forcedColorsDotted: true })).not.toContain("neon-button-forced-dotted");
  });

  it("is drawn dotted only in forced colours, the normal edge staying dashed", () => {
    // happy-dom applies no stylesheet: this pins the rule the class is for.
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    const forced = css.slice(css.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/\.neon-button-forced-dotted::after,\s*\.forced-colors-dotted\s*\{\s*border-style: dotted;/);
    expect(css.slice(0, css.indexOf("@media (forced-colors: active)"))).not.toContain("dotted;");
  });
});
