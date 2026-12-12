// R1 (NEO-764): a link pasted into a chat or a feed unfurls with a preview for
// its kind (the home page, a buyer's tracking link, a public binder, a public
// box: NEO-804), and a tracking link's page is kept out of search and sends no
// Referer.
//
// Request-level only: an unfurler reads the raw HTML and the headers, never
// runs the app, so no page boots here. The previews are written by the build's
// post-step (scripts/og-previews.mjs) and routed and headed by vercel.json, so
// this proves the DEPLOYED Vercel preview, which is what baseURL reaches in CI
// (playwright.config.ts: localhost:3000 is the bypass proxy to the preview).
// A local run against Vite dev has neither the post-step nor vercel.json and
// goes red on the first og:title: expected, and said so in that assert's
// message. CI is the proof for this spec.
//
// Not asserted: "/" carries no X-Robots-Tag. Vercel itself adds
// `X-Robots-Tag: noindex` to every preview deployment (its Environments docs,
// "Are Vercel preview deployments indexed"), so that negative would be red on
// every preview and true only in production. Referrer-Policy, which Vercel
// does not add, is the header that proves vercel.json's /track rule applies to
// /track and nowhere else.
import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../../support/fixtures";

/** Undo the escaping og-previews.mjs applies to attribute values. */
const unescape = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The `content` of `<meta {attr}="{key}" content="...">`, or undefined when the page has none. */
function meta(html: string, attr: "property" | "name", key: string): string | undefined {
  const re = new RegExp(`<meta\\s+${attr}="${key.replace(/[.:]/g, "\\$&")}"\\s+content="([^"]*)"`, "i");
  const found = re.exec(html);
  return found ? unescape(found[1]) : undefined;
}

interface Preview {
  title: string;
  description?: string;
  image: "/og/binder.png" | "/og/label.png";
}

/** One link's HTML: status, the page title the app keeps, and its preview tags. Returns the response for header checks. */
async function expectPreview(request: APIRequestContext, path: string, want: Preview) {
  const res = await request.get(path);
  expect(res.status(), `${path} status`).toBe(200);
  expect(res.headers()["content-type"], `${path} content-type`).toMatch(/^text\/html/);
  const html = await res.text();
  expect(
    meta(html, "property", "og:title"),
    `og:title on ${path} (written only by a Vercel build: scripts/og-previews.mjs + vercel.json; Vite dev serves none)`,
  ).toBe(want.title);
  if (want.description) expect(meta(html, "property", "og:description"), `og:description on ${path}`).toBe(want.description);
  const image = meta(html, "property", "og:image");
  expect(image, `og:image on ${path}`).toMatch(new RegExp(`${want.image.replace(/[./]/g, "\\$&")}$`));
  expect(meta(html, "property", "og:image:width"), `og:image:width on ${path}`).toBe("1200");
  expect(meta(html, "property", "og:image:height"), `og:image:height on ${path}`).toBe("630");
  expect(meta(html, "name", "twitter:card"), `twitter:card on ${path}`).toBe("summary_large_image");
  // The browser tab still reads as the app: the preview title is og:title only.
  expect(html, `<title> on ${path}`).toContain("<title>Neon Binder</title>");
  return { res, html, image: image! };
}

test(
  "Share previews: each kind of link unfurls with its own title and picture, and a tracking link is noindex and sends no referrer",
  { tag: ["@home"] },
  async ({ request, env }) => {
    const images = new Set<string>();

    // --- Home: the default preview -------------------------------------------------
    const home = await expectPreview(request, "/", { title: "Neon Binder", image: "/og/binder.png" });
    images.add(home.image);
    expect(home.res.headers()["referrer-policy"], "the /track header rule stays on /track").toBeUndefined();
    expect(meta(home.html, "name", "referrer"), "/ keeps the app's own referrer policy").toBe(
      "strict-origin-when-cross-origin",
    );

    // --- A buyer's tracking link, well-formed and malformed ------------------------
    // A token of the right shape that no label holds; nothing reads it but the router.
    const token = `${env.ATTEMPT_TOKEN}${"0".repeat(22)}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 22);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    for (const [path, secret] of [
      [`/track/${token}`, token],
      ["/track/x", "/track/x"],
    ]) {
      const track = await expectPreview(request, path, {
        title: "Track your envelope · Neon Binder",
        description: "Follow every USPS scan from the seller's mailbox to yours.",
        image: "/og/label.png",
      });
      images.add(track.image);
      expect(meta(track.html, "name", "referrer"), `referrer <meta> on ${path}`).toBe("no-referrer");
      const headers = track.res.headers();
      expect(headers["x-robots-tag"], `x-robots-tag on ${path}`).toMatch(/\bnoindex\b/);
      expect(headers["referrer-policy"], `referrer-policy on ${path}`).toBe("no-referrer");
      // One preview per kind of link: the bearer token never reaches the HTML.
      expect(track.html, `the token of ${path} in its own HTML`).not.toContain(secret);
    }

    // --- A public binder -----------------------------------------------------------
    const binder = await expectPreview(request, "/u/x/binders/y", {
      title: "A binder on Neon Binder",
      image: "/og/binder.png",
    });
    images.add(binder.image);

    // --- A public box (NEO-804): its own preview, not the binder's -----------------
    const box = await expectPreview(request, "/u/x/boxes/y", {
      title: "A box on Neon Binder",
      description: "Dig through this collector's box.",
      image: "/og/binder.png",
    });
    images.add(box.image);

    // --- Every picture a preview names is served -------------------------------------
    // Fetched by path through baseURL: on a protected preview only the bypass proxy
    // reaches the deployment, whatever origin the tag names.
    for (const image of images) {
      const res = await request.get(new URL(image, "http://origin.invalid").pathname);
      expect(res.status(), `${image} status`).toBe(200);
      expect(res.headers()["content-type"], `${image} content-type`).toBe("image/png");
    }
  },
);
