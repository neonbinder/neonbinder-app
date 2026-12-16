// NEO-844 (R1): on Checklists, a card found by "Search every card" can't be boxed
// until its checklist has a common price, and the row that holds the add offers the
// price right there. With none set, the + on a hit writes nothing and opens the note
// with the quick prices under that row, the keyboard on 18¢. 25¢ sets the price, the
// note goes, the keyboard is back on the + and still nothing is boxed; the next press
// boxes one. The hold on the checklist itself is inventory-common-price-and-min-price's,
// the drawer's is inventory-common-price-held-in-the-drawer's.
//
// R7/R7a: writes only the signed-in user's own `variantCommonPrices` (Base's, cleared
// first if one is set, then left at 25¢) and `collectionCopies` (one copy of the TENTH
// ordinary Base row in Unsorted, typed back to 0), registered in SET-REGISTRY.md;
// never the set, its cards, players or teams. The bootstrap reset clears the account.
import {
  baseChecklistTitle,
  clearCommonPriceIfSet,
  drillToCollectorBase,
  ordinaryBaseRows,
  quickPrice,
  shortNameOf,
  TOPPS_CHROME_2024,
} from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/set-builder";

test(
  "Inventory: a searched card waits for its checklist's common price, picked right on its row, before it is boxed",
  { tag: ["@collection"] },
  async ({ page, signIn, isMobile }) => {
    const title = baseChecklistTitle(TOPPS_CHROME_2024);
    const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });

    await signIn("/inventory?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });

    // --- The card, and a checklist with no common price -----------------------------
    const checklist = await drillToCollectorBase(page);
    await clearCommonPriceIfSet(page, checklist, title);
    const card = await shortNameOf(ordinaryBaseRows(checklist).nth(9));

    // --- Search for it from the top of Checklists -------------------------------------
    await page.goto("/inventory?tab=checklists");
    const quick = page.getByRole("region", { name: "Quick search" });
    await quick.getByRole("searchbox", { name: "Search every card" }).fill(`2024 topps chrome ${card.player}`);
    const open = new RegExp(
      `^Open the checklist for 2024 Topps Chrome #${escapeRe(card.number)} ${escapeRe(card.player)}, [^,]+$`,
    );
    const hit = quick.getByRole("listitem").filter({ has: page.getByRole("button", { name: open }) });
    // The Base card may sit past the first few matches, its parallels before it.
    const showAll = quick.getByRole("button", { name: /^Show all \d+ matches$/ });
    await expect(hit.or(showAll).first()).toBeVisible();
    if (await showAll.isVisible()) await showAll.click();
    await expect(hit).toBeVisible();
    const count = hit.getByRole("textbox", { name: /^Quantity of / });
    const addOne = hit.getByRole("button", { name: /^Add one .+ to Unsorted$/ });
    await expect(count).toHaveValue("0");

    // --- + with no price: nothing boxed, the price choices under the row ----------------
    const note = hit.getByText(`Price tag first! ${title} has no common price yet. Set one to put it in a box.`, {
      exact: true,
    });
    await expect(note).toHaveCount(0);
    await addOne.click();
    await expect(note).toBeVisible();
    await expect(quickPrice(hit, title, "18¢")).toBeFocused();
    await expect(count).toHaveValue("0");
    await expectAccessible(page, { within: quick, label: "Inventory search, a hit held for its common price" });

    // --- 25¢ sets it; nothing is boxed until the + is pressed again -----------------------
    await quickPrice(hit, title, "25¢").click();
    await expect(said(`Common price for ${title} is $0.25`)).toBeVisible();
    await expect(note).toHaveCount(0);
    await expect(addOne).toBeFocused();
    await expect(count).toHaveValue("0");
    await addOne.click();
    await expect(said(/ 1 in Unsorted\.$/)).toBeVisible();
    await expect(count).toHaveValue("1");
    await expect(hit.getByText("$0.25", { exact: true })).toBeVisible();

    // --- Cleanup (R7): back to none -------------------------------------------------------
    await count.fill("0");
    await page.keyboard.press(isMobile ? "Enter" : "Tab");
    await expect(said(/ from Unsorted\. 0 left\.$/)).toBeVisible();
    await expect(count).toHaveValue("0");
  },
);
