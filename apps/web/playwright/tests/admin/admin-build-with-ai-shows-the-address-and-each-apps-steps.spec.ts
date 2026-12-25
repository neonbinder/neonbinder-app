// R1, NEO-972: "Build sets with AI" (Admin) gives an admin everything they paste to connect Claude
// or ChatGPT to NeonBinder.
//   1. The Admin hub's card opens it: this deployment's own MCP address, three steps for Claude and
//      five for ChatGPT, each with the app's own page in a new tab, and a prompt that proves it
//      worked.
//   2. "Copy address" and "Copy prompt" each put exactly their text on the clipboard and say so.
//      By hand works too: focus on the address selects all of it.
//   3. Back steps out to the hub, and the Admin sub-tab opens the page again, marked as current.
//
// The expected address is read off the running site (support/mcp-client.ts), never written here: the
// repo is public. A copy is read back by pasting it into a labelled field in a tab of the same
// browser, as the admin would.
//
// NOT PROVED HERE: that the address answers (admin/mcp-*.spec.ts talk to it), and that a non-admin
// never sees the page (admin-catalog-hidden-from-non-admins.spec.ts). The links to Claude and
// ChatGPT are read, never followed.
//
// Read-only (R7); every wait is 7 s (R5) after the sign-in gate (R4).
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { mcpSiteUrl } from "../../support/mcp-client";

const PROMPT = "List your NeonBinder tools, then show me the sets to build.";

/** What the clipboard holds, pasted into a field of another tab. */
async function expectPasted(page: Page, text: string, why: string): Promise<void> {
  const tab = await page.context().newPage();
  await tab.setContent("<label>Pasted here <textarea></textarea></label>");
  const field = tab.getByLabel("Pasted here");
  await field.focus();
  await tab.keyboard.press("ControlOrMeta+V");
  await expect(field, why).toHaveValue(text);
  await tab.close();
}

test(
  "Admin: Build sets with AI gives the address and prompt to copy and the steps for Claude and ChatGPT (NEO-972)",
  { tag: ["@admin"] },
  async ({ page, signIn }) => {
    const region = (name: string) => page.getByRole("region", { name, exact: true });
    const title = page.getByRole("heading", { level: 2, name: "Build sets with AI", exact: true });
    const address = region("NeonBinder's address");
    const claude = region("Claude");
    const chatgpt = region("ChatGPT");
    const check = region("Check it worked");
    const addressText = address.getByRole("group", { name: "Address to copy", exact: true });
    const hubCard = page.getByRole("link", { name: /Hook up Claude or ChatGPT to NeonBinder/ });

    // ── 1. THE HUB'S CARD ──
    await signIn("/admin");
    await expect(hubCard).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(hubCard.getByRole("heading", { name: "Build sets with AI", exact: true })).toBeVisible();
    await hubCard.click();
    await expect(page).toHaveURL(/\/admin\/build-with-ai$/);
    await expect(page.getByRole("heading", { level: 1, name: "Admin", exact: true })).toBeVisible();
    // The hub's card is an h2 of the same name, so the page is proved by its own region.
    await expect(address).toBeVisible();
    await expect(title).toBeVisible();

    const mcpAddress = `${await mcpSiteUrl(page)}/mcp`;
    await expect(addressText).toHaveText(mcpAddress);

    const claudeSteps = claude.getByRole("list").getByRole("listitem");
    await expect(claudeSteps).toHaveText([/Add custom connector/, /Paste the address/, /sign in to NeonBinder/]);
    const claudeLink = claude.getByRole("link", { name: "Connectors in Claude (opens in a new tab)", exact: true });
    await expect(claudeLink).toHaveAttribute("href", "https://claude.ai/customize/connectors");
    await expect(claudeLink).toHaveAttribute("target", "_blank");

    const chatgptSteps = chatgpt.getByRole("list").getByRole("listitem");
    await expect(chatgptSteps).toHaveText([
      /Add custom MCP server/,
      /paste the address in Server URL/,
      /Create as a plugin/,
      /sign in to NeonBinder/,
      /pick NeonBinder/,
    ]);
    const chatgptLink = chatgpt.getByRole("link", { name: "Plugins in ChatGPT (opens in a new tab)", exact: true });
    await expect(chatgptLink).toHaveAttribute("href", "https://chatgpt.com/plugins");
    await expect(chatgptLink).toHaveAttribute("target", "_blank");

    await expect(check.getByRole("group", { name: "Prompt to copy", exact: true })).toHaveText(PROMPT);
    await expectAccessible(page, { label: "Build sets with AI" });

    // ── 2. THE COPIES ── each paste follows a different text, so a copy that did nothing is red.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await address.getByRole("button", { name: "Copy address", exact: true }).click();
    await expect(address.getByRole("status")).toHaveText("Address copied.");
    await expectPasted(page, mcpAddress, "Copy address copies the whole address and nothing else");

    await check.getByRole("button", { name: "Copy prompt", exact: true }).click();
    await expect(check.getByRole("status")).toHaveText("Prompt copied.");
    await expectPasted(page, PROMPT, "Copy prompt copies the whole prompt and nothing else");
    await expectAccessible(page, { label: "Build sets with AI after a copy" });

    await addressText.focus();
    await page.keyboard.press("ControlOrMeta+C");
    await expectPasted(page, mcpAddress, "focus on the address selects all of it");

    // ── 3. BACK, AND THE SUB-TAB ──
    await page.goBack();
    await expect(hubCard).toBeVisible();
    await expect(address).toHaveCount(0);
    const subTab = page
      .getByRole("navigation", { name: "Admin sections" })
      .getByRole("link", { name: "Build sets with AI", exact: true });
    await expect(subTab).not.toHaveAttribute("aria-current", "page");
    await subTab.click();
    await expect(addressText).toHaveText(mcpAddress);
    await expect(subTab).toHaveAttribute("aria-current", "page");
  },
);
