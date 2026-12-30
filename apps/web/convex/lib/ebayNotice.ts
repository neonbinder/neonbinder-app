/**
 * What NB's two eBay push endpoints share: Marketplace Account Deletion
 * (`ebayConnect.ts`, NEO-415) and order notices (`ebayOrderNotices.ts`,
 * NEO-1118). Each has its own route and verification token; what is common is
 * eBay's endpoint challenge, how much of a POST NB reads, and which
 * signature header is worth verifying.
 *
 * The order route also takes eBay's shipped notices (NEO-1124): same
 * destination, token and limits.
 *
 * Also here: the order notices' wiring, read from Convex env on every call.
 *   EBAY_ORDER_NOTICE_VERIFICATION_TOKEN  the token the destination was made with
 *   EBAY_ORDER_NOTICE_DESTINATION_ID      eBay's id for that destination; unset
 *                                         means nothing subscribes
 * In fake mode both are the constants below, whatever env holds.
 *
 * Safe to import from any runtime.
 */
import { ebayConfig } from "./ebayEnv";

export const EBAY_NOTICE_JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };
/** What NB reads of a notice at all. */
export const MAX_NOTICE_BYTES = 64 * 1024;
/**
 * Account deletion: below what the verifier takes (`services/browser`, its
 * JSON body limit); a real deletion notice is well under 1 KB.
 */
export const MAX_VERIFIABLE_NOTICE_CHARS = 4096;
/**
 * Order notices (NEO-1118): the size of the whole JSON request NB sends the
 * verifier, under its 10 KB limit. An order notice grows with each card in
 * the order (about 110 characters a card), so the deletion cap would refuse a
 * real order of about thirty.
 */
export const MAX_ORDER_VERIFY_REQUEST_BYTES = 9_500;
/** The longest notice the verifier reads; it calls a longer one invalid (`services/browser`, `MAX_NOTIFICATION_BODY_LENGTH`). */
export const MAX_ORDER_NOTICE_CHARS = 8_192;
export const MAX_SIGNATURE_HEADER_CHARS = 4096;

/** The deployment's site URL plus `route`, or null without a site URL. */
export function ebaySiteEndpointUrl(route: string): string | null {
  const site = process.env.CONVEX_SITE_URL?.trim();
  return site ? `${site.replace(/\/+$/, "")}${route}` : null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * eBay's endpoint-validation challenge:
 * `GET ?challenge_code=…` → 200 `{"challengeResponse": hex(sha256(challengeCode + verificationToken + endpoint))}`.
 * 503 without a token or an endpoint URL, 400 without a usable challenge code.
 */
export async function answerEbayChallenge(
  req: Request,
  token: string | null | undefined,
  endpoint: string | null,
): Promise<Response> {
  if (!token || !endpoint) {
    return new Response(JSON.stringify({ error: "not_configured" }), { status: 503, headers: EBAY_NOTICE_JSON_HEADERS });
  }
  const challengeCode = new URL(req.url).searchParams.get("challenge_code") ?? "";
  if (challengeCode.length === 0 || challengeCode.length > 512) {
    return new Response(JSON.stringify({ error: "bad_request" }), { status: 400, headers: EBAY_NOTICE_JSON_HEADERS });
  }
  const challengeResponse = await sha256Hex(challengeCode + token + endpoint);
  return new Response(JSON.stringify({ challengeResponse }), { status: 200, headers: EBAY_NOTICE_JSON_HEADERS });
}

/** A notice's raw text, or null when it is over `MAX_NOTICE_BYTES` (declared or read). */
export async function readEbayNoticeBody(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_NOTICE_BYTES) return null;
  const raw = await req.text().catch(() => "");
  return raw.length > MAX_NOTICE_BYTES ? null : raw;
}

/** The `X-EBAY-SIGNATURE` header, or null when it is missing or oversized (refuse 412). */
export function ebaySignatureHeader(req: Request): string | null {
  const signatureHeader = req.headers.get("x-ebay-signature") ?? "";
  return signatureHeader.length === 0 || signatureHeader.length > MAX_SIGNATURE_HEADER_CHARS ? null : signatureHeader;
}

/**
 * The JSON NB posts to the verifier (`POST /webhooks/ebay/verify`).
 * `allowFake` adds `fake: true` on a fake-mode deployment only; otherwise the
 * field is not sent at all.
 */
export function ebayVerifyRequestJson(signatureHeader: string, body: string, allowFake: boolean): string {
  return JSON.stringify({
    signatureHeader,
    body,
    ...(allowFake && ebayConfig()?.environment === "fake" ? { fake: true } : {}),
  });
}

/** Whether the verifier takes an order notice: its length, and the whole request as encoded. */
export function orderNoticeFitsVerifier(signatureHeader: string, raw: string): boolean {
  if (raw.length > MAX_ORDER_NOTICE_CHARS) return false;
  const encoded = new TextEncoder().encode(ebayVerifyRequestJson(signatureHeader, raw, true));
  return encoded.length <= MAX_ORDER_VERIFY_REQUEST_BYTES;
}

// ── Order notices (NEO-1118) ───────────────────────────────────────────────

export const EBAY_ORDER_NOTICE_ROUTE = "/webhooks/ebay/order-confirmation";

/** Fake mode only. Public on purpose: the fake signs nothing with it. */
export const FAKE_EBAY_ORDER_NOTICE_VERIFICATION_TOKEN = "nb-fake-ebay-order-notice-verification-token";
/** The one destination id the fake eBay accepts (`services/fake-bsc`, CONTRACT.md "Order notices"). */
export const FAKE_EBAY_ORDER_NOTICE_DESTINATION_ID = "fa4e0000-0000-4000-8000-00000000de57";

function orderNoticeValue(name: string, fakeValue: string): string | null {
  if (ebayConfig()?.environment === "fake") return fakeValue;
  return process.env[name]?.trim() || null;
}

export function ebayOrderNoticeToken(): string | null {
  return orderNoticeValue("EBAY_ORDER_NOTICE_VERIFICATION_TOKEN", FAKE_EBAY_ORDER_NOTICE_VERIFICATION_TOKEN);
}

/** eBay's destination id for NB's order endpoint, or null: nothing subscribes. */
export function ebayOrderNoticeDestinationId(): string | null {
  return orderNoticeValue("EBAY_ORDER_NOTICE_DESTINATION_ID", FAKE_EBAY_ORDER_NOTICE_DESTINATION_ID);
}
