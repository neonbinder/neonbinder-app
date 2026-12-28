/** NEO-982 — which marketplace answers stand (`listingStuck.ts`). */
import { describe, expect, test } from "vitest";
import { isStandingRefusal } from "./listingStuck";

describe("isStandingRefusal", () => {
  test.each([400, 403, 405, 409, 410, 422, 499])("a %i stands", (status) => {
    expect(isStandingRefusal(status)).toBe(true);
  });

  test.each([undefined, 200, 399, 401, 404, 408, 425, 429, 500, 503])("%s does not", (status) => {
    expect(isStandingRefusal(status)).toBe(false);
  });
});
