import { describe, expect, test } from "vitest";
import { withoutRandomDigits } from "./without-random-digits";

describe("withoutRandomDigits", () => {
  test("a request id or a current time that happens to hold the value no longer matches it", () => {
    const line = JSON.stringify({ requestId: "11f742c4-3c49-488a-b513-1d9199754a76", at: Date.now(), made: Date.now() + 0.53703 });
    expect(line).toContain("1997");
    expect(withoutRandomDigits(line)).toBe('{"requestId":"<id>","at":<time>,"made":<time>}');
  });

  test("a value that really leaked is still there, beside an id or inside a longer number", () => {
    const id = "11f742c4-3c49-488a-b513-1d9199754a76";
    expect(withoutRandomDigits(`{"requestId":"${id}","year":"1997"}`)).toContain("1997");
    expect(withoutRandomDigits("error 25709 for item 9400111899223197428490")).toBe("error 25709 for item 9400111899223197428490");
  });

  test("a time the test picked itself is left alone", () => {
    expect(withoutRandomDigits('{"at":1700000000000}')).toBe('{"at":1700000000000}');
  });
});
