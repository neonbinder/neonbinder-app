import { Navigate, Route, useLocation } from "react-router";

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
 */
function MovedToCatalog() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`${pathname.replace(/^\/admin\//i, "/catalog/")}${search}${hash}`} replace />;
}

/** The old URLs' routes; main.tsx places them inside the admin gate. */
export const catalogRedirectRoutes = MOVED_TOOL_SLUGS.map((slug) => (
  <Route key={slug} path={`/admin/${slug}/*`} element={<MovedToCatalog />} />
));
