/**
 * Who is calling the MCP server (NEO-928).
 *
 * `verifyCaller(request)` turns the `Authorization: Bearer …` header into one of
 * two things Clerk has vouched for, and reports a single shape either way:
 *
 *   { subject, scopes, credentialId, via }
 *
 *  - `via: "key"`   — a Clerk API key (`ak_…`), verified through the same
 *    `/api_keys/verify` call `/machine/token` uses (convex/lib/clerkMachine.ts).
 *    Keys are per user, so an admin's key is that admin and nobody else. An
 *    UNSCOPED key is the owner's full access (exactly what `/machine/token`
 *    gives it), so it reads as every scope this server knows; a scoped key reads
 *    as the scopes it carries.
 *  - `via: "oauth"` — a Clerk OAuth access token (an admin signed in through
 *    Clerk from Claude, ChatGPT or Gemini). Verified by `@clerk/backend`, and its
 *    `aud` must CONTAIN this server's resource URL (an exact string match against
 *    one entry, nothing normalised), so a token minted for another resource (or
 *    the `convex` session template) is never accepted here. An OAuth token's
 *    scopes are what the user consented to; none means none.
 *    A JWT is verified WITHOUT the network: against the instance's PEM public key
 *    (`CLERK_JWT_KEY`), so a presented token can never make this server fetch a
 *    JWKS. With no key configured a JWT is refused as "not configured" (503),
 *    never verified remotely. An opaque `oat_…` token is checked through the
 *    Backend API and is capped at the same length as a key.
 *
 * ## What this module does NOT decide
 *
 * It never decides whether the caller is an admin. The role is never trusted to
 * the MCP layer: every tool runs the PUBLIC Convex function the web app runs,
 * under the caller's own minted session JWT, so `requireAdmin` keeps deciding
 * (see session.ts and registry.ts). A non-admin who signs in simply gets
 * refusals from Convex.
 *
 * ## Responses
 *
 * Every credential rejection is the same 401 (bad, revoked, expired, org-owned,
 * wrong audience, oversize, missing): the anti-oracle rule `/machine/token`
 * follows. Clerk being unreachable or busy is 502 (retry), an unconfigured
 * deployment is 503. The caller (server.ts) owns turning these into responses.
 *
 * Runbook: Clerk keeps accepting a revoked API key for about 40 seconds after
 * it is revoked, so a revoked key is not refused at once.
 *
 * ## Config (env, never hard-coded)
 *
 *  - `MCP_RESOURCE_URL`        — the exact public URL of the MCP endpoint
 *                                (`https://…/mcp`); also the required `aud`.
 *                                Unset: on a non-production deployment (one
 *                                with TESTING_RESET_SECRET) `${CONVEX_SITE_URL}/mcp`,
 *                                so a preview works with no setup. Production
 *                                has no fallback: unset, the endpoint is dark
 *                                (503) until this is set.
 *  - `MCP_CLERK_REPORTING`     — "1" reports this endpoint's tool calls and
 *                                refusals to Clerk's Dashboard and offers the
 *                                `submit_feedback` tool (server.ts, reporting.ts).
 *                                Anything else, unset included: off.
 *  - `CLERK_FRONTEND_API_URL`  — the Clerk Frontend API host (already set: it is
 *                                the JWT issuer in auth.config.ts); the first
 *                                authorization server in the resource metadata.
 *  - `CLERK_SECRET_KEY`        — already set; authorises the Backend API calls.
 *  - `CLERK_JWT_KEY`           — the instance's PEM public key (Clerk dashboard,
 *                                API keys → "JWT public key"); verifies OAuth JWTs
 *                                with no network call. Unset: JWTs fail closed.
 */

import { verifyMachineAuthToken } from "@clerk/backend/internal";
import { isProductionDeployment } from "../mlbHistory";
import {
  MAX_PRESENTED_KEY_CHARS,
  frontendApiOrigin,
  verifyApiKey,
} from "../lib/clerkMachine";

