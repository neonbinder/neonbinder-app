/**
 * NEO-711 — Drop Team / Drop Number when necessary: who a toggle releases and
 * how many cards it moves. Pure: no title is read or written here.
 */
import { describe, expect, it } from "vitest";
import {
  DROP_NUMBER_STEP,
  DROP_TEAM_STEP,
  QUIET_OFF,
  asksForReason,
  dropChipName,
  dropCount,
  dropCountText,
  isReleased,
  reasonFor,
  releasedRow,
  releasedRows,
  showsDrop,
  type QuietRow,
  type TitleCutReason,
} from "./quiet-steps";

const TITLE = "2024 Topps Chrome Mike Trout RC";

type Row = QuietRow & { other?: boolean };
const cut = (id: string, extra: Partial<Row> = {}): Row => ({
  _id: id,
  listingTitle: TITLE,
  listingTitleTruncated: true,
  ...extra,
});

/** Lost only the team (step 14). */
const teamOnly = (id: string): TitleCutReason => ({
  cardId: id,
  title: TITLE,
  steps: [DROP_TEAM_STEP],
  releasedBy: { team: true, number: false, both: true },
});
/** Lost only the number (step 15). */
const numberOnly = (id: string): TitleCutReason => ({
  cardId: id,
  title: TITLE,
  steps: [DROP_NUMBER_STEP],
  releasedBy: { team: false, number: true, both: true },
});
/** Lost both: leaves only when both are on. */
const both = (id: string): TitleCutReason => ({
  cardId: id,
  title: TITLE,
  steps: [DROP_TEAM_STEP, DROP_NUMBER_STEP],
  releasedBy: { team: false, number: false, both: true },
});
/** Lost something past the line the toggles do not quiet (step 20, a first name). */
const neither = (id: string): TitleCutReason => ({
  cardId: id,
  title: TITLE,
  steps: [DROP_TEAM_STEP, 20],
  releasedBy: { team: false, number: false, both: false },
});

const mapOf = (...reasons: TitleCutReason[]) => new Map(reasons.map((r) => [r.cardId, r]));
/** The walk's membership for these fixtures: the cut flag, or something else on the card. */
const waits = (row: Row) => row.listingTitleTruncated === true || row.other === true;

describe("the step numbers", () => {
  it("are the team's and the number's Tidy Up steps", () => {
    expect(DROP_TEAM_STEP).toBe(14);
    expect(DROP_NUMBER_STEP).toBe(15);
  });
});

describe("asksForReason", () => {
  it("asks about a flagged title that fits", () => {
    expect(asksForReason(cut("a"))).toBe(true);
  });
  it("never about an unflagged card, an empty title or one over 80 (a pink stop)", () => {
    expect(asksForReason(cut("a", { listingTitleTruncated: false }))).toBe(false);
    expect(asksForReason(cut("a", { listingTitleTruncated: undefined }))).toBe(false);
    expect(asksForReason(cut("a", { listingTitle: "" }))).toBe(false);
    expect(asksForReason(cut("a", { listingTitle: "x".repeat(81) }))).toBe(false);
    expect(asksForReason(cut("a", { listingTitle: "x".repeat(80) }))).toBe(true);
  });
});

describe("reasonFor", () => {
  it("answers for the title the card carries now, and nothing once it changes", () => {
    const reasons = mapOf(teamOnly("a"));
    expect(reasonFor(cut("a"), reasons)).toEqual(teamOnly("a"));
    expect(reasonFor(cut("a", { listingTitle: "A title typed by hand" }), reasons)).toBeUndefined();
    expect(reasonFor(cut("b"), reasons)).toBeUndefined();
  });
});

