import { Navigate, Route, useLocation, useParams } from "react-router";

/**
 * NEO-944 — the catalogue tools moved from /admin/<tool> to /catalog/<tool>.
 * The old URLs are bookmarked and pasted around, so each one forwards for good.
 */
export const MOVED_TOOL_SLUGS = [
  "sets-to-build",
  "set-builder",
  "players",
  "teams",
  "franchises",
  "leagues",
  "tags",
  "caption-words",
] as const;

/**
 * Keeps the rest of the path, the query string AND the hash: a bare
 * `<Navigate to="/catalog/players">` drops all three, and `?player=`,
 * `?set=`, `set-up?step=` name the spot the link was for.
 *
 * The target is built from the route's own slug and splat, never by rewriting
 * the raw pathname: the router matches the decoded path, so `/%61dmin/players`
 * lands here with a pathname no "/admin/" prefix test recognises. The splat
 * arrives decoded, so each segment is encoded again; empty and dot segments
 * are dropped so the result can never leave `/catalog/<slug>`.
 */
function MovedToCatalog({ slug }: { slug: string }) {
  const rest = (useParams()["*"] ?? "")
    .split("/")
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..")
    .map((segment) => `/${encodeURIComponent(segment)}`)
    .join("");
  const { search, hash } = useLocation();
  return <Navigate to={`/catalog/${slug}${rest}${search}${hash}`} replace />;
}

/** The old URLs' routes; main.tsx places them inside the admin gate. */
export const catalogRedirectRoutes = MOVED_TOOL_SLUGS.map((slug) => (
  <Route key={slug} path={`/admin/${slug}/*`} element={<MovedToCatalog slug={slug} />} />
));
