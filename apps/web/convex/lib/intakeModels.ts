/**
 * NEO-939 — the contract of the three card identification routes on the
 * preprocess service (`/read-card-pair`, `/check-version`, `/border-values`;
 * `services/preprocess/app/identify.py` and `main.py` are the truth), and the
 * recorded answers a test deployment may give in their place.
 *
 * Pure: the calls are in `adapters/preprocess.ts` ("use node"). Everything a
 * route answers is untrusted and is narrowed here before anything uses it, and
 * nothing printed on a card is ever an instruction.
 */

import { v, type Infer } from "convex/values";
import { cleanseExternalName } from "../../lib/entities/cleanse-name";
import type { intakePairReadValidator } from "../schema";
import type { IntakeModelAnswer } from "./intakeVerdict";

// The service's own limits (`app/main.py`, `app/identify.py`).
export const MIN_CHECK_VERSIONS = 2;
export const MAX_CHECK_VERSIONS = 150;
export const MAX_VERSION_KEY_CHARS = 128;
export const MAX_VERSION_LABEL_CHARS = 300;
export const MAX_CHECK_REFERENCES = 8;
export const MAX_CHECK_REFERENCE_BYTES = 24 * 1024 * 1024;
export const MAX_READ_TEXT_CHARS = 300;
export const MAX_READ_NAMES = 50;
export const BORDER_VALUE_COUNT = 12;
/** What a version check answers when no listed version was chosen. */
export const UNSURE_VERSION = "unsure";

export type CheckTier = "haiku" | "sonnet";

/**
 * Why a call gave no answer. `code` is the service's `error_code` or one of
 * ours: never the service's own words, and never something to show a collector.
 * `retryable` says whether the same call may succeed later.
 */
export type PreprocessFailure = { retryable: boolean; code: string };
export type PreprocessResult<T> = { ok: true; value: T } | { ok: false; failure: PreprocessFailure };

export function preprocessFailure(code: string, retryable: boolean): { ok: false; failure: PreprocessFailure } {
  return { ok: false, failure: { code, retryable } };
}

/** A scanned pair, named the way the routes name it. */
export type CardPair = {
  jobId: string;
  userId: string;
  frontIndex: number;
  backIndex: number;
  /** A side edited by hand is read from that edit, never the automatic crop. */
  frontEditVersion?: number;
  backEditVersion?: number;
};

export type CardPairRead = {
  read: Infer<typeof intakePairReadValidator>;
  border: number[];
};

export type CheckVersionOption = { key: string; label: string };
export type ReferenceContentType = "image/jpeg" | "image/png" | "image/webp";
export type CheckVersionReference = {
  key: string;
  image: Uint8Array<ArrayBuffer>;
  contentType: ReferenceContentType;
};

export type CheckVersionAnswer = {
  /** A key that was sent, or null for unsure. */
  versionKey: string | null;
  /** 0 to 100, the model's own number. */
  sure: number;
  runnerUpKey: string | null;
};

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The service counts code points, not UTF-16 units. */
function chars(value: string): number {
  return [...value].length;
}

/** A text field: null or a bounded string. `undefined` here means "not readable". */
function textField(value: unknown): { text?: string } | undefined {
  if (value === null) return {};
  if (typeof value !== "string" || chars(value) > MAX_READ_TEXT_CHARS) return undefined;
  return value === "" ? {} : { text: value };
}

export function parseBorderValues(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== BORDER_VALUE_COUNT) return null;
  return value.every((n): n is number => typeof n === "number" && Number.isFinite(n)) ? value : null;
}

/** `/read-card-pair`'s answer, or null when any part of it is not as promised. */
export function parseReadCardPairResponse(raw: unknown): CardPairRead | null {
  if (!isObject(raw)) return null;
  const border = parseBorderValues(raw.border);
  if (!border) return null;

  const names = raw.names;
  if (!Array.isArray(names) || names.length > MAX_READ_NAMES) return null;
  if (!names.every((n): n is string => typeof n === "string" && chars(n) <= MAX_READ_TEXT_CHARS)) return null;

  const read: CardPairRead["read"] = {
    names: names.map((n) => cleanseExternalName(n)).filter((n) => n !== ""),
  };
  const fields = [
    ["cardNumber", raw.card_number],
    ["copyrightYear", raw.copyright_year],
    ["setText", raw.set_text],
    ["insertTitle", raw.insert_title],
    ["serial", raw.serial],
  ] as const;
  for (const [name, value] of fields) {
    const field = textField(value);
    if (!field) return null;
    if (field.text !== undefined) read[name] = field.text;
  }
  return { read, border };
}