describe("isReleased", () => {
  it("Drop Team releases a card that lost only its team", () => {
    expect(isReleased(cut("a"), teamOnly("a"), { team: true, number: false })).toBe(true);
    expect(isReleased(cut("a"), teamOnly("a"), { team: false, number: true })).toBe(false);
    expect(isReleased(cut("a"), teamOnly("a"), QUIET_OFF)).toBe(false);
  });

  it("Drop Number releases a card that lost only its number", () => {
    expect(isReleased(cut("a"), numberOnly("a"), { team: false, number: true })).toBe(true);
    expect(isReleased(cut("a"), numberOnly("a"), { team: true, number: false })).toBe(false);
  });

  it("a card that lost both leaves only when both are on", () => {
    expect(isReleased(cut("a"), both("a"), { team: true, number: false })).toBe(false);
    expect(isReleased(cut("a"), both("a"), { team: false, number: true })).toBe(false);
    expect(isReleased(cut("a"), both("a"), { team: true, number: true })).toBe(true);
  });

  it("a card that lost something else as well is never released", () => {
    expect(isReleased(cut("a"), neither("a"), { team: true, number: true })).toBe(false);
  });

  it("an answer about another title, or no answer, releases nothing", () => {
    expect(isReleased(cut("a", { listingTitle: "Something else" }), teamOnly("a"), { team: true, number: true })).toBe(false);
    expect(isReleased(cut("a"), undefined, { team: true, number: true })).toBe(false);
  });
});

describe("releasedRow / releasedRows", () => {
  it("a released card is read without its cut flag; its title is untouched", () => {
    const row = cut("a");
    const read = releasedRow(row, teamOnly("a"), { team: true, number: false });
    expect(read).not.toBe(row);
    expect(read.listingTitleTruncated).toBeUndefined();
    expect(read.listingTitle).toBe(TITLE);
    // The row itself is never changed.
    expect(row.listingTitleTruncated).toBe(true);
  });

  it("a card not released is the very same object", () => {
    const row = cut("a");
    expect(releasedRow(row, teamOnly("a"), QUIET_OFF)).toBe(row);
  });

  it("hands back the same list when nothing is released", () => {
    const rows = [cut("a"), cut("b")];
    expect(releasedRows(rows, mapOf(teamOnly("a")), QUIET_OFF)).toBe(rows);
    expect(releasedRows(rows, mapOf(numberOnly("a")), { team: true, number: false })).toBe(rows);
  });

  it("releases only the cards the toggles reach", () => {
    const rows = [cut("a"), cut("b"), cut("c")];
    const out = releasedRows(rows, mapOf(teamOnly("a"), numberOnly("b"), both("c")), {
      team: true,
      number: false,
    });
    expect(out.map((r) => r.listingTitleTruncated)).toEqual([undefined, true, true]);
    expect(out[1]).toBe(rows[1]);
  });
});

describe("dropCount (D7: the cards the toggle moves)", () => {
  const rows = [cut("t1"), cut("t2"), cut("n1"), cut("b"), cut("x"), cut("pink", { other: true }), cut("none")];
  const reasons = mapOf(teamOnly("t1"), teamOnly("t2"), numberOnly("n1"), both("b"), neither("x"), teamOnly("pink"));

  it("off: the cards it would release, with the other toggle as it is now", () => {
    expect(dropCount(rows, reasons, QUIET_OFF, "team", waits)).toBe(2);
    expect(dropCount(rows, reasons, QUIET_OFF, "number", waits)).toBe(1);
  });

  it("a card that lost both counts for a toggle once the other is on", () => {
    expect(dropCount(rows, reasons, { team: true, number: false }, "number", waits)).toBe(2);
    expect(dropCount(rows, reasons, { team: false, number: true }, "team", waits)).toBe(3);
  });

  it("on: the cards it is releasing (they come back if it is switched off)", () => {
    expect(dropCount(rows, reasons, { team: true, number: false }, "team", waits)).toBe(2);
    expect(dropCount(rows, reasons, { team: true, number: true }, "team", waits)).toBe(3);
    expect(dropCount(rows, reasons, { team: true, number: true }, "number", waits)).toBe(2);
  });

  it("a card still waiting for something else is not counted", () => {
    expect(dropCount([cut("pink", { other: true })], reasons, QUIET_OFF, "team", waits)).toBe(0);
  });

  it("is zero with no answers", () => {
    expect(dropCount(rows, new Map(), QUIET_OFF, "team", waits)).toBe(0);
  });
});

describe("the chips' words", () => {
  it("count in cards, singular at one, zero allowed", () => {
    expect(dropCountText(0)).toBe("(0 cards)");
    expect(dropCountText(1)).toBe("(1 card)");
    expect(dropCountText(14)).toBe("(14 cards)");
    expect(dropChipName("team", 14)).toBe("Drop Team when necessary (14 cards)");
    expect(dropChipName("number", 1)).toBe("Drop Number when necessary (1 card)");
  });

  it("each shows when the card's cut left its step out", () => {
    expect(showsDrop(teamOnly("a"), "team")).toBe(true);
    expect(showsDrop(teamOnly("a"), "number")).toBe(false);
    expect(showsDrop(both("a"), "team")).toBe(true);
    expect(showsDrop(both("a"), "number")).toBe(true);
    expect(showsDrop(undefined, "team")).toBe(false);
  });
});

