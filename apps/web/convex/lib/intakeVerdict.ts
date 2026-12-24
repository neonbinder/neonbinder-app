/**
 * NEO-939 — which version a found card is, and how sure NB may say it is.
 *
 * Pure. Three decisions in order, each returning the next thing to do:
 *
 *   1. {@link decideBeforeModel}: nothing found, the serial number, one version.
 *   2. {@link decideAfterHaiku}: the printed insert name, the border and the bars.
 *   3. {@link decideAfterSonnet}: Sonnet's bar.
 *
 * Model answers are inputs; no call is made here. The rules are a port of the
 * locked matching run behind NEO-939, with two approved changes: the Base bar
 * is 85 and a printed serial number narrows the versions first.
 */

import { variantTypeKind } from "../variantRole";
import type { IntakeThresholds } from "./intakeThresholds";
import { validPrintRun } from "./variantPrintRun";

export interface IntakeVersionCard {
  cardId: string;
  /** The card's own print run. */
  printRun?: number | null;
}

/** One version of the card: a row under the leading set, and its hit cards. */
export interface IntakeVersion {
  versionId: string;
  /** The row's level ("variantType", "insert", "parallel"). */
  level: string;
  /** The row's title. */
  title: string;
  /** The print run the row carries. */
  printRun?: number | null;
  cards: IntakeVersionCard[];
}

/** What the find step came to. */
export type IntakeFound =
  | { kind: "lookupFailed" }
  | { kind: "notFound" }
  | { kind: "tie"; setIds: string[] }
  | { kind: "found"; setId: string; versions: IntakeVersion[] };

export interface IntakeModelAnswer {
  /** The version chosen, or null (or anything not listed) for unsure. */
  versionId: string | null;
  /** 0 to 100. */
  sure: number;
  runnerUpId?: string | null;
}

export type IntakeVerdictBand = "matched" | "likelyBase" | "checkThis";

export type IntakeDecider = "serial" | "single" | "printedName" | "haiku" | "sonnet";

export type IntakeVerdictReason =
  | "lookupFailed" // Check this, with Try again
  | "notFound" // no set
  | "tie" // two or more sets lead together; see `tiedSetIds`
  | "serialDisagrees" // the serial's run is no listed version's
  | "serialUnconfirmed" // the serial left one version, and its run is unknown
  | "serial" // one version has the serial's run, and no run is unknown
  | "singleVersion" // only one version to be
  | "printedName" // Haiku said Base, but the card prints one insert's name
  | "confident" // the model's answer met its bar
  | "baseLessSure" // Base, between the two Base bars
  | "unsure"; // Sonnet did not meet its bar

export interface IntakeVerdict {
  band: IntakeVerdictBand;
  /** Null when nothing was decided without or by a model. */
  decidedBy: IntakeDecider | null;
  reason: IntakeVerdictReason;
  /** The model's number, when a model's answer decided. */
  sure: number | null;
  /** The chosen version; null on Check this. */
  versionId: string | null;
  /** On Check this, the best guess: Sonnet's, or an unconfirmed survivor. */
  guessVersionId: string | null;
  runnerUpVersionId: string | null;
  /** The versions still possible. */
  versions: IntakeVersion[];
  tiedSetIds: string[];
}

export type IntakeStep =
  | { kind: "needsHaiku"; versions: IntakeVersion[] }
  | { kind: "needsSonnet"; versions: IntakeVersion[] }
  | { kind: "done"; verdict: IntakeVerdict };

export type IntakeDoneStep = Extract<IntakeStep, { kind: "done" }>;

export type IntakeVerdictThresholds = Pick<
  IntakeThresholds,
  | "baseBar"
  | "likelyBaseBar"
  | "otherBar"
  | "sonnetBar"
  | "borderMaxDistance"
  | "noBaseScan"
  | "noBaseScanOtherBar"
  | "noBaseScanSonnetBar"
>;

