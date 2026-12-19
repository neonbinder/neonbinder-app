import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatPlayerDescription, speakPlayerDescription } from "../../lib/players/player-description";
import { teamFullName } from "../../lib/teams/team-name";
import { leagueShortName, teamDetailLine } from "../../lib/teams/team-detail";
import { contrastRatio, normalizeHexColor } from "../../lib/print/contrast";
import { Input } from "../primitives/Input";
import HintedLabel from "./HintedLabel";
import { useTheme } from "../../src/theme/ThemeProvider";
import type { ThemeMode } from "../../src/theme/theme-mode";
import { tokenHex } from "../../src/theme/tokens";

/**
 * NEO-92: single-select existing-player/team search for the review wizard's
 * "Link to Existing…" action. Single-select and chip-free — the wizard only
 * ever needs to pick exactly one existing row to link this reviewed name to.
 *
 * Unlike PlayerPicker/TeamPicker, there is no "+ Create" escape hatch here —
 * the wizard's own "Add as New" action already covers that case.
 *
 * NEO-212: this used to be `players.list`/`teams.list` with `limit: 500` and a
 * client-side substring filter, the same 500-row pattern
 * `PlayerAutocomplete` (NEO-147) exists to stop re-implementing. Two things
 * were wrong with it, and only the second is about speed:
 *
 *  1. **It could not find what it claimed to search.** 500 is a cap, not a
 *     total. On a sport with more players than that, the row you needed was
 *     simply absent from the list, the search said "no match", and the operator
 *     created a duplicate of a player we already had — the exact failure this
 *     whole ticket is about. The search index has no such horizon.
 *  2. It shipped 500 documents to the browser to render at most 8 of them.
 *
 * The debounce is the same 200ms and for the same reason as
 * `PlayerAutocomplete`: Convex opens one reactive subscription per distinct
 * argument set, so an undebounced field opens one per keystroke.
 *
 * Ranking stays client-side over the returned page for players and leagues.
 * The search index orders by relevance, but "starts with what I typed" is what
 * a typeahead user expects to see first, and re-sorting 25 rows in the browser
 * is free.
 *
 * NEO-331: TEAMS are the exception. They come from `teams.pickerCandidates`,
 * the query `TeamPicker` types against, given the set under review
 * (`contextOptionId`), and arrive already in final order — the set's league
 * active in the set's year first, then minor leagues active that year, then
 * the set's league in other eras, then the rest; prefix then A–Z within each.
 * They are not re-sorted here: an alphabet over them would undo the tiers.
 */

/** See `PlayerAutocomplete`'s SEARCH_DEBOUNCE_MS — same value, same reasoning. */
const SEARCH_DEBOUNCE_MS = 200;

/** How many ranked results the list shows. Unchanged from the pre-NEO-212 cap. */
const MAX_RESULTS = 8;

/**
 * NEO-313 — a player result's career line. Several people share a name, often
 * across sports ("Brian Jordan" the Braves outfielder and "Brian Jordan" the
 * Falcons safety are the same man; two "Chris Johnson"s are not), and the
 * teams are how an operator tells them apart.
 */
type ResultStint = {
  label: string;
  primaryColor?: string;
  /** NEO-285 — absent on an undated stint (a college, years unknown). */
  fromYear?: number;
  toYear?: number;
};

/** Stints shown before "+N more". Three fits one line at the dialog's width. */
const MAX_STINTS_SHOWN = 3;

/**
 * The two grounds a result row is ever painted on: the panel over the
 * dialog's `raised-deep`, and the highlighted row (`bg-neon-green/20`
 * composited over that same ground). A livery colour must clear 4.5:1 on
 * BOTH, or it would read on one row and vanish when highlighted. (The quiet
 * text on a highlighted row is `ink-2`: `ink-3` misses 4.5:1 on the green wash
 * over a tile in dark, held by `tokens.test.tsx`.) Both follow
 * the mode (NEO-356): dark is gray-900 and #0e3e31, as before; light is white
 * and a pale green.
 */
const STINT_TEXT_MIN_CONTRAST = 4.5;

