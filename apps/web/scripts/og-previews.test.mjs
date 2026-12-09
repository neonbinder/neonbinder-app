/** NEO-764 — the post-build share-preview step: each copy's tags, escaping, and the default left otherwise alone. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { PREVIEWS, applyPreview, escapeAttr, resolveOrigin, writePreviews } from "./og-previews.mjs";

const INDEX = `<!DOCTYPE html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="referrer" content="strict-origin-when-cross-origin" />
    <meta name="x-convex-url" content="https://example.convex.cloud" />
    <title>Neon Binder</title>
    <link rel="icon" href="/favicon.ico" />
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const dist = (withImages = true) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neo-og-previews-test-"));
  made.push(dir);
  fs.writeFileSync(path.join(dir, "index.html"), INDEX);
  if (withImages) {
    fs.mkdirSync(path.join(dir, "og"));
    for (const name of ["binder.png", "label.png"]) fs.writeFileSync(path.join(dir, "og", name), "png");
  }
  return dir;
};

const preview = (id) => PREVIEWS.find((p) => p.id === id);
const meta = (html, key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1];
const titleOf = (html) => html.match(/<title>([^<]*)<\/title>/)?.[1];

test("each kind of link has its own title, description, image and card, once", () => {
  const origin = "https://app.example";
  const expected = {
    default: ["Neon Binder", "Your card collection, totally organized: checklists, binders, selling and shipping.", "/og/binder.png"],
    track: ["Free card mail tracking, from Neon Binder", "Follow this envelope&#39;s USPS scans. Sellers ship with Neon Binder.", "/og/label.png"],
    binder: ["A binder on Neon Binder", "Flip through this collector&#39;s binder.", "/og/binder.png"],
  };
  for (const [id, [title, description, image]] of Object.entries(expected)) {
    const html = applyPreview(INDEX, preview(id), origin);
    expect(titleOf(html)).toBe(title);
    expect(meta(html, "og:title")).toBe(title);
    expect(meta(html, "og:description")).toBe(description);
    expect(meta(html, "og:image")).toBe(`${origin}${image}`);
    expect(meta(html, "og:image:width")).toBe("1200");
    expect(meta(html, "og:image:height")).toBe("630");
    expect(meta(html, "og:type")).toBe("website");
    expect(meta(html, "twitter:card")).toBe("summary_large_image");
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html.match(/og:title/g)).toHaveLength(1);
  }
});

test("a copy is index.html plus its tags: everything else is byte for byte", () => {
  for (const p of PREVIEWS) {
    const html = applyPreview(INDEX, p, "https://app.example");
    // The one allowed extra difference: the track copy's referrer policy.
    const expectedReferrer = p.id === "track" ? "no-referrer" : "strict-origin-when-cross-origin";
    expect(html.match(/<meta name="referrer" content="([^"]*)"/g)).toEqual([`<meta name="referrer" content="${expectedReferrer}"`]);
    const stripped = html
      .replace(/(<meta name="referrer" content=")[^"]*"/, '$1strict-origin-when-cross-origin"')
      .replace(/<title>[^<]*<\/title>\n {4}(?:<meta [^\n]*\/>\n {4}){6}<meta [^\n]*\/>/, "<title>Neon Binder</title>");
    expect(stripped).toBe(INDEX);
  }
});

test("the default keeps index.html's own title", () => {
  expect(titleOf(applyPreview(INDEX, preview("default")))).toBe("Neon Binder");
});

test("copy is escaped, in the title and in every attribute", () => {
  const nasty = { id: "x", file: null, title: `A & B <i>"quoted"</i>`, description: `it's "a" <b> & more $& $1`, image: '/og/a"b.png' };
  const html = applyPreview(INDEX, nasty, "https://app.example");
  expect(titleOf(html)).toBe('A &amp; B &lt;i&gt;"quoted"&lt;/i&gt;');
  expect(meta(html, "og:title")).toBe("A &amp; B &lt;i&gt;&quot;quoted&quot;&lt;/i&gt;");
  expect(meta(html, "og:description")).toBe("it&#39;s &quot;a&quot; &lt;b&gt; &amp; more $&amp; $1");
  expect(meta(html, "og:image")).toBe("https://app.example/og/a&quot;b.png");
  expect(html).not.toContain("<i>");
  expect(escapeAttr(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
});

test("applying twice gives the same page", () => {
  const once = applyPreview(INDEX, preview("track"), "https://app.example");
  expect(applyPreview(once, preview("track"), "https://app.example")).toBe(once);
});

test("a page with no title is refused", () => {
  expect(() => applyPreview("<html><head></head></html>", preview("track"))).toThrow(/no <title>/);
});

test("the build step writes the default in place and a copy per other kind", () => {
  const dir = dist();
  expect(writePreviews(dir, "https://app.example")).toEqual(["index.html", "og/track.html", "og/binder.html"]);
  const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
  expect(titleOf(read("index.html"))).toBe("Neon Binder");
  expect(meta(read("index.html"), "og:image")).toBe("https://app.example/og/binder.png");
  expect(titleOf(read("og/track.html"))).toBe("Free card mail tracking, from Neon Binder");
  expect(meta(read("og/track.html"), "og:image")).toBe("https://app.example/og/label.png");
  expect(titleOf(read("og/binder.html"))).toBe("A binder on Neon Binder");
  // The copies carry the page's own scripts and meta (CI reads x-convex-url from it).
  for (const file of ["og/track.html", "og/binder.html"]) {
    expect(read(file)).toContain('src="/assets/index-abc123.js"');
    expect(read(file)).toContain('<meta name="x-convex-url" content="https://example.convex.cloud" />');
  }
});

test("a preview whose image is not in dist fails the build", () => {
  expect(() => writePreviews(dist(false), "https://app.example")).toThrow(/\/og\/binder\.png/);
});

test("the image origin: an override, the production domain, the preview's host, else none", () => {
  expect(resolveOrigin({ OG_ORIGIN: "https://x.example/" })).toBe("https://x.example");
  expect(resolveOrigin({ VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "neon.example", VERCEL_URL: "abc.vercel.app" })).toBe("https://neon.example");
  expect(resolveOrigin({ VERCEL_ENV: "preview", VERCEL_PROJECT_PRODUCTION_URL: "neon.example", VERCEL_URL: "abc.vercel.app" })).toBe("https://abc.vercel.app");
  expect(resolveOrigin({})).toBe("");
  expect(applyPreview(INDEX, preview("track"), resolveOrigin({}))).toContain('content="/og/label.png"');
});
