import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { exchangeMachineToken } from "./machineAuth";
import {
  mcpMethodNotAllowed,
  mcpPost,
  mcpResourceMetadata,
} from "./mcp/server";
import { servicePausedPlatforms } from "./marketplacePause";
import { serveCopyPhoto } from "./copyPhotos";
import { serveCatalogPhoto } from "./catalogPhotos";
import { handleEasypostWebhook } from "./shipmentTracking";
import { handleMyslabsWebhook } from "./myslabsWebhook";
import { ebayDeletionChallenge, ebayDeletionNotice } from "./ebayConnect";
import { ebayOrderNoticeChallenge, ebayOrderNotice } from "./ebayOrderNotices";

const http = httpRouter();

// ─── Machine auth (NEO-172) ──────────────────────────────────────────────────
// A headless client presents its Clerk API key and gets back a genuine Clerk
// session JWT minted from the `convex` template — so `ctx.auth` validation,
// `getCurrentUserId`, and every ownership check built on them are completely
// unchanged, and `identity.subject` is the real user.
//
// Imported as a plain ES module rather than reached through the generated `api`
// object, because `httpRouter` takes the action itself. Keeping the
// implementation out of this file matters: it is ~3 upstream calls with a
// careful error-shape contract, and this file is a route table.
http.route({
  path: "/machine/token",
  method: "POST",
  handler: exchangeMachineToken,
});

// ─── MCP server (NEO-928) ────────────────────────────────────────────────────
// A remote Model Context Protocol server for LLM clients. `POST /mcp` is
// stateless Streamable HTTP (JSON only); GET and DELETE answer 405. The caller
// presents a Clerk API key or a Clerk OAuth access token whose `aud` is this
// endpoint's URL, and every tool runs a public Convex function as that user, so
// `requireAdmin` still decides. The two well-known routes are the RFC 9728
// resource metadata clients read after a 401 to find Clerk as the sign-in
// server. All of it lives in `convex/mcp/`; this file stays a route table.
http.route({ path: "/mcp", method: "POST", handler: mcpPost });
http.route({ path: "/mcp", method: "GET", handler: mcpMethodNotAllowed });
http.route({ path: "/mcp", method: "DELETE", handler: mcpMethodNotAllowed });
http.route({
  path: "/.well-known/oauth-protected-resource",
  method: "GET",
  handler: mcpResourceMetadata,
});
http.route({
  path: "/.well-known/oauth-protected-resource/mcp",
  method: "GET",
  handler: mcpResourceMetadata,
});

// ─── EasyPost tracker webhooks (NEO-121) ─────────────────────────────────────
// `POST /webhooks/easypost/<urlToken>` — USPS scan events for ONE seller.
//
// WHY THE TOKEN IS IN THE PATH AND THE SECRET IS PER SELLER: under NEO-120
// every seller has their own EasyPost account, so there is no single account
// whose events we could authenticate with one platform secret. Convex mints a
// random 32-byte URL token and a separate random 32-byte HMAC secret per
// seller; the token selects the row, and that row's secret verifies the body.
// So there is no shared secret to keep in sync across dev / preview / prod
// (NEO-178's recurring trap), and one seller's secret forges nothing for
// another. The token is a BEARER CREDENTIAL — it must never be logged, and it
// appears in no public validator (see convex/shipmentTracking.ts).
//
// `pathPrefix` rather than `path` because the token is part of the URL. Note
// that a prefix route also matches an EMPTY final segment, which is why the
// handler checks the token's charset and length BEFORE any database read.
//
// The handler is imported as a plain ES module (like `exchangeMachineToken`
// above) so this file stays a route table: the verification order in that
// handler is the security design and belongs next to the feature.
http.route({
  pathPrefix: "/webhooks/easypost/",
  method: "POST",
  handler: handleEasypostWebhook,
});

// NEO-1150 — a request on a webhook link with any method but POST (a seller
// opening it in a browser) matched no route, so Convex logged the real path,
// token and all. A match is logged as the route instead. It reads and logs
// nothing.
const webhookMethodNotAllowed = httpAction(
  async () => new Response(null, { status: 405, headers: { Allow: "POST" } }),
);
for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
  http.route({ pathPrefix: "/webhooks/easypost/", method, handler: webhookMethodNotAllowed });
  http.route({ pathPrefix: "/webhooks/myslabs/", method, handler: webhookMethodNotAllowed });
}

