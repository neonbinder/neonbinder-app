import type { UsageView } from "../usage";
import { dailyData } from "./daily";
import SampleBarsEach from "./SampleBarsEach";
import SampleGrouped from "./SampleGrouped";
import SampleHeat from "./SampleHeat";
import SampleLines from "./SampleLines";
import SampleSparklines from "./SampleSparklines";

/**
 * NEO-787 — five ways to draw the last 7 days of new users and cards, side by
 * side, for Jason to pick one. Temporary: the four that lose are deleted with
 * their file and their line here. Draws nothing unless the row carries
 * `daily` for all three counts and the `days` they fall on.
 */
export default function UsageSamples({ view, days }: { view: UsageView; days: readonly string[] | undefined }) {
  const data = dailyData(view, days);
  if (!data) return null;
  return (
    <div className="mt-6 grid min-w-0 gap-6">
      <SampleBarsEach data={data} />
      <SampleLines data={data} />
      <SampleGrouped data={data} />
      <SampleSparklines data={data} />
      <SampleHeat data={data} />
    </div>
  );
}
