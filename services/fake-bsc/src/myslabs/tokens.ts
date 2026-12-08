/**
 * The fake MySlabs' bearer tokens (CONTRACT.md, "Fake MySlabs", "Tokens").
 * Stateless, like the fake eBay's: every token is a sealed payload,
 * AES-256-GCM under a key derived (HKDF, its own label) from
 * FAKE_BSC_ADMIN_KEY, so a token held by the browser service survives the
 * fake's scale-to-zero restarts. Only `/__fake/reset-all` revokes anything.
 *
 *   access token  24 h  {k:"msat", ns, r, exp, iat}
 *
 * `r` is the account's role: a seller, or an account that is not an approved
 * seller (its slab writes answer 403).
 *
 * The client pair names the namespace, as the BSC sign-in username does:
 *
 *   client id      fake-myslabs-s-<ns>   a seller of namespace <ns>
 *                  fake-myslabs-n-<ns>   a non-seller of namespace <ns>
 *   client secret  one fixed value
 *
 * Public on purpose: the caller key and IAM guard the fake, not these.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { isNamespace } from "../namespace";

export const FAKE_MYSLABS_CLIENT_SECRET = "fake-myslabs-client-secret";
export const MYSLABS_TOKEN_PREFIX = "msl_";
/** MySlabs' token life (`expires_in: 86400`). */
export const MYSLABS_TOKEN_TTL_S = 86_400;

export type MyslabsRole = "seller" | "nonseller";

export interface MyslabsUser {
  ns: string;
  role: MyslabsRole;
}

/** The client id of a namespace's fake MySlabs account. */
export function fakeMyslabsClientId(ns: string, role: MyslabsRole = "seller"): string {
  return `fake-myslabs-${role === "seller" ? "s" : "n"}-${ns}`;
}

/** The account a client id names, or null when it is not one of the fake's. */
export function userForClientId(id: string): MyslabsUser | null {
  const m = /^fake-myslabs-([sn])-(.+)$/.exec(id);
  if (!m || !isNamespace(m[2])) return null;
  return { ns: m[2], role: m[1] === "s" ? "seller" : "nonseller" };
}

interface Payload {
  k: "msat";
  ns: string;
  r: MyslabsRole;
  exp: number;
  iat: number;
}

export interface MyslabsTokens {
  mint(user: MyslabsUser): { accessToken: string; expiresAt: number };
  /** The account of a live access token (also takes `Bearer <token>`). */
  userForAccess(token: string | null | undefined): MyslabsUser | null;
  /** `/__fake/reset-all`: every token issued so far stops working. */
  revokeAll(): void;
}

const b64u = (buf: Buffer): string => buf.toString("base64url");

export function createMyslabsTokens(opts: { secret?: string; now?: () => number } = {}): MyslabsTokens {
  const now = opts.now ?? Date.now;
  const secret = opts.secret && opts.secret.length > 0 ? opts.secret : b64u(randomBytes(32));
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.from("neo-749-fake-myslabs"), Buffer.from("myslabs-token-v1"), 32));
  let revokedAt = 0;

  const seal = (p: Omit<Payload, "iat">): string => {
    // Never at or before the last revocation, even on a frozen clock.
    const payload: Payload = { ...p, iat: Math.max(now(), revokedAt + 1) };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    return `${MYSLABS_TOKEN_PREFIX}${b64u(Buffer.concat([iv, ct, cipher.getAuthTag()]))}`;
  };

  const unseal = (raw: string | null | undefined): Payload | null => {
    if (typeof raw !== "string") return null;
    const bare = raw.replace(/^\s*Bearer\s+/i, "").trim();
    if (!bare.startsWith(MYSLABS_TOKEN_PREFIX) || bare.length > 1024) return null;
    const buf = Buffer.from(bare.slice(MYSLABS_TOKEN_PREFIX.length), "base64url");
    if (buf.length < 12 + 16 + 2) return null;
    try {
      const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(buf.length - 16));
      const pt = Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
      const p = JSON.parse(pt.toString("utf8")) as Payload;
      if (p.k !== "msat" || typeof p.exp !== "number" || typeof p.iat !== "number") return null;
      if (p.exp <= now() || p.iat <= revokedAt) return null;
      if (typeof p.ns !== "string" || (p.r !== "seller" && p.r !== "nonseller")) return null;
      return p;
    } catch {
      return null;
    }
  };

  return {
    mint(user) {
      const expiresAt = now() + MYSLABS_TOKEN_TTL_S * 1000;
      return { accessToken: seal({ k: "msat", ns: user.ns, r: user.role, exp: expiresAt }), expiresAt };
    },
    userForAccess(t) {
      const p = unseal(t);
      return p ? { ns: p.ns, role: p.r } : null;
    },
    revokeAll() {
      revokedAt = now();
    },
  };
}
