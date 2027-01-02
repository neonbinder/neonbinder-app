---
name: convexerror-data-is-not-proof-of-nb-wording
description: A ConvexError's string data can carry caught or upstream text, so anything showing it to an outside caller must screen it
metadata:
  type: reference
---

`ConvexError.data` is what production does not redact, but it is not always a sentence NB wrote:

- the card commit's phase wrapper re-throws ANY caught message inside a ConvexError (`commitCardChecklist: <phase> failed — <detail>`);
- `convex/postage.ts` `failureFrom` puts the service's own `error` string in one.

**How to apply:** showing `data` to an operator is fine; handing it to a public/machine caller goes through `convex/mcp/toolError.ts` (screens URL, request id, stack, codes, wrapper). A new MCP tool over a function that forwards upstream text must not rely on those screens. To test the real wire shape, stub `ConvexHttpClient`'s `fetch` with status 560 and `{status:"error", errorMessage, errorData}`. See [[reference_convex_prod_redacts_plain_error_messages]].