/** The scopes this server knows. Reads need `sets:read`, writes `sets:build`. */
export const MCP_SCOPES = ["sets:read", "sets:build"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export type McpCaller = {
  /** The Clerk user id the caller acts as. Always `user_…`. */
  subject: string;
  /** Scopes this credential grants (an unscoped key: every scope above). */
  scopes: string[];
  /** The key's public `ak_…` id, or the OAuth token's id. Safe to log. */
  credentialId: string;
  via: "key" | "oauth";
  /** The OAuth client the token was issued to (an OAuth token only). Reported to Clerk. */
  clientId?: string;
};

export type CallerResult =
  | { ok: true; caller: McpCaller }
  | {
      ok: false;
      reason: "unauthorized" | "upstream" | "unconfigured";
      /**
       * True when the refusal came before any call to Clerk (no token, a scheme
       * that is not Bearer, a token over the length cap): there is nothing for
       * the caller to wait for.
       */
      noClerkCall?: true;
    };

/** The deployment's MCP configuration, or null when it is not usable. */
export type McpConfig = {
  secretKey: string;
  fapiOrigin: string;
  /** Exact string clients use as the resource, and the required `aud`. */
  resourceUrl: string;
  /** Where the protected-resource metadata for `resourceUrl` is served. */
  metadataUrl: string;
  /** The instance's PEM public key for networkless JWT verification, if set. */
  jwtKey?: string;
};

/**
 * `https://host/.well-known/oauth-protected-resource<resource path>` — the
 * well-known URL RFC 9728 derives from the resource identifier. The metadata is
 * also served at the unsuffixed path, for clients that probe the root.
 */
export function metadataUrlFor(resourceUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(resourceUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname.length === 0) return null;
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  return `${parsed.origin}/.well-known/oauth-protected-resource${path}`;
}

export function readMcpConfig(): McpConfig | null {
  const secretKey = process.env.CLERK_SECRET_KEY;
  const fapiRaw = process.env.CLERK_FRONTEND_API_URL;
  // Unset: this deployment's own site URL (Convex sets CONVEX_SITE_URL itself),
  // so a preview or dev deployment serves the MCP with no setup. Production
  // never falls back (this repo's idiom: no TESTING_RESET_SECRET): it stays
  // dark until MCP_RESOURCE_URL is set explicitly. Neither: not configured.
  const siteUrl = isProductionDeployment()
    ? undefined
    : process.env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
  const resourceUrl =
    process.env.MCP_RESOURCE_URL?.trim() || (siteUrl ? `${siteUrl}/mcp` : undefined);
  if (!secretKey || !fapiRaw || !resourceUrl) return null;
  const fapiOrigin = frontendApiOrigin(fapiRaw);
  const metadataUrl = metadataUrlFor(resourceUrl);
  if (!fapiOrigin || !metadataUrl) return null;
  // A PEM stored with literal "\n" escapes would fail every JWT as a bad token.
  const jwtKey = process.env.CLERK_JWT_KEY?.replace(/\\n/g, "\n").trim();
  return { secretKey, fapiOrigin, resourceUrl, metadataUrl, ...(jwtKey ? { jwtKey } : {}) };
}

/** Longest OAuth access token that is a JWT we will hand to the verifier. An
 *  opaque `oat_` token is capped at MAX_PRESENTED_KEY_CHARS: it goes into an
 *  outbound Backend API body that carries our secret key. */
const MAX_OAUTH_TOKEN_CHARS = 8192;

const JWT_SHAPE_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** Clerk's opaque OAuth access-token prefix (verified through the Backend API). */
const OPAQUE_OAUTH_PREFIX = "oat_";

function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim();
  return token && token.length > 0 ? token : undefined;
}

function logReject(stage: string, status?: number): void {
  console.warn(
    JSON.stringify({
      msg: "mcp_auth_failed",
      stage,
      ...(status !== undefined ? { status } : {}),
    }),
  );
}

export async function verifyCaller(
  request: Request,
  config: McpConfig | null = readMcpConfig(),
): Promise<CallerResult> {
  if (!config) {
    logReject("unconfigured");
    return { ok: false, reason: "unconfigured" };
  }
  const token = bearerToken(request);
  if (!token) {
    logReject("missing_token");
    return { ok: false, reason: "unauthorized", noClerkCall: true };
  }

  if (JWT_SHAPE_RE.test(token)) {
    // Networkless only: no key to verify against means no verification at all.
    if (!config.jwtKey) {
      logReject("jwt_key_unconfigured");
      return { ok: false, reason: "unconfigured" };
    }
    return verifyOAuth(token, config, MAX_OAUTH_TOKEN_CHARS);
  }
  if (token.startsWith(OPAQUE_OAUTH_PREFIX)) {
    return verifyOAuth(token, config, MAX_PRESENTED_KEY_CHARS);
  }
  return verifyKey(token, config);
}