/** `fg` at `alpha` over an opaque `bg`, both `#rrggbb`. */
function compositeHex(fg: string, bg: string, alpha: number): string {
  const ch = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(alpha * ch(fg, i) + (1 - alpha) * ch(bg, i))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function resultGrounds(mode: ThemeMode): string[] {
  const idle = tokenHex("raised-deep", mode);
  // The search opens inline in the walk's tiles (NEO-645), so the row can also
  // sit on a tile's blue or pink wash (10% of the fill over the panel in dark;
  // plain white in light, which the panel already stands for).
  const bases =
    mode === "dark"
      ? [idle, compositeHex("#00c2ff", idle, 0.1), compositeHex("#ff2e9a", idle, 0.1)]
      : [idle];
  const green = tokenHex("neon-green", mode);
  return bases.flatMap((base) => [base, compositeHex(green, base, 0.2)]);
}

/**
 * The team's own colour for its name in the career line — the house "Padres
 * in the Padres colour" pattern — or null to leave it muted. Colour is never
 * the only carrier: the label reads the same words either way (SC 1.4.1).
 */
function stintColor(
  primaryColor: string | undefined,
  mode: ThemeMode,
): string | null {
  if (!primaryColor) return null;
  const hex = normalizeHexColor(primaryColor);
  if (!hex) return null;
  for (const bg of resultGrounds(mode)) {
    const ratio = contrastRatio(hex, bg);
    if (ratio === null || ratio < STINT_TEXT_MIN_CONTRAST) return null;
  }
  return hex;
}

function stintYears(s: ResultStint): string {
  if (s.fromYear === undefined) return "";
  if (s.toYear === undefined) return `${s.fromYear}–present`;
  if (s.toYear === s.fromYear) return `${s.fromYear}`;
  return `${s.fromYear}–${s.toYear}`;
}

export default function EntityLinkSearch({
  kind,
  sportId,
  contextOptionId,
  initialQuery,
  onSelect,
  onCancel,
  children,
}: {
  kind: "player" | "team" | "league";
  /** NEO-96: the sport-level selectorOptions row id, not its display name. */
  sportId: Id<"selectorOptions">;
  /**
   * NEO-331 — the set under review (its `selectorOptions` row). Teams only:
   * `teams.pickerCandidates` ranks by it. Absent, the server falls back to
   * name order. Players and leagues ignore it.
   */
  contextOptionId?: Id<"selectorOptions">;
  /**
   * NEO-645 (S2) — the search opens with this typed already (the printed name,
   * selected so the first keystroke replaces it) and runs at once.
   */
  initialQuery?: string;
  onSelect: (
    id: Id<"players"> | Id<"teams"> | Id<"leagues">,
    name: string,
  ) => void;
  onCancel: () => void;
  /** Extra controls placed right under the search input, ahead of the results. */
  children?: React.ReactNode;
}) {
  const { mode } = useTheme();
  const uid = useId();
  const [query, setQuery] = useState(initialQuery ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery ?? "");
  const [highlightIdx, setHighlightIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const trimmed = debouncedQuery.trim();

  // Both hooks are always called (React's rules), with the irrelevant one
  // "skip"ped — the same shape EntityReviewWizard uses for its near-match
  // queries. A blank query also skips: `players.search` returns [] for one
  // anyway, and `teams.pickerCandidates` would BROWSE on one, so there is no
  // reason to open a subscription at all.
  const players = useQuery(
    api.players.search,
    // NEO-865: asks for every namesake of the typed name (the server decides
    // whether the text is one); only this search sends it.
    kind === "player" && trimmed ? { query: trimmed, sportId, allNamesakes: true as const } : "skip",
  );
  // NEO-331 — ranked by the set under review; see the note at the top. Every
  // key written out, never spread (see TeamPicker): `undefined` is dropped on
  // the wire.
  const rankedTeams = useQuery(
    api.teams.pickerCandidates,
    kind === "team" && trimmed
      ? { query: trimmed, sportId, contextOptionId }
      : "skip",
  );
  /*
   * NEO-254 — leagues have no `search` query, and do not need one.
   *
   * The player and team searches exist because those tables hold tens
   * of thousands of rows. A sport's leagues are a couple of dozen at most, so
   * the whole list is one indexed read and the filtering happens below with
   * the same ranking the other two get. Adding a server-side search for a list
   * that fits on a screen would be a second thing to keep in step for nothing.
   */
  // NEO-645 — a TEAM result also names its league ("MLB · 1954–present"), so
  // three "Baltimore Orioles" can be told apart. The same list, read for the
  // same reason: a sport's leagues fit on a screen.
  const leagues = useQuery(
    api.leagues.list,
    (kind === "league" || kind === "team") && trimmed ? { sportId } : "skip",
  );
  const leagueNameById = useMemo(
    () =>
      new Map(
        (kind === "team" ? (leagues ?? []) : []).map((l) => [l._id as string, leagueShortName(l)]),
      ),
    [kind, leagues],
  );
  /**
   * One `{ _id, name }` shape for both kinds, with a TEAM's name composed from
   * its location and nickname (NEO-236).
   *
   * Composed here, once, rather than at each of the four places below that
   * read `.name`: the sort key, the visible text, the `Link to {name}`
   * accessible name and the Enter-to-select handler must all agree, and
   * "Padres" in a list that also holds "Padres" from another franchise is not
   * a name an operator can choose between.
   */
  const candidates:
    | Array<{
        _id: Id<"players"> | Id<"teams"> | Id<"leagues">;
        name: string;
        // NEO-313 — players only: whose sport they are, and where they played.
        sportValue?: string;
        stints?: ResultStint[];
        // NEO-865 — players only: leads the career line ("b. 1984"), so two
        // namesakes with no teams on file can still be told apart.
        birthYear?: number;
        // NEO-865 — players only: answers to the typed text exactly (the
        // server's say, since an alias row shows its own name).
        exactName?: true;
        // NEO-645 — teams only: "MLB · 1954–present", off the row's own fields.
        detail?: string;
      }>
    | undefined =
    kind === "player"
      ? players
      : kind === "league"
        ? // Filtered client-side — see the note on the query above. Matched on
          // a substring rather than a prefix so "hockey" finds "National
          // Hockey League", which is how an operator actually reaches a league
          // whose distinguishing word is not its first.
          leagues?.filter((l) =>
            l.name.toLowerCase().includes(trimmed.toLowerCase()),
          )
        : rankedTeams?.map(({ team }) => ({
            _id: team._id,
            name: teamFullName(team),
            detail: teamDetailLine(
              team.leagueId ? leagueNameById.get(team.leagueId as string) : undefined,
              team.yearsActive,
            ),
          }));

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- typeahead highlight resets with the query it indexes into
    setHighlightIdx(0);
  }, [query]);

  useEffect(() => {
    inputRef.current?.focus();
    if (initialQuery) inputRef.current?.select();
    // Mount only: the prefill is the opening text, not a value to keep in step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const matches = useMemo(() => {
    if (!candidates) return [];
    // NEO-331: teams arrive in the server's final, tiered order — keep it.
    if (kind === "team") return candidates.slice(0, MAX_RESULTS);
    const q = trimmed.toLowerCase();
    const sorted = [...candidates].sort((a, b) => {
      const aPrefix = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bPrefix = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      return a.name.localeCompare(b.name);
    });
    // NEO-865: every exact namesake stays; the other rows fill what is left of
    // MAX_RESULTS, in the same order. With no namesake flagged, the first eight.
    let room = Math.max(0, MAX_RESULTS - sorted.filter((m) => m.exactName).length);
    return sorted.filter((m) => m.exactName || room-- > 0);
  }, [candidates, trimmed, kind]);

  // NEO-865: an arrow key can move the highlight past the viewport (a list of
  // namesakes is longer than eight); the option follows it. Hover moves the
  // highlight too but never scrolls.
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scrollTarget = useRef<number | null>(null);
  useEffect(() => {
    if (scrollTarget.current !== highlightIdx) return;
    scrollTarget.current = null;
    optionRefs.current[highlightIdx]?.scrollIntoView?.({ block: "nearest" });
  }, [highlightIdx]);
  const moveHighlight = (next: number) => {
    if (next === highlightIdx) return;
    scrollTarget.current = next;
    setHighlightIdx(next);
  };

  const label =
    kind === "player" ? "player" : kind === "league" ? "league" : "team";

  // Three distinct empty states, and conflating any two of them is how a
  // typeahead lies: nothing typed yet, a search in flight, and a search that
  // genuinely found nothing. Only the third is "No matches".
  const idle = trimmed === "";
  const searching = !idle && candidates === undefined;
  const empty = !idle && !searching && matches.length === 0;

  return (
    // NEO-341 (axe aria-required-children): the panel itself is no longer
    // the listbox. It holds a search box, status lines and the Cancel button,
    // and a listbox may own only options — so the role sits on the results
    // list below, under the same name, rendered for the panel's whole life.
    <div className="border border-rule-strong rounded-md bg-raised-deep/60 p-2 space-y-1">
      <Input
        bare
        ref={inputRef}
        type="text"
        value={query}
        placeholder={`Search existing ${label}s…`}
        aria-label={`Search existing ${label}s`}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            /*
             * NEO-220 — one level at a time, and never past this panel.
             *
             * Escape used to close the whole search on the first press, and it
             * only failed to cancel the entire review batch because the wizard
             * root happened to skip Escape while `linkingOpen`. That is a
             * guarantee living in the wrong component: anything that changed
             * the root's condition would have turned "clear my search" into
             * "throw the session away", silently.
             *
             * So this handler owns both levels itself — clear the query if
             * there is one, otherwise close the panel — and `stopPropagation`
             * unconditionally, so the guarantee holds whatever the root does.
             */
            e.preventDefault();
            e.stopPropagation();
            if (query !== "") {
              setQuery("");
              setDebouncedQuery("");
              return;
            }
            onCancel();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            moveHighlight(Math.min(highlightIdx + 1, matches.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            moveHighlight(Math.max(highlightIdx - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            const pick = matches[highlightIdx];
            if (pick) onSelect(pick._id, pick.name);
          }
        }}
        className="w-full p-1.5 text-sm"
      />

      {children}

      {idle && (
        <div className="text-xs text-ink-3 px-2 py-1">Type to search</div>
      )}
      {searching && <div className="text-xs text-ink-3 px-2 py-1">Loading…</div>}
      {empty && <div className="text-xs text-ink-3 px-2 py-1">No matches</div>}
      <div
        role="listbox"
        aria-label={`Search existing ${label}s`}
        className="space-y-1"
      >
        {matches.map((m, idx) => {
          const stints = m.stints ?? [];
          const shown = stints.slice(0, MAX_STINTS_SHOWN);
          const more = stints.length - shown.length;
          // NEO-865 — "b. 1984", through the formatter the "Which <name> is
          // this?" list prints with, and its spoken twin ("born 1984").
          const born = formatPlayerDescription({ birthYear: m.birthYear });
          const bornSpoken = speakPlayerDescription({ birthYear: m.birthYear });
          const hasCareerLine = born !== "" || shown.length > 0;
          return (
            <button
              key={m._id}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              type="button"
              onClick={() => onSelect(m._id, m.name)}
              onMouseEnter={() => setHighlightIdx(idx)}
              // Unchanged by NEO-313 — an E2E contract. The sport and career
              // line below are what a sighted operator reads to choose; the
              // name alone is what a flow and a screen reader select by.
              aria-label={`Link to ${m.name}`}
              // NEO-865: a player row names its sport and career in the lines
              // below, as a team row's `detail` does, so namesakes are told apart.
              aria-describedby={
                [
                  m.detail ? `${uid}-detail-${idx}` : null,
                  m.sportValue ? `${uid}-sport-${idx}` : null,
                  hasCareerLine ? `${uid}-career-${idx}` : null,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              role="option"
              aria-selected={idx === highlightIdx}
              className={`w-full text-left px-2 py-1 text-sm rounded ${
                idx === highlightIdx
                  ? "bg-neon-green/20 text-neon-green-text"
                  : "hover:bg-hover text-ink-2"
              }`}
            >
              {/* The name in its own element, so a flow's `text:` match on it
                  is unaffected by the lines beside it. */}
              <span className="flex items-baseline gap-2">
                <span>{m.name}</span>
                {m.sportValue && (
                  <span
                    id={`${uid}-sport-${idx}`}
                    className={`rounded border border-control px-1 text-[0.625rem] leading-4 ${
                      idx === highlightIdx ? "text-ink-2" : "text-ink-3"
                    }`}
                  >
                    {m.sportValue}
                  </span>
                )}
              </span>
              {m.detail && (
                <span
                  id={`${uid}-detail-${idx}`}
                  className={`block text-xs wrap-anywhere ${idx === highlightIdx ? "text-ink-2" : "text-ink-3"}`}
                >
                  {m.detail}
                </span>
              )}
              {hasCareerLine && (
                <span
                  id={`${uid}-career-${idx}`}
                  className={`block truncate text-xs ${idx === highlightIdx ? "text-ink-2" : "text-ink-3"}`}
                >
                  {/* Leads the line, which truncates at its end, so the birth
                      year is always visible. A screen reader hears "born". */}
                  {born && (
                    <>
                      <span aria-hidden="true">
                        {born}
                        {shown.length > 0 && " · "}
                      </span>
                      <span className="sr-only">
                        {bornSpoken}
                        {shown.length > 0 && ", "}
                      </span>
                    </>
                  )}
                  {shown.map((st, i) => {
                    const color = stintColor(st.primaryColor, mode);
                    return (
                      <span key={`${st.label}-${st.fromYear}-${i}`}>
                        {i > 0 && ", "}
                        <span
                          className={color ? "font-medium" : "text-ink-2"}
                          style={color ? { color } : undefined}
                        >
                          {st.label}
                        </span>
                        {st.fromYear !== undefined && ` ${stintYears(st)}`}
                      </span>
                    );
                  })}
                  {more > 0 && `, +${more} more`}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onCancel}
        aria-label="Cancel linking"
        className="w-full text-left px-2 py-1 text-xs text-ink-3 hover:text-neon-pink-text focus:text-neon-pink-text focus-outline"
      >
        <HintedLabel label="Cancel (Esc)" />
      </button>
    </div>
  );
}
