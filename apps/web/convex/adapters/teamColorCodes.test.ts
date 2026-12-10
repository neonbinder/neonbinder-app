/**
 * NEO-147: unit tests for `convex/adapters/teamColorCodes.ts`.
 *
 * Pure functions plus a mocked global `fetch`, so like `espn.test.ts` this
 * needs no `convex-test` harness and lives beside its adapter.
 *
 * The HTML fixtures are trimmed from real pages fetched on 2026-08-13, with
 * their markup quirks preserved deliberately — the entity apostrophe in the
 * Seibu heading, the raw curly apostrophe and singular "Color" in Chiba
 * Lotte's, the "Primary Logo Colors" wording on UConn's, and the Brewers'
 * five historical sections. Those quirks are the reason the parser keys off
 * heading POSITION rather than heading text, so a fixture that tidied them up
 * would stop testing the thing most likely to break.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { fetchTeamColors, parseCurrentTeamColors } from "./teamColorCodes";

afterEach(() => {
  vi.unstubAllGlobals();
});

function colorblock(hex: string, label = "Color"): string {
  return `<div class="colorblock" style="background-color: ${hex}; color: #000;">${label}<br>Hex COLOR: ${hex};</div>`;
}

function page(inner: string): string {
  return `<html><body><article><div class="entry-content" data-x="1">${inner}</div></article></body></html>`;
}

// ---------------------------------------------------------------------------
// parseCurrentTeamColors — the historical-colors trap
// ---------------------------------------------------------------------------

describe("parseCurrentTeamColors", () => {
  test("takes only the current section when historical eras follow", () => {
    // Trimmed from the real Milwaukee Brewers page: 11 colorblocks across five
    // sections. Everything after the first heading boundary is a different era.
    const html = page(
      `<h2>Milwaukee Brewers Primary Colors</h2>
       ${colorblock("#ffc52f", "Yellow")}
       ${colorblock("#12284b", "Navy Blue")}
       <h3>Milwaukee Brewers Primary Logo Colors (2018 &#8211; 2019)</h3>
       ${colorblock("#0a2351")}${colorblock("#b6922e")}
       <h3>Milwaukee Brewers Alternate Colors</h3>
       ${colorblock("#0a2351")}${colorblock("#fed141")}
       <h3>Milwaukee Brewers Primary Logo Colors (2000 &#8211; 2017)</h3>
       ${colorblock("#13294b")}${colorblock("#85714d")}${colorblock("#7c2529")}
       <h3>Milwaukee Brewers Retro Logo Colors</h3>
       ${colorblock("#0046ae")}${colorblock("#ffd451")}`,
    );

    const result = parseCurrentTeamColors(html);

    expect(result).not.toBeNull();
    expect(result!.primary).toBe("#ffc52f");
    expect(result!.secondary).toBe("#12284b");
    // The retro palette must not leak in — labelling a binder in 1990s colors
    // is the specific failure this boundary rule exists to prevent.
    expect(result!.all).toEqual(["#ffc52f", "#12284b"]);
    expect(result!.all).not.toContain("#0046ae");
  });

  test("reads a heading carrying an HTML-entity apostrophe", () => {
    const html = page(
      `<h2>Saitama Seibu Lions&#8217; Primary Colors</h2>
       ${colorblock("#AB0008")}${colorblock("#01214B")}${colorblock("#FFFFFF")}
       <h2>Saitama Seibu Lions Pantone Color Codes</h2>`,
    );

    const result = parseCurrentTeamColors(html);

    expect(result!.heading).toBe("Saitama Seibu Lions' Primary Colors");
    // Hex is normalized to lowercase so stored values compare cleanly.
    expect(result!.all).toEqual(["#ab0008", "#01214b", "#ffffff"]);
  });

  test("keeps near-white out of the two stored slots but not out of `all`", () => {
    // Chiba Lotte Marines leads with silver then pure white. Storing
    // white-on-silver would print as a blank label.
    const html = page(
      `<h2>Chiba Lotte Marines’ Primary Color</h2>
       ${colorblock("#E5E1E6")}${colorblock("#FFFFFF")}${colorblock("#101820")}
       <h2>Chiba Lotte Marines Pantone Color Codes</h2>`,
    );

    const result = parseCurrentTeamColors(html);

    expect(result!.primary).toBe("#e5e1e6");
    expect(result!.secondary).toBe("#101820");
    expect(result!.all).toContain("#ffffff");
  });

  test("falls back to raw order when every color is near-white", () => {
    const html = page(
      `<h2>Blank Team Primary Colors</h2>${colorblock("#ffffff")}${colorblock("#fefefe")}`,
    );

    const result = parseCurrentTeamColors(html);

    expect(result!.primary).toBe("#ffffff");
    expect(result!.secondary).toBe("#fefefe");
  });

  test("expands three-digit hex", () => {
    const html = page(`<h2>Short Hex Colors</h2>${colorblock("#0a3")}`);
    expect(parseCurrentTeamColors(html)!.primary).toBe("#00aa33");
  });

  test("dedupes a color repeated within the current section", () => {
    const html = page(
      `<h2>Dupe Team Primary Colors</h2>${colorblock("#123456")}${colorblock("#123456")}`,
    );
    expect(parseCurrentTeamColors(html)!.all).toEqual(["#123456"]);
  });

  test("returns null when the first heading does not name colors", () => {
    // Page shape changed — a silent wrong answer is worse than none.
    const html = page(`<h2>Team Roster</h2>${colorblock("#123456")}`);
    expect(parseCurrentTeamColors(html)).toBeNull();
  });

  test("returns null when the section has no colorblocks", () => {
    const html = page(`<h2>Team Primary Colors</h2><p>Coming soon.</p><h2>Next</h2>`);
    expect(parseCurrentTeamColors(html)).toBeNull();
  });

  test("ignores colorblocks appearing before any heading", () => {
    const html = page(
      `${colorblock("#aaaaaa")}<h2>Team Primary Colors</h2>${colorblock("#bbbbbb")}<h2>Next</h2>`,
    );
    expect(parseCurrentTeamColors(html)!.all).toEqual(["#bbbbbb"]);
  });
});

// ---------------------------------------------------------------------------
// fetchTeamColors
// ---------------------------------------------------------------------------

describe("fetchTeamColors", () => {
  test("returns null on a non-OK response instead of throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 500, text: async () => "" } as unknown as Response)),
    );
    await expect(
      fetchTeamColors("https://teamcolorcodes.com/gone-color-codes/"),
    ).resolves.toBeNull();
  });

  test("parses a fetched page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () =>
          page(`<h2>Team Primary Colors</h2>${colorblock("#ab0008")}<h2>Next</h2>`),
      } as unknown as Response)),
    );

    const result = await fetchTeamColors(
      "https://teamcolorcodes.com/team-color-codes/",
    );

    expect(result!.primary).toBe("#ab0008");
  });

  test("identifies itself with a contactable User-Agent", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => page("<h2>Team Primary Colors</h2>"),
    } as unknown as Response));
    vi.stubGlobal("fetch", fetchMock);

    await fetchTeamColors("https://teamcolorcodes.com/team-color-codes/");

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)["User-Agent"]).toContain(
      "neonbinder.io",
    );
  });

  test("never issues a request off the source host", async () => {
    // A Convex action's fetch runs inside our backend's network, so a URL that
    // reached here unchecked would be an SSRF primitive — cloud metadata,
    // private ranges, anything else reachable from Convex egress.
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => page("<h2>Team Primary Colors</h2>"),
    } as unknown as Response));
    vi.stubGlobal("fetch", fetchMock);

    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost:8080/",
      "https://teamcolorcodes.com.evil.test/x-colors/",
      "http://teamcolorcodes.com/x-colors/",
      "not a url",
    ]) {
      await expect(fetchTeamColors(url)).resolves.toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("discards a response that redirected off the source host", async () => {
    // Redirects are followed on purpose, so the landing
    // host has to be checked as well as the requested one.
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      url: "https://evil.test/x-colors/",
      text: async () =>
        page(`<h2>Team Primary Colors</h2>${colorblock("#ab0008")}<h2>Next</h2>`),
    } as unknown as Response));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchTeamColors("https://teamcolorcodes.com/x-colors/"),
    ).resolves.toBeNull();
  });
});
