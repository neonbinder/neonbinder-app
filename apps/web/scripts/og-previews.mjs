#!/usr/bin/env node
/**
 * NEO-764 — a share preview for each kind of link, with no function behind it.
 *
 * A chat app or a social feed that unfurls a link reads the raw HTML, and the
 * app is a SPA with one `index.html`. So a build writes copies of the built
 * `dist/index.html`, each with its own Open Graph / Twitter tags (the page's
 * `<title>` is left as built), and `vercel.json` rewrites a kind of link to its copy ahead of the SPA
 * catch-all. The browser boots the same app from either. The copies are made
 * FROM `dist/index.html` after the build, so they can never drift from it
 * (the hashed asset names, the theme script and the `x-convex-url` meta that
 * CI reads all come along).
 *
 * A kind of link has one preview, never a per-link one: nothing here reads a
 * collector, a binder or a tracking code.
 *
 * Run as a build step: `npm run build` ends with `node scripts/og-previews.mjs`.
 * Keep `vercel.json`'s rewrites in step with `PREVIEWS`: each copy's route there.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const IMAGE_WIDTH = 1200;
export const IMAGE_HEIGHT = 630;

/**
 * `file` is where the copy lands in `dist` (null: `dist/index.html` itself,
 * which is every link no other kind claims). `image` is a path under `public/`.
 */
export const PREVIEWS = [
  {
    id: "default",
    file: null,
    title: "Neon Binder",
    description: "Your card collection, totally organized: checklists, binders, selling and shipping.",
    image: "/og/binder.png",
  },
  {
    // /track/*
    id: "track",
    file: "og/track.html",
    // The tracking code is in this URL: this copy sends no Referer at all (security condition).
    referrer: "no-referrer",
    title: "Track your envelope · Neon Binder",
    description: "Follow every USPS scan from the seller's mailbox to yours.",
    image: "/og/label.png",
  },
  {
    // /u/*/binders/*
    id: "binder",
    file: "og/binder.html",
    title: "A binder on Neon Binder",
    description: "Flip through this collector's binder.",
    image: "/og/binder.png",
  },
  {
    // /u/*/boxes/* (NEO-804): a box a collector switched public.
    id: "box",
    file: "og/box.html",
    title: "A box on Neon Binder",
    description: "Dig through this collector's box.",
    image: "/og/binder.png",
  },
];

/** Text between tags: `&`, `<` and `>` would read as markup. */
export function escapeText(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A double-quoted attribute value. */
export function escapeAttr(value) {
  return escapeText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * The origin og:image is served from, so the URL is absolute (a scraper will
 * not resolve a relative one). `OG_ORIGIN` wins. On a Vercel build, production
 * uses the production domain (the staged deployment's own URL is not what
 * people share, and it sits behind deployment protection), and a preview its
 * own deployment's host. Anywhere else (a local build) there is no origin to
 * know, and the image stays a root-relative path.
 */
export function resolveOrigin(env = process.env) {
  const bare = (host) => (host ? `https://${String(host).replace(/^https?:\/\//, "").replace(/\/+$/, "")}` : "");
  if (env.OG_ORIGIN) return bare(env.OG_ORIGIN);
  if (env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL) return bare(env.VERCEL_PROJECT_PRODUCTION_URL);
  if (env.VERCEL_URL) return bare(env.VERCEL_URL);
  return "";
}

/** Every tag a preview owns, as the block written after `<title>`. */
export function previewTags(preview, origin = "") {
  const image = `${origin}${preview.image}`;
  return [
    `<meta property="og:title" content="${escapeAttr(preview.title)}" />`,
    `<meta property="og:description" content="${escapeAttr(preview.description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:image" content="${escapeAttr(image)}" />`,
    `<meta property="og:image:width" content="${IMAGE_WIDTH}" />`,
    `<meta property="og:image:height" content="${IMAGE_HEIGHT}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
  ].join("\n    ");
}

const REFERRER_META = /[ \t]*<meta\s+name="referrer"[^>]*>[ \t]*\r?\n?/gi;

const TITLE = /<title>[\s\S]*?<\/title>/i;
/** A preview tag already in the page, so applying twice never doubles one. */
const PREVIEW_META = /[ \t]*<meta\s+(?:property="og:[^"]*"|name="twitter:[^"]*")[^>]*>[ \t]*\r?\n?/gi;

/**
 * `html` (the built index.html) with `preview`'s tags. The `<title>` is kept
 * as built; `preview.title` is the og:title only. Everything else, byte for
 * byte, is left alone. Throws when the page has no `<title>`, the one anchor
 * the tags hang from.
 */
export function applyPreview(html, preview, origin = "") {
  if (!TITLE.test(html)) throw new Error("index.html has no <title> to put the preview tags after");
  let bare = html.replace(PREVIEW_META, "");
  // A preview may state its own referrer policy, replacing the page's.
  if (preview.referrer) {
    if (!REFERRER_META.test(bare)) throw new Error("index.html has no referrer <meta> to replace");
    REFERRER_META.lastIndex = 0;
    bare = bare.replace(REFERRER_META, (m) => m.replace(/content="[^"]*"/, `content="${escapeAttr(preview.referrer)}"`));
  }
  // A function replacement: a `$` in the copy is never read as a group.
  return bare.replace(TITLE, (title) => `${title}\n    ${previewTags(preview, origin)}`);
}

/**
 * Writes the default's tags into `dist/index.html` and a copy per other kind.
 * Returns what it wrote, for the log and the tests.
 */
export function writePreviews(distDir, origin = "") {
  const indexPath = path.join(distDir, "index.html");
  const base = fs.readFileSync(indexPath, "utf8");
  const written = [];
  for (const preview of PREVIEWS) {
    // A preview whose picture 404s unfurls as a bare link: fail the build instead.
    if (!fs.existsSync(path.join(distDir, preview.image))) {
      throw new Error(`${preview.image} (the ${preview.id} preview's image) is not in ${distDir}; it lives in public/`);
    }
    const target = preview.file ? path.join(distDir, preview.file) : indexPath;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, applyPreview(base, preview, origin));
    written.push(preview.file ?? "index.html");
  }
  return written;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const distDir = path.join(appDir, "dist");
  const origin = resolveOrigin();
  const written = writePreviews(distDir, origin);
  console.log(`og-previews: wrote ${written.join(", ")} (image origin: ${origin || "none, root-relative"})`);
}
