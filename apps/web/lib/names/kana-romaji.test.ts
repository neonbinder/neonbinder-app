import { describe, expect, test } from "vitest";
import { romanizeKanaName } from "./kana-romaji";

const name = (kana: string): string | undefined => romanizeKanaName(kana)?.name;

describe("romanizeKanaName: order and the plan's cases", () => {
  test("family・given becomes Given Family", () => {
    expect(name("あらかわ・しょうじ")).toBe("Shoji Arakawa");
    expect(name("あべ・しょうた")).toBe("Shota Abe");
  });

  test("a long vowel is dropped from the name", () => {
    expect(name("さとう・たかし")).toBe("Takashi Sato");
    expect(name("おおたに・しょうへい")).toBe("Shohei Otani");
    expect(name("ゆうき")).toBe("Yuki");
  });

  test("う before a vowel kana is its own syllable", () => {
    expect(name("いのうえ・あきら")).toBe("Akira Inoue");
  });

  test("う before い is a long vowel and is dropped: こういち, しょういち, りょういち", () => {
    expect(name("おかだ・こういちろう")).toBe("Koichiro Okada");
    expect(name("いしづか・しょういちろう")).toBe("Shoichiro Ishizuka");
    expect(name("かわ・りょういち")).toBe("Ryoichi Kawa");
    expect(name("そういち")).toBe("Soichi");
  });

  test("う before え, お or あ after an o-sound stays a syllable", () => {
    expect(name("いのうえ・あきら")).toBe("Akira Inoue");
    expect(name("かのうお")).toBe("Kanouo");
    expect(name("こうあ")).toBe("Koua");
  });

  test("the kana test names romanize with the invented spellings", () => {
    expect(name("かわさき・ともや")).toBe("Tomoya Kawasaki");
  });
});

describe("romanizeKanaName: aliases carry the dropped long vowels", () => {
  test("さとう gets Satou and Satoh, never the name itself", () => {
    const r = romanizeKanaName("さとう・たかし");
    expect(r?.name).toBe("Takashi Sato");
    expect(r?.aliases).toEqual(["Takashi Satou", "Takashi Satoh"]);
  });

  test("a name with no long vowel has no aliases", () => {
    expect(romanizeKanaName("あべ・しょうた")?.aliases).toEqual(["Shouta Abe", "Shohta Abe"]);
    expect(romanizeKanaName("あらかわ・ともや")?.aliases).toEqual([]);
  });

  test("おお writes out as Oo and Oh, ゆう as Yuu", () => {
    expect(romanizeKanaName("おおの・あきら")?.aliases).toEqual(["Akira Oono", "Akira Ohno"]);
    expect(romanizeKanaName("ゆうき")?.aliases).toEqual(["Yuuki"]);
  });

  test("the family and the given spell independently, without a repeat", () => {
    const r = romanizeKanaName("さとう・しょうた");
    expect(r?.name).toBe("Shota Sato");
    expect([...(r?.aliases ?? [])].sort()).toEqual(
      [
        "Shota Satou",
        "Shota Satoh",
        "Shouta Sato",
        "Shouta Satou",
        "Shouta Satoh",
        "Shohta Sato",
        "Shohta Satou",
        "Shohta Satoh",
      ].sort(),
    );
    expect(new Set(r?.aliases).size).toBe(r?.aliases.length);
  });

  test("こういち drops the う; the written-out spellings are aliases", () => {
    const r = romanizeKanaName("おかだ・こういちろう");
    expect(r?.name).toBe("Koichiro Okada");
    expect(r?.aliases).toEqual(["Kouichirou Okada", "Kohichiroh Okada"]);
  });

  test("いのうえ keeps its う, so it has no alias", () => {
    expect(romanizeKanaName("いのうえ・あきら")?.aliases).toEqual([]);
  });
});

describe("romanizeKanaName: っ, ん, ゃゅょ and ー", () => {
  test("っ doubles the next consonant", () => {
    expect(name("まっかわ・けんた")).toBe("Kenta Makkawa");
    expect(name("いっしょ")).toBe("Issho");
    expect(name("はっとり")).toBe("Hattori");
    expect(name("しっぽ")).toBe("Shippo");
  });

  test("っち is tch and っつ is tts", () => {
    expect(name("まっちゃ")).toBe("Matcha");
    expect(name("おっち")).toBe("Otchi");
    expect(name("あっつ")).toBe("Attsu");
  });

  test("ん is always n", () => {
    expect(name("かんべ・しんご")).toBe("Shingo Kanbe");
    expect(name("かんな")).toBe("Kanna");
    expect(name("かんえい")).toBe("Kanei");
  });

  test("small ゃゅょ make digraphs", () => {
    expect(name("しゃ")).toBe("Sha");
    expect(name("ちゃ")).toBe("Cha");
    expect(name("じゃ")).toBe("Ja");
    expect(name("ぢゃ")).toBe("Ja");
    expect(name("きょう")).toBe("Kyo");
    expect(name("りゅう")).toBe("Ryu");
    expect(name("みゃ")).toBe("Mya");
  });

  test("づ is zu, ぢ is ji, を is o", () => {
    expect(name("かづ")).toBe("Kazu");
    expect(name("ぢ")).toBe("Ji");
    expect(name("をか")).toBe("Oka");
  });

  test("ー is dropped", () => {
    expect(name("かー")).toBe("Ka");
    expect(romanizeKanaName("ー")).toBeNull();
  });

  test("a trailing or doubled っ, and っ before a vowel, refuse", () => {
    expect(romanizeKanaName("あっ")).toBeNull();
    expect(romanizeKanaName("あっっか")).toBeNull();
    expect(romanizeKanaName("あっあ")).toBeNull();
    expect(romanizeKanaName("あっん")).toBeNull();
  });
});

describe("romanizeKanaName: refuses rather than guesses", () => {
  test("katakana-only names are null", () => {
    expect(romanizeKanaName("ばす・ランディ")).toBeNull();
    expect(romanizeKanaName("バース")).toBeNull();
    expect(romanizeKanaName("イチロー")).toBeNull();
  });

  test("kanji, Latin, digits, small vowel kana and a stray yoon are null", () => {
    expect(romanizeKanaName("阿部・しょうた")).toBeNull();
    expect(romanizeKanaName("RANDY BASS")).toBeNull();
    expect(romanizeKanaName("あ1")).toBeNull();
    expect(romanizeKanaName("ふぁ")).toBeNull();
    expect(romanizeKanaName("あゃ")).toBeNull();
  });

  test("empty, blank, three parts, an empty part, or an over-long string is null", () => {
    expect(romanizeKanaName("")).toBeNull();
    expect(romanizeKanaName("  ")).toBeNull();
    expect(romanizeKanaName("あ・い・う")).toBeNull();
    expect(romanizeKanaName("あべ・")).toBeNull();
    expect(romanizeKanaName("・しょうた")).toBeNull();
    expect(romanizeKanaName("あ".repeat(41))).toBeNull();
  });

  test("a single part romanizes as itself, and half-width dot works", () => {
    expect(name("ひろし")).toBe("Hiroshi");
    expect(name("あべ･しょうた")).toBe("Shota Abe");
  });
});