/**
 * `/check-version`'s answer against the keys that were sent, or null when any
 * part of it is not as promised (a key nobody sent included).
 */
export function parseCheckVersionResponse(
  raw: unknown,
  sentKeys: ReadonlySet<string>,
): CheckVersionAnswer | null {
  if (!isObject(raw)) return null;
  const { version, sure, runner_up: runnerUp } = raw;
  if (typeof version !== "string" || (version !== UNSURE_VERSION && !sentKeys.has(version))) return null;
  if (typeof sure !== "number" || !Number.isFinite(sure) || sure < 0 || sure > 100) return null;
  if (runnerUp !== null && (typeof runnerUp !== "string" || !sentKeys.has(runnerUp))) return null;
  return { versionKey: version === UNSURE_VERSION ? null : version, sure, runnerUpKey: runnerUp };
}

// ---------------------------------------------------------------------------
// The version check's request
// ---------------------------------------------------------------------------

/** The characters the service refuses in a label: it must be one line of text. */
const LABEL_REFUSED = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/** Whether the service would take this list; checked before anything is sent. */
export function checkVersionRequestProblem(
  versions: ReadonlyArray<CheckVersionOption>,
  references: ReadonlyArray<CheckVersionReference>,
): "VERSION_COUNT" | "VERSION_KEY" | "VERSION_LABEL" | "REFERENCE_COUNT" | "REFERENCE_KEY" | "REFERENCE_BYTES" | null {
  if (versions.length < MIN_CHECK_VERSIONS || versions.length > MAX_CHECK_VERSIONS) return "VERSION_COUNT";
  const keys = new Set<string>();
  for (const { key, label } of versions) {
    if (!key || chars(key) > MAX_VERSION_KEY_CHARS || key === UNSURE_VERSION || keys.has(key)) return "VERSION_KEY";
    keys.add(key);
    if (!label.trim() || chars(label) > MAX_VERSION_LABEL_CHARS || LABEL_REFUSED.test(label)) return "VERSION_LABEL";
  }
  if (references.length > MAX_CHECK_REFERENCES) return "REFERENCE_COUNT";
  if (references.some((r) => !keys.has(r.key))) return "REFERENCE_KEY";
  if (references.reduce((sum, r) => sum + r.image.byteLength, 0) > MAX_CHECK_REFERENCE_BYTES) {
    return "REFERENCE_BYTES";
  }
  return null;
}

/**
 * The versions of one card as a check is asked about them: shuffled (the model
 * reads them in the order given), under keys that say nothing, with each
 * reference renamed to match. `toModelAnswer` turns the route's answer back
 * into version ids for `lib/intakeVerdict.ts`. A reference for a version that
 * is not listed is left out.
 *
 * `random` returns [0, 1) and is injectable for tests.
 */
export function shuffleVersions(
  versions: ReadonlyArray<{ versionId: string; label: string }>,
  references: ReadonlyArray<{
    versionId: string;
    image: Uint8Array<ArrayBuffer>;
    contentType: ReferenceContentType;
  }> = [],
  random: () => number = Math.random,
): {
  versions: CheckVersionOption[];
  references: CheckVersionReference[];
  toModelAnswer: (answer: CheckVersionAnswer) => IntakeModelAnswer;
} {
  const order = [...versions];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const idOfKey = new Map<string, string>();
  const keyOfId = new Map<string, string>();
  const options = order.map(({ versionId, label }, i) => {
    const key = `k${i + 1}`;
    idOfKey.set(key, versionId);
    keyOfId.set(versionId, key);
    return { key, label };
  });
  return {
    versions: options,
    references: references.flatMap(({ versionId, image, contentType }) => {
      const key = keyOfId.get(versionId);
      return key ? [{ key, image, contentType }] : [];
    }),
    toModelAnswer: ({ versionKey, sure, runnerUpKey }) => ({
      versionId: (versionKey && idOfKey.get(versionKey)) || null,
      sure,
      runnerUpId: (runnerUpKey && idOfKey.get(runnerUpKey)) || null,
    }),
  };
}

