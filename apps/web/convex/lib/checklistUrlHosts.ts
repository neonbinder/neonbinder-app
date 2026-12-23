/**
 * NEO-941 (B3) — the hosts the server may fetch a checklist file from.
 *
 * The list holds ONLY a host that was probed from a Convex action and answered
 * with an actual checklist file, never a publisher's page: a host is added with
 * the date it was probed and the file it returned. Exact host names, no
 * wildcards, no suffix match: a sub-domain is a host of its own.
 *
 * Probe, 2026-12-23, from an action on a dev deployment:
 *  - www.topps.com and jp.topps.com (the pages `PUBLISHER_CHECKLIST_PAGES` links
 *    to): 403, `cf-mitigated: challenge`. No file link is reachable, so no file
 *    host behind them can be proved.
 *  - www.paniniamerica.net/checklist.html: 200, but a search form with no file
 *    link in it (the results come from a script), so no file host can be named.
 *  - cdn.shopify.com answers, but no checklist file URL on it could be found to
 *    probe, and a host that answers is not a host that returns a file.
 * So the list is empty and `url` refuses (`NO_LINK_HOSTS`): the agent pastes the
 * checklist's text instead (D8, Jason's J3).
 */
export const CHECKLIST_URL_HOSTS: readonly string[] = [];

/** Said for every link while no host is proved, and the end of every other link refusal. */
export const PASTE_THE_TEXT = "Paste the checklist's text instead.";
export const NO_LINK_HOSTS = PASTE_THE_TEXT;

/** True when `host` (as `URL.hostname` gives it) is exactly one of `hosts`. */
export function isChecklistUrlHost(
  host: string,
  hosts: readonly string[] = CHECKLIST_URL_HOSTS,
): boolean {
  const folded = host.toLowerCase();
  return hosts.some((h) => h.toLowerCase() === folded);
}
