import { describe, expect, test } from "vitest";
import { oneLine } from "./oneLine";
import { oneLine as fromCardTitles } from "../../components/SetSelector/card-titles";

describe("oneLine", () => {
  test("each run of line breaks, with the space around it, reads as one space", () => {
    expect(oneLine("A \r\n B\n\nC")).toBe("A B C");
    expect(oneLine("no break")).toBe("no break");
  });
  test("card-titles re-exports the same function", () => {
    expect(fromCardTitles).toBe(oneLine);
  });
});