// ---------------------------------------------------------------------------
// Recorded answers (test deployments only)
// ---------------------------------------------------------------------------

const recordedTextValidator = v.optional(v.union(v.string(), v.null()));

const recordedCheckValidator = v.object({
  /** A version's label (exact, or a part only one label has), or "unsure". */
  version: v.string(),
  sure: v.number(),
  /** A label, matched the same way. */
  runner_up: recordedTextValidator,
});

/** One pair's recorded answers, in the routes' own wire shape. */
export const intakeRecordingValidator = v.object({
  read: v.object({
    card_number: recordedTextValidator,
    names: v.array(v.string()),
    copyright_year: recordedTextValidator,
    set_text: recordedTextValidator,
    insert_title: recordedTextValidator,
    serial: recordedTextValidator,
    border: v.array(v.number()),
  }),
  haiku: v.optional(recordedCheckValidator),
  sonnet: v.optional(recordedCheckValidator),
});

export type IntakeRecording = Infer<typeof intakeRecordingValidator>;

const RECORDING_FILE_RE = /(?:^|\/)nb-recording~([A-Za-z0-9;_-]{1,64})~/;

/** What a spec puts at the start of the front photo's file name. */
export function intakeRecordingFilePrefix(storageId: string): string {
  return `nb-recording~${storageId}~`;
}

/** The recording a photo's file name asks for, or null when it asks for none. */
export function intakeRecordingIdOf(originalName: string): string | null {
  return RECORDING_FILE_RE.exec(originalName)?.[1] ?? null;
}

/** A recorded read, through the same narrowing a live answer gets. */
export function recordedReadResponse(recording: IntakeRecording): CardPairRead | null {
  const { read } = recording;
  return parseReadCardPairResponse({
    card_number: read.card_number ?? null,
    names: read.names,
    copyright_year: read.copyright_year ?? null,
    set_text: read.set_text ?? null,
    insert_title: read.insert_title ?? null,
    serial: read.serial ?? null,
    border: read.border,
  });
}

/** The one listed version a recorded label names, or null when not exactly one. */
function recordedKey(label: string, versions: ReadonlyArray<CheckVersionOption>): string | null {
  const want = label.trim().toLowerCase();
  if (!want) return null;
  const exact = versions.filter((o) => o.label.trim().toLowerCase() === want);
  const hits = exact.length > 0 ? exact : versions.filter((o) => o.label.toLowerCase().includes(want));
  return hits.length === 1 ? hits[0].key : null;
}

/**
 * A recorded check as the route would have answered it for these versions.
 * Null when a recorded label does not name exactly one of them.
 */
export function recordedCheckResponse(
  recorded: NonNullable<IntakeRecording["haiku"]>,
  versions: ReadonlyArray<CheckVersionOption>,
): CheckVersionAnswer | null {
  const version = recorded.version === UNSURE_VERSION ? UNSURE_VERSION : recordedKey(recorded.version, versions);
  const runnerUp = recorded.runner_up ? recordedKey(recorded.runner_up, versions) : null;
  if (version === null || (recorded.runner_up && runnerUp === null)) return null;
  return parseCheckVersionResponse(
    { version, sure: recorded.sure, runner_up: runnerUp },
    new Set(versions.map((o) => o.key)),
  );
}

/** A stored recording's JSON, or null when it is not one. */
export function parseIntakeRecording(text: string): IntakeRecording | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw) || !isObject(raw.read) || !Array.isArray(raw.read.names)) return null;
  const checks = [raw.haiku, raw.sonnet];
  if (checks.some((c) => c !== undefined && !(isObject(c) && typeof c.version === "string"))) return null;
  return raw as IntakeRecording;
}