describe("NEO-711 adversarial: who a toggle releases", () => {
  it("both toggles on release a team-only card and a number-only card alike", () => {
    const on = { team: true, number: true };
    expect(isReleased(cut("a"), teamOnly("a"), on)).toBe(true);
    expect(isReleased(cut("a"), numberOnly("a"), on)).toBe(true);
  });

  it("a card whose title changed since it was asked is never released and never counted", () => {
    const changed = cut("t1", { listingTitle: "2024 Topps Chrome Mike Trout RC Angels" });
    const reasons = mapOf(teamOnly("t1"));
    const on = { team: true, number: false };
    expect(releasedRows([changed], reasons, on)[0]).toBe(changed);
    expect(dropCount([changed], reasons, QUIET_OFF, "team", waits)).toBe(0);
  });

  it("a card no longer flagged, or whose title is over 80, is left exactly as it is", () => {
    const unflagged = cut("a", { listingTitleTruncated: undefined });
    const long = cut("b", { listingTitle: "x".repeat(81) });
    const reasons = new Map([
      ["a", teamOnly("a")],
      ["b", { ...teamOnly("b"), title: "x".repeat(81) }],
    ]);
    const on = { team: true, number: true };
    expect(releasedRow(unflagged, reasons.get("a"), on)).toBe(unflagged);
    expect(releasedRow(long, reasons.get("b"), on)).toBe(long);
    expect(dropCount([unflagged, long], reasons, QUIET_OFF, "team", waits)).toBe(0);
  });

  it("a pink card released from its cut keeps every other field and still waits", () => {
    const pink = cut("pink", { other: true });
    const read = releasedRow(pink, teamOnly("pink"), { team: true, number: false });
    expect(read).toEqual({ _id: "pink", listingTitle: TITLE, other: true });
    expect(waits(read)).toBe(true);
  });

  it("a released row keeps selectorOptionId, printRun and attributes; only the cut flag goes", () => {
    type Full = QuietRow & { selectorOptionId: string; printRun: number; attributes: string[] };
    const full: Full = {
      ...cut("a"),
      selectorOptionId: "opt-1",
      printRun: 99,
      attributes: ["Refractor", "/99"],
    };
    const read = releasedRow(full, teamOnly("a"), { team: true, number: false });
    expect(read).not.toBe(full);
    expect(read).toEqual({
      _id: "a",
      listingTitle: TITLE,
      selectorOptionId: "opt-1",
      printRun: 99,
      attributes: ["Refractor", "/99"],
    });
    expect("listingTitleTruncated" in read).toBe(false);
  });

  it("a card cut at step 14 that still carries a print-run mismatch counts 0 for Drop Team", () => {
    // NEO-710: the print-run item keeps the card in Tidy Up after its cut is released.
    type Run = QuietRow & { printRun: number };
    const SET_RUN = 99;
    const waitsRun = (row: Run) => row.listingTitleTruncated === true || row.printRun !== SET_RUN;
    const mismatch: Run = { ...cut("m"), printRun: 25 };
    const matching: Run = { ...cut("ok"), printRun: SET_RUN };
    const reasons = mapOf(teamOnly("m"), teamOnly("ok"));
    // The released mismatch card still waits, so it does not move; the matching one does.
    expect(waitsRun(releasedRow(mismatch, teamOnly("m"), { team: true, number: false }))).toBe(true);
    expect(dropCount([mismatch], reasons, QUIET_OFF, "team", waitsRun)).toBe(0);
    expect(dropCount([mismatch, matching], reasons, QUIET_OFF, "team", waitsRun)).toBe(1);
  });

  it("Drop Number alone never counts a team-only card, nor Drop Team a number-only one", () => {
    expect(dropCount([cut("t1")], mapOf(teamOnly("t1")), QUIET_OFF, "number", waits)).toBe(0);
    expect(dropCount([cut("n1")], mapOf(numberOnly("n1")), QUIET_OFF, "team", waits)).toBe(0);
  });
});
