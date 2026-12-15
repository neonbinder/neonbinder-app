/**
 * NEO-829 — the public profile and Up for Trade open binders whose light rules
 * and card overlay read <html data-theme>, so both routes must be dark from the
 * first paint. main.tsx mounts the app on import and has no seam to render, so
 * this pins the route table's source: ForceDark is the outermost element, so it
 * claims dark before the lazy chunk behind Deferred has loaded.
 * (ForceDark's own behaviour is covered in theme/ThemeProvider.test.tsx.)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(path.resolve(__dirname, "main.tsx"), "utf8");
const routeElement = (routePath: string) => {
  const line = source.split("\n").find((l) => l.includes(`<Route path="${routePath}"`));
  return /element=\{(.*)\} \/>/.exec(line ?? "")?.[1];
};

describe("public profile routes are dark from the first paint (NEO-829)", () => {
  it.each(["/u/:username", "/u/:username/up-for-trade"])("%s wraps its page in ForceDark, outside Deferred", (route) => {
    const el = routeElement(route);
    expect(el).toBeDefined();
    expect(el!.startsWith("<ForceDark>")).toBe(true);
    expect(el!.indexOf("<ForceDark>")).toBeLessThan(el!.indexOf("<Deferred"));
  });

  it("control: a route that is not forced dark does not wear it", () => {
    expect(routeElement("/u/:username/sale")).toBeDefined();
    expect(routeElement("/u/:username/sale")).not.toContain("ForceDark");
  });
});
