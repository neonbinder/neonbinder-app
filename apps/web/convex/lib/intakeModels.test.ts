/**
 * NEO-939 — the card identification contract: what is accepted from the
 * preprocess service, what is refused before it is asked, the shuffle, and the
 * recorded answers. Every card here is made up.
 */

import { describe, expect, test } from "vitest";
import {
  checkVersionRequestProblem,
  intakeRecordingFilePrefix,
  intakeRecordingIdOf,
  parseCheckVersionResponse,
  parseIntakeRecording,
  parseReadCardPairResponse,
  recordedCheckResponse,
  recordedReadResponse,
  shuffleVersions,
  type CheckVersionReference,
} from "./intakeModels";

const BORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12.5];

const READ = {
  card_number: "T-1",
  names: ["Test Player"],
  copyright_year: "2024",
  set_text: "Example Set",
  insert_title: null,
  serial: "",
  border: BORDER,
  usage: { model: "m", input_tokens: 1, output_tokens: 1 },
};

describe("parseReadCardPairResponse", () => {
  test("narrows a good answer and leaves empty fields out", () => {
    expect(parseReadCardPairResponse(READ)).toEqual({
      read: { cardNumber: "T-1", names: ["Test Player"], copyrightYear: "2024", setText: "Example Set" },
      border: BORDER,
    });
  });

  test("cleanses the names and drops the ones nothing is left of", () => {
    const parsed = parseReadCardPairResponse({ ...READ, names: ["Te\\st  Player", "\u200B"] });
    expect(parsed?.read.names).toEqual(["Test Player"]);
  });

  test.each([
    ["11 border numbers", { border: BORDER.slice(1) }],
    ["13 border numbers", { border: [...BORDER, 1] }],
    ["a border number that is not finite", { border: [...BORDER.slice(1), Infinity] }],
    ["a border number as text", { border: [...BORDER.slice(1), "1"] }],
    ["names that are not a list", { names: "Test Player" }],
    ["too many names", { names: Array.from({ length: 51 }, () => "A") }],
    ["a name that is not text", { names: [1] }],
    ["an over-long name", { names: ["a".repeat(301)] }],
    ["an over-long field", { set_text: "a".repeat(301) }],
    ["a number where text belongs", { card_number: 12 }],
    ["a missing field", { serial: undefined }],
  ])("refuses %s", (_label, change) => {
    expect(parseReadCardPairResponse({ ...READ, ...change })).toBeNull();
  });

  test("counts length in code points, as the service does", () => {
    expect(parseReadCardPairResponse({ ...READ, set_text: "\u{1F600}".repeat(300) })).not.toBeNull();
  });
});

describe("parseCheckVersionResponse", () => {
  const sent = new Set(["k1", "k2"]);

  test("a sent key, with its runner up", () => {
    expect(parseCheckVersionResponse({ version: "k2", sure: 90, runner_up: "k1" }, sent)).toEqual({
      versionKey: "k2",
      sure: 90,
      runnerUpKey: "k1",
    });
  });

  test("unsure is no version", () => {
    expect(parseCheckVersionResponse({ version: "unsure", sure: 0, runner_up: null }, sent)).toEqual({
      versionKey: null,
      sure: 0,
      runnerUpKey: null,
    });
  });

  test.each([
    ["a key nobody sent", { version: "k3" }],
    ["a runner up nobody sent", { runner_up: "k3" }],
    ["sure over 100", { sure: 101 }],
    ["sure under 0", { sure: -1 }],
    ["sure that is not finite", { sure: Number.NaN }],
    ["sure as text", { sure: "90" }],
    ["no version", { version: null }],
  ])("refuses %s", (_label, change) => {
    expect(parseCheckVersionResponse({ version: "k1", sure: 50, runner_up: null, ...change }, sent)).toBeNull();
  });
});

describe("checkVersionRequestProblem", () => {
  const options = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, label: `Version ${i}` }));
  const reference = (key: string, bytes = 1): CheckVersionReference => ({
    key,
    image: new Uint8Array(bytes),
    contentType: "image/jpeg",
  });

  test("takes 2 to 150 versions and up to 8 references", () => {
    expect(checkVersionRequestProblem(options(2), [])).toBeNull();
    expect(
      checkVersionRequestProblem(options(150), Array.from({ length: 8 }, () => reference("k1"))),
    ).toBeNull();
  });

  test.each([
    [1, "VERSION_COUNT"],
    [151, "VERSION_COUNT"],
  ])("refuses %i versions", (n, problem) => {
    expect(checkVersionRequestProblem(options(n), [])).toBe(problem);
  });

  test.each([
    ["an over-long label", "a".repeat(301), "VERSION_LABEL"],
    ["a label of two lines", "Gold\nRefractor", "VERSION_LABEL"],
    ["an invisible character", "Gold\u200B", "VERSION_LABEL"],
    ["a blank label", "  ", "VERSION_LABEL"],
  ])("refuses %s", (_label, label, problem) => {
    expect(checkVersionRequestProblem([...options(1), { key: "x", label }], [])).toBe(problem);
  });

  test("refuses a repeated or reserved key", () => {
    expect(checkVersionRequestProblem([...options(2), { key: "k0", label: "Again" }], [])).toBe("VERSION_KEY");
    expect(checkVersionRequestProblem([...options(1), { key: "unsure", label: "No" }], [])).toBe("VERSION_KEY");
  });

  test("refuses too many references, an unlisted one, and too many bytes", () => {
    expect(checkVersionRequestProblem(options(2), Array.from({ length: 9 }, () => reference("k1")))).toBe(
      "REFERENCE_COUNT",
    );
    expect(checkVersionRequestProblem(options(2), [reference("zz")])).toBe("REFERENCE_KEY");
    const half = 13 * 1024 * 1024;
    expect(checkVersionRequestProblem(options(2), [reference("k0", half), reference("k1", half)])).toBe(
      "REFERENCE_BYTES",
    );
  });
});