function done(
  verdict: Pick<IntakeVerdict, "band" | "reason"> & Partial<IntakeVerdict>,
): IntakeDoneStep {
  return {
    kind: "done",
    verdict: {
      decidedBy: null,
      sure: null,
      versionId: null,
      guessVersionId: null,
      runnerUpVersionId: null,
      versions: [],
      tiedSetIds: [],
      ...verdict,
    },
  };
}

// ---------------------------------------------------------------------------
// Serial number
// ---------------------------------------------------------------------------

export interface IntakeSerial {
  copy: number;
  printRun: number;
}

/**
 * A printed serial, digits/digits and nothing else: "57/299" is one,
 * "Production Run: 125" is not.
 */
export function parseSerial(serial: string | null | undefined): IntakeSerial | null {
  const match = /^(\d+)\/(\d+)$/.exec((serial ?? "").trim());
  if (!match) return null;
  const printRun = validPrintRun(Number(match[2]));
  return printRun === undefined ? null : { copy: Number(match[1]), printRun };
}

/** A version against a serial's run. A card's run is its own, else its row's. */
function runAgreement(
  version: IntakeVersion,
  printRun: number,
): "same" | "unknown" | "different" {
  const cards = version.cards.length > 0 ? version.cards : [{ printRun: null }];
  const runs = cards.map(
    (card) =>
      validPrintRun(card.printRun ?? undefined) ??
      validPrintRun(version.printRun ?? undefined),
  );
  if (runs.includes(printRun)) return "same";
  return runs.includes(undefined) ? "unknown" : "different";
}

/** Drop every version whose known run differs; unknown runs stay. */
export function narrowByPrintRun(
  versions: ReadonlyArray<IntakeVersion>,
  printRun: number,
): IntakeVersion[] {
  return versions.filter((v) => runAgreement(v, printRun) !== "different");
}

export function decideBeforeModel(
  found: IntakeFound,
  serial: string | null | undefined,
): IntakeStep {
  if (found.kind === "lookupFailed") {
    return done({ band: "checkThis", reason: "lookupFailed" });
  }
  if (found.kind === "tie") {
    return done({ band: "checkThis", reason: "tie", tiedSetIds: found.setIds });
  }
  if (found.kind === "notFound" || found.versions.length === 0) {
    return done({ band: "checkThis", reason: "notFound" });
  }

  const parsed = parseSerial(serial);
  const versions = parsed
    ? narrowByPrintRun(found.versions, parsed.printRun)
    : found.versions;
  if (versions.length === 0) {
    return done({
      band: "checkThis",
      reason: "serialDisagrees",
      versions: found.versions,
    });
  }
  if (versions.length > 1) return { kind: "needsHaiku", versions };

  const bySerial =
    parsed !== null && runAgreement(versions[0], parsed.printRun) === "same";
  // The serial ruled versions out but nothing confirms the one left: NB often
  // has no run for the Base, which a numbered parallel would then pass as.
  if (!bySerial && versions.length < found.versions.length) {
    return done({
      band: "checkThis",
      reason: "serialUnconfirmed",
      guessVersionId: versions[0].versionId,
      versions,
    });
  }
  return done({
    band: "matched",
    decidedBy: bySerial ? "serial" : "single",
    reason: bySerial ? "serial" : "singleVersion",
    versionId: versions[0].versionId,
    versions,
  });
}

// ---------------------------------------------------------------------------
// After a model answer
// ---------------------------------------------------------------------------

/**
 * The set's Base: its Base-kind variant type, read through `variantRole`. A
 * Base row that carries a print run is judged as any other version.
 */
export function isBaseVersion(version: IntakeVersion): boolean {
  return (
    version.level === "variantType" &&
    variantTypeKind({ value: version.title }) === "base" &&
    validPrintRun(version.printRun ?? undefined) === undefined
  );
}

