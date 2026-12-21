// R1 (NEO-771, D14): the public, signed-out About page credits where our football
// player data comes from, as nflverse's CC BY 4.0 licence asks: a "Where Our
// Player Data Comes From" section naming nflverse with a link to its data, a link
// to the Creative Commons Attribution 4.0 licence, and a word that we change what
// comes in. NEO-772: the same section credits the college football sync's source,
// "Data provided by CollegeFootballData.com.", linking its site. NEO-834: it
// credits the basketball sync's sources too, hoopR and wehoop, each linking its
// data, with the CC BY 4.0 licence link and the changes note. NEO-907: and the
// hockey sync's, fastRhockey, on the same terms. Every link opens in a new tab
// and is read, never followed (an outside site is never visited); the page passes
// axe in light and dark.
//
// No fixtures and no writes: a public page (R4: `page.goto`, signed out).
import type { Locator } from "@playwright/test";
import { test, expect, expectAccessible } from "../../support/fixtures";

test(
  "About: the player data credit names nflverse and links its data and the Creative Commons Attribution 4.0 licence, and credits CollegeFootballData.com, and hoopR, wehoop and fastRhockey under CC BY 4.0",
  { tag: ["@home"] },
  async ({ page }) => {
    // Signed out: every test starts in a fresh browser context (R4).
    await page.goto("/about");
    await expect(page.getByRole("heading", { level: 1, name: "About Neon Binder", exact: true })).toBeVisible();

    const credit = page.getByRole("heading", { level: 2, name: "Where Our Player Data Comes From", exact: true });
    await expect(credit).toBeVisible();
    // The changes note the licence asks for.
    await expect(
      page.getByText("We check what comes in and shape it to fit Neon Binder, so our records can differ from theirs."),
    ).toBeVisible();

    // NEO-772: CFBD's credit line, its link's sr-only new-tab note included in the text.
    await expect(page.getByText(/^Data provided by /)).toHaveText(
      "Data provided by CollegeFootballData.com (opens in new tab).",
    );

    // NEO-834: the basketball credit, whole: both sources, the licence and the changes note.
    const basketball = page.getByText(/^Some of our basketball player details/);
    await expect(basketball).toHaveText(
      "Some of our basketball player details, like teams and seasons, come from hoopR (opens in new tab) and wehoop (opens in new tab), shared under CC BY 4.0 (opens in new tab). We adjust what comes in to fit Neon Binder, so our records can differ from theirs.",
    );

    // NEO-907: the hockey credit, whole: the source, the licence and the changes note.
    const hockey = page.getByText(/^Some of our hockey player details/);
    await expect(hockey).toHaveText(
      "Some of our hockey player details, like teams and seasons, come from fastRhockey (opens in new tab), shared under CC BY 4.0 (opens in new tab). We adjust what comes in to fit Neon Binder, so our records can differ from theirs.",
    );

    // The outside links, by their whole names (the sr-only new-tab note included). Two
    // paragraphs link the licence by the same words, so each is read in its own.
    const links: { name: string; href: string; within?: Locator }[] = [
      { name: "nflverse (opens in new tab)", href: "https://github.com/nflverse/nflverse-data" },
      {
        name: "Creative Commons Attribution 4.0 license (opens in new tab)",
        href: "https://creativecommons.org/licenses/by/4.0/",
      },
      { name: "CollegeFootballData.com (opens in new tab)", href: "https://collegefootballdata.com" },
      { name: "hoopR (opens in new tab)", href: "https://github.com/sportsdataverse/hoopR-nba-data" },
      { name: "wehoop (opens in new tab)", href: "https://github.com/sportsdataverse/wehoop-wnba-data" },
      {
        name: "CC BY 4.0 (opens in new tab)",
        href: "https://creativecommons.org/licenses/by/4.0/",
        within: basketball,
      },
      {
        name: "fastRhockey (opens in new tab)",
        href: "https://github.com/sportsdataverse/fastRhockey-nhl-data",
        within: hockey,
      },
      { name: "CC BY 4.0 (opens in new tab)", href: "https://creativecommons.org/licenses/by/4.0/", within: hockey },
    ];
    for (const { name, href, within } of links) {
      const link = (within ?? page).getByRole("link", { name, exact: true });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", href);
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }

    // The whole About page passes WCAG 2.2 A/AA, light and dark.
    await expectAccessible(page, { label: "About, with the player data credit" });
  },
);
