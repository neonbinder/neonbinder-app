import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import AboutPage from "./page";

/**
 * NEO-771 / NEO-834 — the public About page credits where player data comes
 * from. hoopR and wehoop share their NBA and WNBA data under CC BY 4.0, which
 * asks for credit, a link to the licence and a word on changes; the ESPN pages
 * the basketball coach pass reads get no credit line.
 */
afterEach(cleanup);

function renderAbout() {
  render(
    <MemoryRouter initialEntries={["/about"]}>
      <AboutPage />
    </MemoryRouter>,
  );
  const heading = screen.getByRole("heading", { level: 2, name: "Where Our Player Data Comes From" });
  return within(heading.closest("section") as HTMLElement);
}

describe("AboutPage player data credit", () => {
  it("credits hoopR and wehoop with their data repos, the CC BY 4.0 licence and a word on changes", () => {
    const section = renderAbout();
    const paragraph = section.getByText(/^Some of our basketball player details/);
    expect(paragraph.textContent).toBe(
      "Some of our basketball player details, like teams and seasons, come from hoopR (opens in new tab) and wehoop (opens in new tab), shared under CC BY 4.0 (opens in new tab). We adjust what comes in to fit Neon Binder, so our records can differ from theirs.",
    );
    const links = [
      ["hoopR (opens in new tab)", "https://github.com/sportsdataverse/hoopR-nba-data"],
      ["wehoop (opens in new tab)", "https://github.com/sportsdataverse/wehoop-wnba-data"],
      ["CC BY 4.0 (opens in new tab)", "https://creativecommons.org/licenses/by/4.0/"],
    ] as const;
    for (const [name, href] of links) {
      const link = within(paragraph).getByRole("link", { name });
      expect(link.getAttribute("href")).toBe(href);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  it("credits fastRhockey with its data repo, the CC BY 4.0 licence and a word on changes (NEO-907), and names the NHL nowhere", () => {
    const section = renderAbout();
    const paragraph = section.getByText(/^Some of our hockey player details/);
    expect(paragraph.textContent).toBe(
      "Some of our hockey player details, like teams and seasons, come from fastRhockey (opens in new tab), shared under CC BY 4.0 (opens in new tab). We adjust what comes in to fit Neon Binder, so our records can differ from theirs.",
    );
    const links = [
      ["fastRhockey (opens in new tab)", "https://github.com/sportsdataverse/fastRhockey-nhl-data"],
      ["CC BY 4.0 (opens in new tab)", "https://creativecommons.org/licenses/by/4.0/"],
    ] as const;
    for (const [name, href] of links) {
      const link = within(paragraph).getByRole("link", { name });
      expect(link.getAttribute("href")).toBe(href);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(document.body.textContent).not.toMatch(/\bNHL\b/);
  });

  it("keeps the nflverse and CollegeFootballData credits, and names ESPN nowhere", () => {
    const section = renderAbout();
    expect(
      section.getByRole("link", { name: "nflverse (opens in new tab)" }).getAttribute("href"),
    ).toBe("https://github.com/nflverse/nflverse-data");
    expect(
      section.getByRole("link", { name: "Creative Commons Attribution 4.0 license (opens in new tab)" }),
    ).toBeTruthy();
    expect(section.getByText(/^Data provided by /).textContent).toBe(
      "Data provided by CollegeFootballData.com (opens in new tab).",
    );
    expect(document.body.textContent).not.toMatch(/ESPN/i);
  });

  it("says the same words once, so the football spec's sentence still matches one element", () => {
    const section = renderAbout();
    expect(
      section.getAllByText(
        "We check what comes in and shape it to fit Neon Binder, so our records can differ from theirs.",
        { exact: false },
      ),
    ).toHaveLength(1);
  });
});
