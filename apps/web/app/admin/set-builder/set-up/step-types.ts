import type { StepGo } from "@/components/SetUp/steps";
import type { Id } from "@/convex/_generated/dataModel";
import type { SetUpFacts } from "./set-up-facts";

/** What every step of the real wizard is handed. */
export interface SetUpStepProps {
  setId: Id<"selectorOptions">;
  facts: SetUpFacts;
  go: StepGo;
}
