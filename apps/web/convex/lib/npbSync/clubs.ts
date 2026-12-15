/**
 * NEO-827 — the twelve clubs the nightly reads, one roster page each
 * (`/bis/eng/teams/rst_<letter>.html`). Pure.
 *
 * `code` is npb.jp's seven-digit franchise-era code the club has today: the
 * value the club's NB team rows carry in `teams.externalIds.npbTeamCode` (a row
 * holds the LATEST code under which its name appears). `name` is the English
 * club name the roster page printed when the code was read; the night compares
 * it with the name the page prints now, and a club whose printed name changed
 * stops and asks (a rename is the operator's call, and a new code is attached by
 * a change here plus the loader, never by the night).
 *
 * A club npb.jp renames or moves gets its new code and name in this list in a
 * PR; the night never writes either.
 */
import { NPB_TEAM_CODE } from "../../../lib/npb/parse";

export type NpbClub = {
  /** The roster page's letter (`rst_<letter>.html`). */
  letter: string;
  /** The club's current seven-digit npb.jp code. */
  code: string;
  /** The English club name its roster page prints. */
  name: string;
};

export const NPB_CLUBS: ReadonlyArray<NpbClub> = [
  { letter: "g", code: "1947001", name: "Yomiuri Giants" },
  { letter: "d", code: "1954001", name: "Chunichi Dragons" },
  { letter: "t", code: "1961001", name: "Hanshin Tigers" },
  { letter: "c", code: "1968001", name: "Hiroshima Toyo Carp" },
  { letter: "s", code: "2006001", name: "Tokyo Yakult Swallows" },
  { letter: "db", code: "2012001", name: "YOKOHAMA DeNA BAYSTARS" },
  { letter: "m", code: "1992001", name: "Chiba Lotte Marines" },
  { letter: "f", code: "2004001", name: "Hokkaido Nippon-Ham Fighters" },
  { letter: "h", code: "2005001", name: "Fukuoka SoftBank Hawks" },
  { letter: "b", code: "2005002", name: "ORIX Buffaloes" },
  { letter: "e", code: "2005003", name: "Tohoku Rakuten Golden Eagles" },
  { letter: "l", code: "2008001", name: "Saitama Seibu Lions" },
];

/** A printed club name, whitespace collapsed, for the comparison with `NpbClub.name`. */
export const sameClubName = (printed: string, club: Pick<NpbClub, "name">): boolean =>
  printed.replace(/\s+/g, " ").trim() === club.name;

/** True when every entry is well formed (a pin for the constant itself). */
export const npbClubsAreWellFormed = (clubs: ReadonlyArray<NpbClub> = NPB_CLUBS): boolean =>
  clubs.length === 12 &&
  new Set(clubs.map((c) => c.letter)).size === clubs.length &&
  new Set(clubs.map((c) => c.code)).size === clubs.length &&
  clubs.every((c) => /^[a-z]{1,2}$/.test(c.letter) && NPB_TEAM_CODE.test(c.code) && c.name.trim() === c.name && c.name !== "");
