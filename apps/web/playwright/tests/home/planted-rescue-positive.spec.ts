// NEO-935 live proof, THROWAWAY: never merge.
// Copy to apps/web/playwright/tests/home/planted-rescue-positive.spec.ts.
// CI's shards retry once, the rescue runs with --retries=0: red twice in the
// shard, green in the rescue.
import { test, expect } from "../../support/fixtures";

test("planted rescue proof: a red that passes on a fresh seed", { tag: ["@smoke", "@home"] }, async ({}, testInfo) => {
  expect(testInfo.project.retries).toBe(0);
});