function printedForm(text: string | null | undefined): string {
  return (text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The one listed insert whose name (over 3 characters) is printed, as whole
 * words, in the read set wording plus insert title. None or several is null.
 */
export function printedInsertVersion(
  versions: ReadonlyArray<IntakeVersion>,
  setText: string | null | undefined,
  insertTitle: string | null | undefined,
): IntakeVersion | null {
  const printed = ` ${printedForm(setText)} ${printedForm(insertTitle)} `;
  const named = versions.filter((v) => {
    if (v.level !== "insert") return false;
    const name = printedForm(v.title);
    return name.length > 3 && printed.includes(` ${name} `);
  });
  return named.length === 1 ? named[0] : null;
}

function listedId(
  versions: ReadonlyArray<IntakeVersion>,
  id: string | null | undefined,
): string | null {
  return versions.some((v) => v.versionId === id) ? (id as string) : null;
}

function sureOf(answer: IntakeModelAnswer): number {
  return Number.isFinite(answer.sure) ? answer.sure : 0;
}

/**
 * Haiku's answer. `borderDistance` is `smallestBorderDistance` over the set's
 * confirmed Base scans; null means the set has none, and the border check is
 * skipped under the `noBaseScan` setting.
 */
export function decideAfterHaiku(input: {
  versions: IntakeVersion[];
  answer: IntakeModelAnswer;
  setText: string | null | undefined;
  insertTitle: string | null | undefined;
  borderDistance: number | null;
  thresholds: IntakeVerdictThresholds;
}): IntakeStep {
  const { versions, answer, borderDistance, thresholds } = input;
  const versionId = listedId(versions, answer.versionId);
  const chosen = versions.find((v) => v.versionId === versionId);
  const sure = sureOf(answer);
  const noBaseScan = borderDistance === null;
  const accept = (
    band: IntakeVerdictBand,
    reason: IntakeVerdictReason,
  ): IntakeDoneStep =>
    done({
      band,
      reason,
      decidedBy: "haiku",
      sure,
      versionId,
      runnerUpVersionId: listedId(versions, answer.runnerUpId),
      versions,
    });

  if (chosen && isBaseVersion(chosen)) {
    const named = printedInsertVersion(versions, input.setText, input.insertTitle);
    if (named) {
      return done({
        band: "matched",
        reason: "printedName",
        decidedBy: "printedName",
        versionId: named.versionId,
        versions,
      });
    }
    const askSonnet = noBaseScan && thresholds.noBaseScan === "sonnet";
    const borderAgrees =
      borderDistance === null || borderDistance <= thresholds.borderMaxDistance;
    if (!askSonnet && borderAgrees) {
      const capped = noBaseScan && thresholds.noBaseScan === "likelyBase";
      if (!capped && sure >= thresholds.baseBar) return accept("matched", "confident");
      if (sure >= thresholds.likelyBaseBar) return accept("likelyBase", "baseLessSure");
    }
  } else if (chosen) {
    const bar =
      (noBaseScan ? thresholds.noBaseScanOtherBar : null) ?? thresholds.otherBar;
    if (sure >= bar) return accept("matched", "confident");
  }
  return { kind: "needsSonnet", versions };
}

export function decideAfterSonnet(input: {
  versions: IntakeVersion[];
  answer: IntakeModelAnswer;
  borderDistance: number | null;
  thresholds: IntakeVerdictThresholds;
}): IntakeDoneStep {
  const { versions, answer, borderDistance, thresholds } = input;
  const versionId = listedId(versions, answer.versionId);
  const sure = sureOf(answer);
  const bar =
    (borderDistance === null ? thresholds.noBaseScanSonnetBar : null) ??
    thresholds.sonnetBar;
  const matched = versionId !== null && sure >= bar;
  return done({
    band: matched ? "matched" : "checkThis",
    reason: matched ? "confident" : "unsure",
    decidedBy: "sonnet",
    sure,
    versionId: matched ? versionId : null,
    guessVersionId: matched ? null : versionId,
    runnerUpVersionId: listedId(versions, answer.runnerUpId),
    versions,
  });
}
