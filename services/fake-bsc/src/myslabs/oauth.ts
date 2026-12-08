/**
 * `POST myslabs/api/v2/oauth2/token` (CONTRACT.md, "Fake MySlabs", "Tokens"):
 * Basic client credentials, `grant_type=client_credentials`, scope `read`,
 * `write` or both. A pure function of the Basic header and the form, so tests
 * and the sample walk call it without HTTP. Refusals are the spec's
 * `{"error": "<code>"}` bodies.
 */
import { FAKE_MYSLABS_CLIENT_SECRET, MYSLABS_TOKEN_TTL_S, userForClientId, type MyslabsTokens, type MyslabsUser } from "./tokens";

export interface MyslabsAnswer {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const refuse = (status: number, error: string): MyslabsAnswer => ({ status, body: { error }, headers: { "cache-control": "no-store" } });

export function basicPair(header: string | undefined): { id: string; secret: string } | null {
  if (!header) return null;
  const m = /^Basic\s+([A-Za-z0-9+/=]{1,1024})$/i.exec(header.trim());
  if (!m) return null;
  const raw = Buffer.from(m[1], "base64").toString("utf8");
  const i = raw.indexOf(":");
  return i < 0 ? null : { id: raw.slice(0, i), secret: raw.slice(i + 1) };
}

/** The account a Basic header names (the pair is not checked here: fault scope only). */
export function userOfBasic(header: string | undefined): MyslabsUser | null {
  const pair = basicPair(header);
  return pair ? userForClientId(pair.id) : null;
}

const SCOPES = new Set(["read", "write"]);

export function tokenAnswer(tokens: MyslabsTokens, authorization: string | undefined, form: unknown): MyslabsAnswer {
  const pair = basicPair(authorization);
  const user = pair ? userForClientId(pair.id) : null;
  if (!pair || !user || pair.secret !== FAKE_MYSLABS_CLIENT_SECRET) return refuse(401, "invalid_client");
  const f = form && typeof form === "object" && !Array.isArray(form) ? (form as Record<string, unknown>) : {};
  // The spec's default is client_credentials, the only grant.
  const grant = f.grant_type === undefined ? "client_credentials" : f.grant_type;
  if (grant !== "client_credentials") return refuse(400, "unsupported_grant_type");
  let scope = "read write";
  if (f.scope !== undefined) {
    const list = typeof f.scope === "string" && f.scope.length <= 100 ? f.scope.split(/\s+/).filter((s) => s.length > 0) : [];
    if (list.length === 0 || !list.every((s) => SCOPES.has(s))) return refuse(400, "invalid_scope");
    scope = [...new Set(list)].join(" ");
  }
  const t = tokens.mint(user);
  return {
    status: 200,
    body: { access_token: t.accessToken, expires_in: MYSLABS_TOKEN_TTL_S, token_type: "Bearer", scope },
    headers: { "cache-control": "no-store" },
  };
}