// ---------------------------------------------------------------------------
// Key branch
// ---------------------------------------------------------------------------

async function verifyKey(token: string, config: McpConfig): Promise<CallerResult> {
  // Length checked BEFORE the token goes into an outbound body that carries our
  // secret key (outbound amplification; see MAX_PRESENTED_KEY_CHARS).
  if (token.length > MAX_PRESENTED_KEY_CHARS) {
    logReject("key_too_long");
    return { ok: false, reason: "unauthorized", noClerkCall: true };
  }
  const verified = await verifyApiKey(config.secretKey, token);
  if (!verified.ok) {
    logReject(verified.stage, verified.status);
    return { ok: false, reason: verified.upstream ? "upstream" : "unauthorized" };
  }
  return {
    ok: true,
    caller: {
      subject: verified.subject,
      // An unscoped key is the owner's full access, as at /machine/token.
      scopes: verified.scopes.length === 0 ? [...MCP_SCOPES] : verified.scopes,
      credentialId: verified.keyId,
      via: "key",
    },
  };
}

// ---------------------------------------------------------------------------
// OAuth branch
// ---------------------------------------------------------------------------

const USER_SUBJECT_RE = /^user_[A-Za-z0-9]+$/;

async function verifyOAuth(
  token: string,
  config: McpConfig,
  maxChars: number,
): Promise<CallerResult> {
  if (token.length > maxChars) {
    logReject("oauth_too_long");
    return { ok: false, reason: "unauthorized", noClerkCall: true };
  }

  let result: Awaited<ReturnType<typeof verifyMachineAuthToken>>;
  try {
    result = await verifyMachineAuthToken(token, {
      secretKey: config.secretKey,
      // A JWT is verified against this key, so it never triggers a JWKS fetch.
      ...(config.jwtKey ? { jwtKey: config.jwtKey } : {}),
      // The SDK checks `aud` too; the contains-the-resource comparison below is
      // the one that counts, so a change in the SDK's matching can only narrow.
      audience: config.resourceUrl,
    });
  } catch {
    // The SDK throws for a token whose shape it does not recognise.
    logReject("oauth_unrecognised");
    return { ok: false, reason: "unauthorized" };
  }

  if (!result.data || result.tokenType !== "oauth_token") {
    const error = result.errors?.[0] as { status?: number; code?: string } | undefined;
    // A Backend API outage or throttle is not a verdict on the token.
    const status = typeof error?.status === "number" ? error.status : undefined;
    if (status !== undefined && (status >= 500 || status === 429 || status === 408)) {
      logReject("oauth_upstream", status);
      return { ok: false, reason: "upstream" };
    }
    logReject("oauth_verify", status);
    return { ok: false, reason: "unauthorized" };
  }

  const claims = result.data as {
    id?: unknown;
    subject?: unknown;
    scopes?: unknown;
    aud?: unknown;
    clientId?: unknown;
    revoked?: unknown;
    expired?: unknown;
  };
  if (claims.revoked === true || claims.expired === true) {
    logReject("oauth_revoked");
    return { ok: false, reason: "unauthorized" };
  }
  // `aud` must contain this resource, compared as strings, nothing normalised.
  const aud = Array.isArray(claims.aud) ? claims.aud : [];
  if (!aud.some((a) => a === config.resourceUrl)) {
    logReject("oauth_audience");
    return { ok: false, reason: "unauthorized" };
  }
  const subject = typeof claims.subject === "string" ? claims.subject : undefined;
  if (!subject || !USER_SUBJECT_RE.test(subject)) {
    logReject("oauth_subject");
    return { ok: false, reason: "unauthorized" };
  }
  const scopes = Array.isArray(claims.scopes)
    ? claims.scopes.filter((s): s is string => typeof s === "string")
    : [];

  return {
    ok: true,
    caller: {
      subject,
      scopes,
      credentialId: typeof claims.id === "string" ? claims.id : "unknown",
      via: "oauth",
      ...(typeof claims.clientId === "string" && claims.clientId
        ? { clientId: claims.clientId }
        : {}),
    },
  };
}