// ─── MySlabs sale webhook (NEO-749) ──────────────────────────────────────────
// `POST /webhooks/myslabs/<43-char token>` — one seller's sale events. The
// post is unsigned and never retried, so it is only a HINT: the handler checks
// the token's shape before any read, reads only the event type and the slab
// id, never stores or logs the body (it holds the buyer's details), and
// schedules a re-read of the slab from MySlabs. See convex/myslabsWebhook.ts.
http.route({
  pathPrefix: "/webhooks/myslabs/",
  method: "POST",
  handler: handleMyslabsWebhook,
});

// ─── Marketplace pause, read by the browser service (NEO-355) ────────────────
// `GET /internal/marketplace-pause` → `{"paused": [...site keys]}` — the
// browser service asks before a scheduled login canary, so the one Convex
// switch (NEONBINDER_PAUSED_PLATFORMS) pauses the canary as well.
//
// WHY IDENTITY, NOT A SHARED SECRET: the caller presents a Google id token
// minted for its own runtime service account, and the handler checks issuer,
// audience (this deployment's site URL) and an allowlist of emails. That is
// the reverse of the Cloud Run IAM boundary Convex already relies on, and it
// leaves nothing to rotate or keep in step across deployments — NEO-20 removed
// the last shared key between the two sides and this must not bring one back.
//
// GET because it is a read with no side effects; every answer carries
// `cache-control: no-store` since the pause can flip at any moment. The
// handler lives beside the switch it reads (like the routes above), so this
// file stays a route table and `marketplacePause.ts` stays the only reader of
// the variable.
http.route({
  path: "/internal/marketplace-pause",
  method: "GET",
  handler: servicePausedPlatforms,
});

// ─── Copy photos (NEO-377) ───────────────────────────────────────────────────
// `GET /copy-photo/<token>/<image|thumb>` → 302 to a short-lived signed URL on
// Cloudflare R2, where the bytes live (R2 egress is free; Convex serves only
// the redirect). The random token is the bearer and the URL is stable, so
// queries can return it and Convex's cache never holds an expiring signature.
// `pathPrefix` because the token is in the path; the handler checks its shape
// before any read, and serves live photos only.
http.route({
  pathPrefix: "/copy-photo/",
  method: "GET",
  handler: serveCopyPhoto,
});

// ─── Catalog stock photos (NEO-381) ──────────────────────────────────────────
// `GET /catalog-photo/<token>/<image|thumb>` → 302 to a short-lived signed R2
// URL, as for copy photos. Serves a live stock photo, or a suggestion waiting
// on the crew's review (its token goes only to its submitter and admins).
http.route({
  pathPrefix: "/catalog-photo/",
  method: "GET",
  handler: serveCatalogPhoto,
});

// ─── eBay Marketplace Account Deletion (NEO-415) ─────────────────────────────
// eBay requires every app that stores eBay user data to take these notices:
// GET answers the endpoint-validation challenge, POST acknowledges a deleted
// eBay account and schedules NB's eBay-side cleanup for that seller. Both
// handlers live in `ebayConnect.ts` beside the connection they undo; the
// POST's limits (no signature check yet, the id-plus-username match) are
// documented there.
http.route({
  path: "/webhooks/ebay/account-deletion",
  method: "GET",
  handler: ebayDeletionChallenge,
});
http.route({
  path: "/webhooks/ebay/account-deletion",
  method: "POST",
  handler: ebayDeletionNotice,
});

// ─── eBay order notices (NEO-1118) ───────────────────────────────────────────
// `ORDER_CONFIRMATION`, its own destination and token, apart from the route
// above. GET answers the challenge; a POST that verifies only asks for that
// seller's sales poll to run now. See `ebayOrderNotices.ts`.
http.route({
  path: "/webhooks/ebay/order-confirmation",
  method: "GET",
  handler: ebayOrderNoticeChallenge,
});
http.route({
  path: "/webhooks/ebay/order-confirmation",
  method: "POST",
  handler: ebayOrderNotice,
});

export default http;
