/**
 * NEO-773 (security) — a listing description as the marketplaces' HTML.
 *
 * eBay's item description and MySlabs' slab description are HTML, and NB's
 * description is plain text with one fact per line and the card's own Notes
 * last. Sent raw, "print run <100" would open a tag, "Mays & Mantle" an
 * entity, and the line layout would collapse. So `& < > " '` are escaped and
 * each line break becomes `<br>`.
 *
 * The cap is on what is SENT. Escaping grows the text ("&" is 5 characters,
 * a line break 4), so the text is escaped one unit at a time and stops before
 * the unit that would pass `max`: a cap can never cut an entity or a tag.
 */
const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "\n": "<br>",
};

export function descriptionAsHtml(text: string, max: number): string {
  // "\r\n" and a lone "\r" are one line break, like "\n".
  const normalised = text.replace(/\r\n?/g, "\n");
  let out = "";
  // `for...of` walks code points, so a surrogate pair is never split either.
  for (const ch of normalised) {
    const unit = ESCAPES[ch] ?? ch;
    if (out.length + unit.length > max) break;
    out += unit;
  }
  return out;
}
