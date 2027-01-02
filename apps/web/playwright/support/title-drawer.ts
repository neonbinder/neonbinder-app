/**
 * The card drawer as a title spec uses it (NEO-1099): open a hand-made card, change one fact that
 * its listing title is built from, regenerate, and read the whole title and its "Left out to fit"
 * pills. Regenerate builds from the facts in "Title built from", so every change waits for its chip
 * there: the save notice alone is no gate, as a second save of one field says the same words while
 * the first save's notice is still up.
 *
 * Contract helper: `expectTitle` is the one assertion on the title, always whole and exact.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { editCardButton, escapeRe } from "./cards";

export interface TitleDrawer {
  drawer: Locator;
  open(cardNumber: string): Promise<void>;
  close(): Promise<void>;
  /**
   * Type a field of the open card, then wait for "Saved <notice>" and, with `source`, for the chip
   * whose text ends in it. Leave `source` out only for a fact the title does not use, and only for
   * that field's first save in the open drawer.
   */
  setField(field: Locator, value: string, notice: string, source?: string): Promise<void>;
  setName(name: string): Promise<void>;
  /** Press a trait chip that is off, and wait until the title is built from it (`source`). */
  turnOn(chip: string, source: string): Promise<void>;
  regenerate(): Promise<void>;
  /** The title is exactly `title`, and the pills are exactly `leftOut` (none by default). */
  expectTitle(title: string, leftOut?: string[]): Promise<void>;
}

export function titleDrawer(page: Page): TitleDrawer {
  const drawer = page.getByRole("dialog", { name: /^Card #/ });
  const cardTitle = drawer.getByRole("textbox", { name: "Card title", exact: true });
  const builtFrom = drawer.getByRole("list", { name: "Title built from" });
  const leftOutPills = drawer.getByRole("list", { name: "Left out to fit" }).getByRole("listitem");

  /** A chip ends in its value, after its label when it shows one ("Card name Ace", "AUTO"). */
  const expectSource = (value: string) =>
    expect(
      builtFrom.getByRole("listitem").filter({ hasText: new RegExp(`(^|\\s)${escapeRe(value)}$`) }),
    ).toBeVisible();

  const setField = async (field: Locator, value: string, notice: string, source?: string) => {
    await field.fill(value);
    await field.press("Enter");
    // The drawer adds ". Description rebuilt" once the row brings the rebuilt description.
    const saved = new RegExp(`^${escapeRe(`Saved ${notice}`)}(\\. Description rebuilt)?$`);
    await expect(drawer.getByRole("status").getByText(saved)).toBeVisible();
    if (source !== undefined) await expectSource(source);
  };

  return {
    drawer,
    setField,
    async open(cardNumber) {
      await editCardButton(page, cardNumber).click();
      await expect(cardTitle).toBeVisible();
      await expect(builtFrom).toBeVisible();
    },
    async close() {
      await drawer.getByRole("button", { name: "Done editing card" }).click();
      await expect(drawer).toBeHidden();
    },
    async setName(name) {
      await setField(drawer.getByRole("textbox", { name: "Card name", exact: true }), name, "Card name", name);
    },
    async turnOn(chip, source) {
      const toggle = drawer
        .getByRole("group", { name: "Card attributes" })
        .getByRole("button", { name: `Toggle ${chip}`, exact: true });
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expectSource(source);
    },
    async regenerate() {
      // aria-disabled while the row is saving: `disabled: false` waits it out.
      await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    },
    async expectTitle(title, leftOut = []) {
      await expect(cardTitle).toHaveValue(title);
      // NEO-665: every pill but the last ends in a screen-reader-only ", ".
      await expect(leftOutPills).toHaveText(leftOut.map((item) => new RegExp(`^${escapeRe(item)}(,\\s*)?$`)));
    },
  };
}
