import { StepFooter } from "@/components/SetUp/footer-host";
import type { StepGo } from "@/components/SetUp/steps";

/** A step with nothing to ask of the admin: its heading, one line, and the wizard's own Back and Next. */
export default function StepMessage({
  heading,
  message,
  go,
}: {
  heading: string;
  message: string;
  go: StepGo;
}) {
  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        {heading}
      </h2>
      <p className="text-sm text-ink-2">{message}</p>
      <StepFooter nextLabel="Next" onNext={go.next} />
    </div>
  );
}
