import { describe, expect, test } from "vitest";
import { descriptionAsHtml } from "./listingDescriptionHtml";

describe("descriptionAsHtml (NEO-773)", () => {
  test("escapes & < > \" ' and turns every line break into <br>", () => {
    expect(descriptionAsHtml(`a & b < c > d "e" 'f'\ng`, 1000)).toBe(
      "a &amp; b &lt; c &gt; d &quot;e&quot; &#39;f&#39;<br>g",
    );
  });

  test("\\r\\n and a lone \\r are one line break", () => {
    expect(descriptionAsHtml("a\r\nb\rc", 100)).toBe("a<br>b<br>c");
  });

  test("a script tag in a note is shown, not run", () => {
    expect(descriptionAsHtml("<script>alert(1)</script>", 100)).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("the cap counts the escaped text and stops before a unit that does not fit", () => {
    expect(descriptionAsHtml("&&&", 5)).toBe("&amp;");
    expect(descriptionAsHtml("&&&", 10)).toBe("&amp;&amp;");
    // "ab<br>" is 6: the break is dropped whole, never left as "ab<br".
    expect(descriptionAsHtml("ab\ncd", 5)).toBe("ab");
    expect(descriptionAsHtml("ab\ncd", 6)).toBe("ab<br>");
  });

  test("a surrogate pair is kept or dropped whole, never cut in half", () => {
    // U+1F600 is two UTF-16 units: "a" plus it is 3.
    expect(descriptionAsHtml("a\u{1F600}", 2)).toBe("a");
    expect(descriptionAsHtml("a\u{1F600}", 3)).toBe("a\u{1F600}");
  });
});
