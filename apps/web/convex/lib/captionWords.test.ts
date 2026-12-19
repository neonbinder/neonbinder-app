import { describe, expect, test } from "vitest";
import { normalizeCaptionShort } from "./captionWords";

/** NEO-856 — what a caption's short text keeps of what was typed. */
describe("normalizeCaptionShort", () => {
  test("trims and keeps a plain short text as typed", () => {
    expect(normalizeCaptionShort("  DK ")).toEqual({ ok: true, short: "DK" });
  });

  test("a run of spaces inside is one space", () => {
    expect(normalizeCaptionShort("Dia   King")).toEqual({ ok: true, short: "Dia King" });
    expect(normalizeCaptionShort("Dia\u00a0\u00a0King")).toEqual({ ok: true, short: "Dia King" });
  });

  test("the length limit counts the collapsed text", () => {
    expect(normalizeCaptionShort("aaaaaaa        bbbbbbb")).toEqual({ ok: true, short: "aaaaaaa bbbbbbb" });
    expect(normalizeCaptionShort("aaaaaaaa bbbbbbbb")).toEqual({
      ok: false,
      message: "The short text is at most 15 characters.",
    });
  });

  test("a line break or tab is still refused, not turned into a space", () => {
    expect(normalizeCaptionShort("D\nK")).toEqual({
      ok: false,
      message: "The short text can't hold line breaks or control characters.",
    });
    expect(normalizeCaptionShort("D\tK").ok).toBe(false);
  });

  test("blank is refused", () => {
    expect(normalizeCaptionShort("   ")).toEqual({ ok: false, message: "The short text can't be blank." });
  });
});
