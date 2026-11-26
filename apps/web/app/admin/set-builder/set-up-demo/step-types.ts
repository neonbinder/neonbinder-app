import type { SetUp, StepKey } from "./state";

/** What every step is handed. */
export interface StepProps {
  setUp: SetUp;
  go: {
    /** Marks the step done and opens the next one. */
    next: () => void;
    back: () => void;
    to: (step: StepKey) => void;
  };
}