describe("shuffleVersions", () => {
  const versions = ["base", "gold", "red"].map((id) => ({ versionId: id, label: `Label ${id}` }));
  const image = new Uint8Array([1]);
  const references = [
    { versionId: "gold", image, contentType: "image/jpeg" as const },
    { versionId: "elsewhere", image, contentType: "image/jpeg" as const },
  ];

  test("orders by the random source and keys by place, so a key says nothing", () => {
    const shuffled = shuffleVersions(versions, references, () => 0);
    expect(shuffled.versions.map((v) => v.label)).toEqual(["Label gold", "Label red", "Label base"]);
    expect(shuffled.versions.map((v) => v.key)).toEqual(["k1", "k2", "k3"]);
    expect(shuffled.references).toEqual([{ key: "k1", image, contentType: "image/jpeg" }]);
  });

  test("maps the answer back to version ids", () => {
    const { toModelAnswer } = shuffleVersions(versions, [], () => 0);
    expect(toModelAnswer({ versionKey: "k3", sure: 91, runnerUpKey: "k1" })).toEqual({
      versionId: "base",
      sure: 91,
      runnerUpId: "gold",
    });
    expect(toModelAnswer({ versionKey: null, sure: 0, runnerUpKey: null })).toEqual({
      versionId: null,
      sure: 0,
      runnerUpId: null,
    });
  });

  test("the last value of the range stays inside the list", () => {
    const shuffled = shuffleVersions(versions, [], () => 0.9999999);
    expect(shuffled.versions.map((v) => v.label)).toEqual(["Label base", "Label gold", "Label red"]);
  });
});

describe("recorded answers", () => {
  const recording = {
    read: { names: ["Test Player"], card_number: "T-1", border: BORDER },
    haiku: { version: "gold", sure: 92, runner_up: "Base" },
  };
  const versions = [
    { key: "k1", label: "Base" },
    { key: "k2", label: "Gold /50" },
    { key: "k3", label: "Gold Wave" },
  ];

  test("the file name carries the recording, and only the marked one", () => {
    const prefix = intakeRecordingFilePrefix("abc123");
    expect(intakeRecordingIdOf(`${prefix}front.jpg`)).toBe("abc123");
    expect(intakeRecordingIdOf(`folder/${prefix}front.jpg`)).toBe("abc123");
    expect(intakeRecordingIdOf("front.jpg")).toBeNull();
    expect(intakeRecordingIdOf("my-nb-recording~abc~front.jpg")).toBeNull();
  });

  test("the read goes through the same narrowing as a live one", () => {
    expect(recordedReadResponse(recording)?.read).toEqual({ cardNumber: "T-1", names: ["Test Player"] });
    expect(recordedReadResponse({ read: { names: [], border: [1] } })).toBeNull();
  });

  test("a label is matched exactly first, then as the one that holds it", () => {
    expect(recordedCheckResponse({ version: "base", sure: 92 }, versions)).toEqual({
      versionKey: "k1",
      sure: 92,
      runnerUpKey: null,
    });
    expect(recordedCheckResponse({ version: "wave", sure: 80, runner_up: "Base" }, versions)).toEqual({
      versionKey: "k3",
      sure: 80,
      runnerUpKey: "k1",
    });
    expect(recordedCheckResponse({ version: "unsure", sure: 10 }, versions)?.versionKey).toBeNull();
  });

  test("a label naming none or two is no answer", () => {
    expect(recordedCheckResponse(recording.haiku, versions)).toBeNull();
    expect(recordedCheckResponse({ version: "Blue", sure: 90 }, versions)).toBeNull();
    expect(recordedCheckResponse({ version: "Base", sure: 90, runner_up: "Blue" }, versions)).toBeNull();
    expect(recordedCheckResponse({ version: "Base", sure: 900 }, versions)).toBeNull();
  });

  test("only a recording parses as one", () => {
    expect(parseIntakeRecording(JSON.stringify(recording))).toEqual(recording);
    expect(parseIntakeRecording("not json")).toBeNull();
    expect(parseIntakeRecording("{}")).toBeNull();
    expect(parseIntakeRecording(JSON.stringify({ ...recording, sonnet: "yes" }))).toBeNull();
  });
});
