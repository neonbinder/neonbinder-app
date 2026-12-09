/**
 * The MySlabs paths the fake answers (CONTRACT.md, "Fake MySlabs"), as
 * templates with `:name` segments. The real base is `https://myslabs.com/api/v2`;
 * the fake's is `<FAKE>/myslabs/api/v2`. Paths are normalised
 * (`requestKey.normalisePath`): no leading or trailing slash.
 */

export type MyslabsOp = "token" | "listSlabs" | "createSlab" | "getSlab" | "updateSlab" | "deleteSlab" | "mySlabs";

interface Route {
  op: MyslabsOp;
  method: string;
  template: string;
}

export const MYSLABS_BASE = "myslabs/api/v2";

export const MYSLABS_ROUTES: readonly Route[] = [
  { op: "token", method: "POST", template: `${MYSLABS_BASE}/oauth2/token` },
  { op: "listSlabs", method: "GET", template: `${MYSLABS_BASE}/slabs` },
  { op: "createSlab", method: "POST", template: `${MYSLABS_BASE}/slabs` },
  { op: "getSlab", method: "GET", template: `${MYSLABS_BASE}/slabs/:slabId` },
  { op: "updateSlab", method: "PUT", template: `${MYSLABS_BASE}/slabs/:slabId` },
  { op: "deleteSlab", method: "DELETE", template: `${MYSLABS_BASE}/slabs/:slabId` },
  { op: "mySlabs", method: "GET", template: `${MYSLABS_BASE}/my/slabs` },
];

const MAX_PARAM = 64;

/** Matches a normalised path against a template; params decoded, or null. */
function matchTemplate(template: string, path: string): Record<string, string> | null {
  const t = template.split("/");
  const p = path.split("/");
  if (t.length !== p.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < t.length; i++) {
    if (t[i].startsWith(":")) {
      if (p[i].length === 0 || p[i].length > MAX_PARAM) return null;
      let v: string;
      try {
        v = decodeURIComponent(p[i]);
      } catch {
        return null;
      }
      params[t[i].slice(1)] = v;
    } else if (t[i] !== p[i]) {
      return null;
    }
  }
  return params;
}

export interface MyslabsRouteMatch {
  op: MyslabsOp;
  template: string;
  params: Record<string, string>;
}

/** The route a (method, normalised path) is, if the fake models it. */
export function matchMyslabsRoute(method: string, path: string): MyslabsRouteMatch | null {
  const m = method.toUpperCase();
  for (const r of MYSLABS_ROUTES) {
    if (r.method !== m) continue;
    const params = matchTemplate(r.template, path);
    if (params) return { op: r.op, template: r.template, params };
  }
  return null;
}

/** True for a path under the fake's MySlabs host. */
export function isMyslabsPath(path: string): boolean {
  return path === "myslabs" || path.startsWith("myslabs/");
}

/**
 * Every template a normalised MySlabs path answers to (any method), the
 * literal path last. A path no route knows answers only a safe name, never
 * the literal (it may hold an id): the first four segments.
 */
export function myslabsTemplatesFor(path: string): string[] {
  const out: string[] = [];
  for (const r of MYSLABS_ROUTES) if (!out.includes(r.template) && matchTemplate(r.template, path)) out.push(r.template);
  if (out.length > 0) return [...out, path];
  return [unknownTemplate(path), path];
}

export function unknownTemplate(path: string): string {
  const seg = path.split("/");
  const safe = seg.slice(0, 4).map((s) => (/^[A-Za-z0-9_.-]{1,40}$/.test(s) ? s : ":x"));
  return `${safe.join("/")}${seg.length > 4 ? "/..." : ""}`;
}

/**
 * The NB card id a slab write names, for a card-scoped fault rule
 * (`match.cardId`): the third part of the body's `external_id`, which NB mints
 * as `NB3-<owner>-<cardId>-<listingKey>`. A POST and a PUT both carry the full
 * body, so both name their card. Anything else (no body, no `external_id`, a
 * SKU not in that shape) names none, and a card-scoped rule never matches it.
 */
const SKU_CARD_ID_RE = /^NB3-[A-Za-z0-9_]{1,64}-([A-Za-z0-9_]{1,64})-[A-Za-z0-9._-]+$/;
export function myslabsCardIdOf(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const sku = (body as { external_id?: unknown }).external_id;
  return typeof sku === "string" && sku.length <= 255 ? (SKU_CARD_ID_RE.exec(sku)?.[1] ?? null) : null;
}
