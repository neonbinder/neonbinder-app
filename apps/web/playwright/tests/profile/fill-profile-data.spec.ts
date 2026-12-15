// Origin: .maestro/flows/profile/fill-profile-data.yaml (Maestro suite retired in NEO-341; see git history)
// A new collector fills in their public profile, saves it, and opens the page it makes.
// Dedicated `new-profile` account: reset on the way in, so every field starts empty.
//
// NEO-843: the username's label is the address the page will live at
// ("neonbinder.io/u/username" until something is typed), and "View profile"
// stands beside the Public Profile title once a username is SAVED, never for
// one that is only typed. Its name is matched exactly: the line after a save
// carries a second link, "View your profile at /u/<username>".
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";

test("Fill Profile Data", { tag: ["@profile"] }, async ({ page, signIn, env }) => {
  const u = env.TEST_USERNAME;
  await signIn("/testing/reset?redirect=/profile/public", { account: "new-profile" });
  await expect(page.getByText("Profile Settings", { exact: true })).toBeVisible({
    timeout: LAUNCH_GATE,
  });

  // Basic Info.
  await expect(page.getByText("Basic Info", { exact: true })).toBeVisible();
  const username = page.getByLabel(/^Username/);
  // The whole label: "Username: " is read out but not shown.
  const address = (name: string) =>
    page.getByText(`Username: neonbinder.io/u/${name}`, { exact: true });
  const viewProfile = page.getByRole("link", { name: "View profile", exact: true });
  await expect(page.getByRole("heading", { name: "Public Profile", exact: true })).toBeVisible();
  await expect(username).toHaveValue("");
  await expect(address("username")).toBeVisible();
  await expect(viewProfile).toHaveCount(0);
  await expectAccessible(page, { label: "Profile, Public Profile tab (empty)" });

  // The address follows the field: what was typed is cleaned up in both, and
  // clearing it brings the placeholder word back.
  await username.fill("Cool Cards_9!");
  await expect(username).toHaveValue("coolcards9");
  await expect(address("coolcards9")).toBeVisible();
  await username.fill("");
  await expect(address("username")).toBeVisible();
  await username.fill(u);
  await expect(address(u)).toBeVisible();
  await page.getByLabel("Display Name").fill(u);
  await page.getByLabel("Tagline").fill("Buying and Selling all kinds of Sports Cards");

  // Marketplace Links.
  await expect(page.getByText("Marketplace Links", { exact: true })).toBeVisible();
  await page.getByLabel("eBay Store URL").fill(`https://www.ebay.com/str/${u}`);
  await page
    .getByLabel("BuySportsCards URL")
    .fill(`https://www.buysportscards.com/Seller/1d8570d204/${u}`);
  await page.getByLabel("Sportlots URL").fill(`https://sportlots.com/dealers/?dealer=${u}`);
  await page.getByLabel("MySlabs URL").fill("http://myslabs.to/e8c447c0-5917-4326-be26-be2201e36d4a");

  // Payment Handles: each shows the link it will become as it is typed.
  await expect(page.getByText("Payment Handles", { exact: true })).toBeVisible();
  await page.getByLabel(/PayPal username/).fill(`${u}-pp`);
  await expect(page.getByText(`→ paypal.me/${u}-pp`)).toBeVisible();
  await page.getByLabel(/Venmo username/).fill(`${u}-venmo`);
  await expect(page.getByText(`→ venmo.com/${u}-venmo`)).toBeVisible();
  await page.getByLabel(/Cash App username/).fill(`${u}-cashapp`);
  await expect(page.getByText(`→ cash.app/$${u}-cashapp`)).toBeVisible();

  // Social Media.
  await expect(page.getByText("Social Media", { exact: true })).toBeVisible();
  await page.getByLabel("Twitter / X URL").fill(`https://x.com/${u}-twit`);
  await page.getByLabel("Instagram URL").fill(`https://instagram.com/${u}-ig`);
  await page.getByLabel("TikTok URL").fill(`https://tiktok.com/@${u}-tt`);

  // Typed is not saved: there is no page to open yet.
  await expect(viewProfile).toHaveCount(0);
  await page.getByRole("button", { name: "Save Public Profile" }).click();
  await expect(page.getByText(/^Profile saved/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(`View your profile at /u/${u}`)).toBeVisible();
  await expect(viewProfile).toBeVisible();
  await expect(viewProfile).toHaveAccessibleDescription("Opens in a new tab");
  await expect(address(u)).toBeVisible();
  await expectAccessible(page, { label: "Profile, Public Profile tab (saved)" });

  // "View profile" opens the public page in a new tab; this one stays put. It
  // follows the saved name, not a new one being typed over it.
  await username.fill(`${u}x`);
  await expect(address(`${u}x`)).toBeVisible();
  const opened = page.context().waitForEvent("page");
  await viewProfile.click();
  const publicPage = await opened;
  await expect(publicPage).toHaveURL(new RegExp(`/u/${u}$`));
  await expect(page).toHaveURL(/\/profile\/public$/);

  // The public page shows everything that was entered.
  await expect(publicPage.getByText("Buying and Selling all kinds of Sports Cards")).toBeVisible();
  await expect(publicPage.getByRole("heading", { name: u })).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`ebay\\.com/str/${u}`))).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`buysportscards\\.com/Seller/1d8570d204/${u}`))).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`sportlots\\.com/dealers.*${u}`))).toBeVisible();
  await expect(publicPage.getByText(/myslabs\.to\//)).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`paypal\\.me/${u}-pp`))).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`venmo\\.com/${u}-venmo`))).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`cash\\.app.*${u}-cashapp`))).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`x\\.com/${u}-twit`))).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`instagram\\.com/${u}-ig`))).toBeVisible();
  await expect(publicPage.getByText(new RegExp(`tiktok\\.com.*${u}-tt`))).toBeVisible();
  await expectAccessible(publicPage, { label: "Public profile page" });
});
