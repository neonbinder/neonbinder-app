/** NEO-1033: invented names only. */
import { describe, expect, test } from "vitest";
import { cflPlayerName, titleCaseSurname } from "./names";

describe("titleCaseSurname", () => {
  test.each([
    ["FERRENT", "Ferrent"],
    ["MCQUILL", "McQuill"],
    ["O'FERRENT", "O'Ferrent"],
    ["O’FERRENT", "O’Ferrent"],
    ["QUILL-FERRENT", "Quill-Ferrent"],
    ["MCQUILL-FERRENT", "McQuill-Ferrent"],
    ["O'QUILL-FERRENT", "O'Quill-Ferrent"],
    ["QUILL FERRENT", "Quill Ferrent"],
    ["FERRENTÉ", "Ferrenté"],
    ["FERRENT JR", "Ferrent Jr"],
    ["FERRENT JR.", "Ferrent Jr."],
    ["FERRENT SR", "Ferrent Sr"],
    ["FERRENT II", "Ferrent II"],
    ["FERRENT III", "Ferrent III"],
    ["FERRENT IV", "Ferrent IV"],
    ["MCQUILL SR.", "McQuill Sr."],
    ["QUILL-FERRENT III", "Quill-Ferrent III"],
    ["MacQUILL", "MacQuill"],
    ["McFERRENT", "McFerrent"],
    ["FERRENT Jr.", "Ferrent Jr."],
    ["FERRENT Sr", "Ferrent Sr"],
    ["McQUILL-FERRENT Jr", "McQuill-Ferrent Jr"],
    ["MacQUILL III", "MacQuill III"],
  ])("%s -> %s", (printed, expected) => {
    expect(titleCaseSurname(printed)).toBe(expected);
  });

  test("in all capitals only Mc and O' take a second capital; a MAC or DE name gets one", () => {
    expect(titleCaseSurname("MACQUILL")).toBe("Macquill");
    expect(titleCaseSurname("DEFERRENT")).toBe("Deferrent");
    expect(titleCaseSurname("QU'ILL")).toBe("Qu'ill");
  });

  test("a suffix is only one after another word", () => {
    expect(titleCaseSurname("IVERRENT")).toBe("Iverrent");
    expect(titleCaseSurname("II")).toBe("Ii");
  });

  test("a mixed-case surname stays as printed", () => {
    for (const printed of [
      "Ferrent",
      "McQuill",
      "MacQuill",
      "Mack",
      "DeQuill",
      "DeShawn-Quill",
      "Ferrent Jr",
      "Ferrent III",
      "MCQUILL-Ferrent",
      "Jr",
      "ferrent",
    ]) {
      expect(titleCaseSurname(printed)).toBe(printed);
    }
  });
});

describe("cflPlayerName", () => {
  test("first then last; the first name stays as printed", () => {
    expect(cflPlayerName("Q.J.", "FERRENT")).toBe("Q.J. Ferrent");
    expect(cflPlayerName("AbeQuill", "Ferrent")).toBe("AbeQuill Ferrent");
  });

  test("both parts are cleansed", () => {
    expect(cflPlayerName("  Abe\u200B ", " QUILL   FERRENT ")).toBe("Abe Quill Ferrent");
  });

  test("a lone surrogate in either part is no name", () => {
    expect(cflPlayerName("Ab\uD800e", "Ferrent")).toBeNull();
    expect(cflPlayerName("Abe", "FERRENT\uDC00")).toBeNull();
    expect(cflPlayerName("Abe", "\uDC00\uD800")).toBeNull();
  });

  test("a whole surrogate pair is well-formed text", () => {
    expect(cflPlayerName("Abe", "Ferrent\u{1F3C8}")).toBe("Abe Ferrent\u{1F3C8}");
  });

  test("a missing, empty or non-text part is no name", () => {
    expect(cflPlayerName("Abe", "")).toBeNull();
    expect(cflPlayerName(" ", "Ferrent")).toBeNull();
    expect(cflPlayerName("Abe", null)).toBeNull();
    expect(cflPlayerName(undefined, "Ferrent")).toBeNull();
    expect(cflPlayerName(7, "Ferrent")).toBeNull();
  });
});
