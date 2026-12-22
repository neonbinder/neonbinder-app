// NEO-864 + NEO-904: words the insert's name repeats are in the card's title
// once. One feature (R1): the set's last words, when they open the insert's
// name, are said once ("... Chrome Update" + "Chrome Update Autographs"), and
// a card with AU on whose insert already says "Autographs" gets no AUTO beside
// it. (That AU does add AUTO when no name says it is
// card-autograph-format-appears-with-au-and-saves.)
//
// The set's name is three words and the insert repeats its last TWO on
// purpose: an insert that opens with the WHOLE set name, or with a one-word
// repeat, was already said once before NEO-864 and would prove nothing.
//
// A per-attempt hand-made set `ctw<token> Chrome Update` under the real
// Baseball › 2024 › Topps (R7a, no marketplace ids anywhere beneath it), its
// card #1 deleted at the end (R7). The title is 69 to 74 characters for every
// token length: nothing is cut, so the whole text can be asserted, and a stray
// AUTO would still fit (the 80-character cut can never hide one).
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { drillToCustom, setBuilderReady } from "../../support/set-builder";
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";

/** The open card's drawer, and the two texts built from the set's and insert's names. */
function cardDrawer(page: Page, cardNumber: string) {
  const drawer = page.getByRole("dialog", { name: `Card #${cardNumber}`, exact: true });
  return {
    drawer,
    title: drawer.getByRole("textbox", { name: "Card title", exact: true }),
    description: drawer.getByRole("textbox", { name: "Card description", exact: true }),
    au: drawer
      .getByRole("group", { name: "Card attributes" })
      .getByRole("button", { name: "Toggle AU", exact: true }),
  };
}

test(
  "Card title: the set's last words and the autograph word are each said once when the insert's name repeats them",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const num = "1";
    const set = `ctw${env.ATTEMPT_TOKEN} Chrome Update`;
    const insert = "Chrome Update Autographs";
    // The whole title, so a second "Chrome Update" or an added AUTO is a red.
    const expectedTitle = `2024 Topps ${set} Autographs Insert Ace #${num} Baseball`;
    const opening = `2024 Topps ${set} Autographs card #${num}.`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: insert,
    });
    await addCardViaForm(page, { cardNumber: num, playerName: "Ace" });

    await editCardButton(page, num).click();
    const { drawer, title, description, au } = cardDrawer(page, num);
    await expect(drawer.getByRole("textbox", { name: "Card name" })).toBeVisible();

    // Born title and description: "Chrome Update" once, the insert's own
    // remaining word kept. The "Insert:" line still says the whole name.
    await expect(title).toHaveValue(expectedTitle);
    await expect(description).toHaveValue(new RegExp(`^${opening.replace(/\./g, "\\.")}\\n`));
    await expect(description).toHaveValue(new RegExp(`^Insert: ${insert}\\.$`, "m"));

    // The right title is the one already stored, so a Regenerate over it would
    // change nothing on screen. Type over it first: what comes back is built now.
    // Typed BEFORE the AU press (NEO-927): the drawer has one save line, and it
    // must not already read "Saved Card title" when Regenerate is pressed.
    const status = drawer.getByRole("status");
    await title.fill("Typed over");
    await title.press("Enter");
    await expect(status.getByText("Saved Card title", { exact: true })).toBeVisible();

    // AU on. A typed title is the operator's: the press leaves it alone.
    await expect(au).toHaveAttribute("aria-pressed", "false");
    await au.click();
    await expect(au).toHaveAttribute("aria-pressed", "true");
    await expect(status.getByText("Saved Attributes. Autograph format choices added", { exact: true })).toBeVisible();
    await expect(title).toHaveValue("Typed over");

    await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    await expect(title).toHaveValue(expectedTitle);
    // The field shows the built title before it is saved, and turns read-only
    // only a few ms later, so neither the value nor `toBeEditable` proves the
    // save. The line turns from the AU save to this once the server has the
    // title, so the reload below cannot outrun the write.
    await expect(status.getByText("Saved Card title", { exact: true })).toBeVisible();
    // The description does say the card is signed: the builder saw AU and left
    // AUTO out of the title.
    await expect(description).toHaveValue(/^Autographed \(AUTO\)\.$/m);
    await expect(title).toBeEditable();

    // Reload: stored, not drawer state.
    await page.reload();
    await expect(editCardButton(page, num)).toBeVisible({ timeout: LAUNCH_GATE });
    await editCardButton(page, num).click();
    await expect(au).toHaveAttribute("aria-pressed", "true");
    await expect(title).toHaveValue(expectedTitle);
    await expect(description).toHaveValue(new RegExp(`^${opening.replace(/\./g, "\\.")}\\n`));
    await expectAccessible(page, { within: drawer, label: "Card drawer, AU on: title says Autographs once" });

    // Close and clean up this attempt's card.
    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer).toBeHidden();
    await deleteCardButton(page, num).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, num).click();
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
