// NEO-935 live proof, THROWAWAY: never merge.
// Copy to apps/web/playwright/tests/home/planted-rescue-negative.spec.ts.
// Always fails: red in its shard, red again in the rescue, so the run is red.
import { test, expect } from "../../support/fixtures";

test("planted rescue proof: a real red stays red", { tag: ["@smoke", "@home"] }, async () => {
  expect("planted failure").toBe("never passes");
});
