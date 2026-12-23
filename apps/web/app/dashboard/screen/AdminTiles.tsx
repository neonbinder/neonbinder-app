import { Link } from "react-router";
import { RailHeading } from "./bits";
import { Pending, PendingLine } from "./Skeleton";
import {
  MLB_REVIEW_PLAYERS_HREF,
  MLB_REVIEW_TEAMS_HREF,
  useMlbReviewCounts,
  type MlbReviewCount,
} from "./mlbReview";
import { SETS_TO_BUILD_HREF, useSetsToBuildCount } from "./setsToBuild";

const HEADING_ID = "cb-admin-todo-heading";

/**
 * An admin's to-do on the dashboard, as tiles that are actions, in one section
 * (NEO-853; it was an MLB sync section and a sets tile apart):
 *
 *   - Players and Teams (NEO-677): what the nightly MLB sync left to review on
 *     Catalog → Players and Catalog → Teams, each opening its screen with "Needs
 *     review" on;
 *   - sets to build (NEO-780): how many sets are still to build, opening
 *     /catalog/sets-to-build.
 *
 * Only the tiles that exist are drawn, left to right in that order, and they
 * wrap onto another line only when they do not fit. A tile with nothing to do
 * is not drawn and holds no column. A non-admin and the demo (no provider)
 * draw nothing, heading included. While an admin's counts are still being
 * read (NEO-845) a blank tile stands for each count still unknown, under a
 * blank heading, so a tile that resolves to nothing moves only its neighbours.
 */

interface Tile {
  key: string;
  to: string;
  title: string;
  note: string;
  /** Static class strings, so Tailwind sees them. */
  tone: "blue" | "orange";
}

const TONE = {
  blue: { edge: "hover:border-neon-blue", note: "text-neon-blue-text" },
  orange: { edge: "hover:border-neon-orange", note: "text-neon-orange-text" },
} as const;

/** A blank tile; `wide` is drawn from `sm` up only, so a phone stacks two blanks, not three. */
type Slot = Tile | "pending" | "pending-wide";

/** A tile's share of the line: grows from 14rem to 20rem, so the next one wraps only when 14rem is not left for it. A phone's fills the line. */
const CELL = "min-w-0 grow basis-56 sm:max-w-80";

function reviewTile(key: string, title: string, to: string, c: MlbReviewCount | undefined): Tile[] {
  if (!c || c.count <= 0) return [];
  return [{ key, to, title, note: `${c.count.toLocaleString("en-US")}${c.capped ? "+" : ""} to review`, tone: "blue" }];
}

export default function AdminTiles() {
  const mlb = useMlbReviewCounts();
  const sets = useSetsToBuildCount();
  if (!mlb && !sets) return null;

  const slots: Slot[] = [];
  if (mlb?.loading) slots.push("pending", "pending-wide");
  else if (mlb) {
    slots.push(
      ...reviewTile("players", "MLB players", MLB_REVIEW_PLAYERS_HREF, mlb.players),
      ...reviewTile("teams", "MLB teams", MLB_REVIEW_TEAMS_HREF, mlb.teams),
    );
  }
  if (sets && "loading" in sets) slots.push("pending");
  else if (sets && sets.count > 0) {
    const n = `${sets.count.toLocaleString("en-US")}${sets.truncated ? "+" : ""}`;
    slots.push({
      key: "sets",
      to: SETS_TO_BUILD_HREF,
      title: `${n} ${sets.count === 1 && !sets.truncated ? "set" : "sets"} to build`,
      note: "Open Sets to Build",
      tone: "orange",
    });
  }
  if (slots.length === 0) return null;

  // Only blank tiles so far: nothing to read yet, so the whole section is hidden from a reader, heading included.
  const blank = slots.every((slot) => typeof slot === "string");
  return (
    <section aria-labelledby={blank ? undefined : HEADING_ID} aria-hidden={blank || undefined} className="min-w-0">
      {blank ? <PendingLine className="mb-3 h-7 w-32" /> : <RailHeading id={HEADING_ID}>Admin to-do</RailHeading>}
      <ul className="flex flex-wrap gap-3">
        {slots.map((slot, i) =>
          typeof slot === "string" ? (
            <li key={`pending-${i}`} aria-hidden="true" className={`${CELL} ${slot === "pending-wide" ? "max-sm:hidden" : ""}`}>
              <Pending className="h-full min-h-[5.5rem]" />
            </li>
          ) : (
            <li key={slot.key} className={`flex ${CELL}`}>
              <Link
                to={slot.to}
                className={`shadow-offset group flex min-h-11 min-w-0 flex-1 flex-col gap-1 rounded-2xl border border-rule bg-raised p-4 focus-outline ${TONE[slot.tone].edge}`}
              >
                <span className="text-lg font-bold text-ink [overflow-wrap:anywhere]">{slot.title}</span>{" "}
                <span
                  className={`text-sm font-semibold underline-offset-2 [overflow-wrap:anywhere] group-hover:underline ${TONE[slot.tone].note}`}
                >
                  {slot.note}
                </span>
              </Link>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
