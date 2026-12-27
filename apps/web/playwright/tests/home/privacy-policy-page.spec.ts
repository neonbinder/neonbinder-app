// R1: the public, signed-out Privacy Policy at /privacy (NEO-421) is reachable
// from the landing page footer and from the About page, and reads as a policy:
// one h1, the shipping labels copy (NEO-764, NEO-800), the kept order tracking number (NEO-810), the comparing of saved scans (NEO-939), where a copy's photos can go when it sells or is removed and the date the policy last changed (NEO-973), eBay and MySlabs sections, a contact address, and it passes axe in light and dark.
import { test, expect, expectAccessible } from "../../support/fixtures";

test(
  "Privacy policy: reachable from the landing footer and About, with its eBay and MySlabs sections and contact address",
  { tag: ["@smoke", "@home"] },
  async ({ page }) => {
    // Signed out: every test starts in a fresh browser context (R4).
    await page.goto("/");

    // The landing footer carries the site links.
    const siteNav = page.getByRole("navigation", { name: "Site" });
    await expect(siteNav).toBeVisible();
    await expect(siteNav.getByRole("link", { name: "About", exact: true })).toBeVisible();
    await siteNav.getByRole("link", { name: "Privacy", exact: true }).click();

    // The policy page: exactly one h1.
    await expect(page).toHaveURL(/\/privacy$/);
    const h1 = page.getByRole("heading", { level: 1 });
    await expect(h1).toHaveText("Privacy Policy");
    await expect(h1).toHaveCount(1);
    // NEO-973: the date moves with the text.
    await expect(page.getByText("Last updated December 25, 2026", { exact: true })).toBeVisible();
    // NEO-764: the buyer's tracking link, in the shipping labels part of the policy.
    await expect(
      page.getByText(
        "Each label also gets its own private link, and whoever holds that link can see the label's USPS scan times and towns, the date the label was bought, and your public store name and logo (the logo may load from a web address you chose).",
      ),
    ).toBeVisible();
    // NEO-800: orders linked to a label, what a buyer holding its link sees of them, and never prices.
    const linkedOrders = page.getByText("You can also link orders to a label.");
    await expect(linkedOrders).toBeVisible();
    await expect(linkedOrders).toContainText("They never see prices.");
    // NEO-810: the tracking number a marketplace reports for an order is kept, beside what is never kept.
    const keptTracking = page.getByText("We keep the tracking number a marketplace reports for an order.");
    await expect(keptTracking).toBeVisible();
    await expect(keptTracking).toContainText("We don't store the buyer's name, address, email or phone number.");
    // NEO-831: a price sticker's public link, the scan camera, and what an in-person sale never keeps.
    await expect(
      page.getByRole("heading", { level: 3, name: "Price stickers and in-person sales", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("the video is never sent to us or stored.")).toBeVisible();
    await expect(page.getByText("We never ask for or keep a buyer's name or contact details.")).toBeVisible();

    // NEO-939: a saved card's front photo is compared with other collectors' scans, never shown to them.
    const comparedScans = page.getByText(
      "The front photo of a card you save, whether it came from a scan or you added it yourself, may be compared privately with other collectors' scans to work out which version a card is.",
    );
    await expect(comparedScans).toBeVisible();
    await expect(comparedScans).toContainText("Comparing it never shows it to another collector.");
    await expect(comparedScans).toContainText("Removing the card or selling it ends that use.");

    // NEO-973: a copy's photos can be on the listing of another copy of the card.
    await expect(
      page.getByText(
        "can go on your marketplace listings for that card, including when another copy of it in the same condition is the one for sale.",
      ),
    ).toBeVisible();
    // NEO-973: a sold or removed copy's photos can go on another copy of the card, and what taking them off there leaves.
    await expect(
      page.getByText(
        "If you sell or remove a copy, its photos can also go on another copy of the same card in the same condition, if there's no other photo NeonBinder can use for it.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("If that photo also moved to another copy, removing it there leaves the one kept with the sale."),
    ).toBeVisible();

    // The eBay section, and the in-page nav reaching it.
    const ebay = page.getByRole("region", { name: "eBay", exact: true });
    await expect(ebay.getByRole("heading", { level: 2, name: "eBay", exact: true })).toBeVisible();
    await page
      .getByRole("navigation", { name: "Policy sections" })
      .getByRole("link", { name: "eBay", exact: true })
      .click();
    await expect(page).toHaveURL(/\/privacy#ebay$/);
    await expect(ebay.getByRole("heading", { level: 2, name: "eBay", exact: true })).toBeInViewport();

    // The MySlabs section (NEO-749), reached the same way: what NeonBinder does
    // with a MySlabs key and its webhook.
    const myslabs = page.getByRole("region", { name: "MySlabs", exact: true });
    const myslabsHeading = myslabs.getByRole("heading", { level: 2, name: "MySlabs", exact: true });
    await expect(myslabsHeading).toBeVisible();
    await page
      .getByRole("navigation", { name: "Policy sections" })
      .getByRole("link", { name: "MySlabs", exact: true })
      .click();
    await expect(page).toHaveURL(/\/privacy#myslabs$/);
    await expect(myslabsHeading).toBeInViewport();

    // Where privacy questions and deletion requests go.
    const contact = page.getByRole("region", { name: "Contact us", exact: true });
    await expect(contact.getByRole("heading", { level: 2, name: "Contact us", exact: true })).toBeVisible();
    await expect(contact.getByRole("link", { name: "support@neonbinder.io", exact: true })).toHaveAttribute(
      "href",
      "mailto:support@neonbinder.io",
    );

    // The whole policy passes WCAG 2.2 A/AA, light and dark.
    await expectAccessible(page, { label: "Privacy policy" });

    // Back steps to the page the visitor came from, and the footer's About
    // link opens the About page.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(siteNav).toBeVisible();
    await siteNav.getByRole("link", { name: "About", exact: true }).click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.getByRole("heading", { level: 1, name: "About Neon Binder" })).toBeVisible();

    // About links to the policy.
    await page.getByRole("link", { name: "Privacy Policy", exact: true }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();

    // Browser Back steps through the URL: the previous view is About.
    await page.goBack();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.getByRole("heading", { level: 1, name: "About Neon Binder" })).toBeVisible();
  },
);
