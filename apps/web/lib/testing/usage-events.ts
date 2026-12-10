import type { convexTest } from "convex-test";

export type ScheduledUsageEvent = {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
  set?: Record<string, unknown>;
};

/** Every `posthog:captureEvent` a test deployment has scheduled, oldest first (NEO-787). */
export async function scheduledUsageEvents(
  t: ReturnType<typeof convexTest>,
  event?: string,
): Promise<ScheduledUsageEvent[]> {
  const rows = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return rows
    .filter((r) => r.name.endsWith("captureEvent"))
    .sort((a, b) => a._creationTime - b._creationTime)
    .map((r) => r.args[0] as ScheduledUsageEvent)
    .filter((e) => event === undefined || e.event === event);
}

/** Production-like env for the usage-event gate. Call from `beforeEach`; undo with `usageEventEnvOff`. */
export function usageEventEnvOn(): void {
  process.env.POSTHOG_API_KEY = "test-posthog-key";
  delete process.env.TESTING_RESET_SECRET;
}

export function usageEventEnvOff(): void {
  delete process.env.POSTHOG_API_KEY;
  delete process.env.TESTING_RESET_SECRET;
}
