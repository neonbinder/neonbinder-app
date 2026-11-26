import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Theme } from "@radix-ui/themes";
import NeonButton from "@/components/modules/NeonButton";
import WizardChrome from "@/components/SetSelector/WizardChrome";
import { SET_SHORT, TIDY_STEPS, TIDY_TOTAL_CARDS, type TidyStep } from "./fixture";
import { ChoiceChip, plural } from "./ui";

/**
 * A stand-in for the Tidy Up walk (components/SetSelector/tidy/), which reads
 * Convex. It wears the real WizardChrome (title, step subtitle, the progress
 * bar as the header's edge) and walks the same kinds of screen: cards with no
 * team, a new team, a same-name player, the checklist disagreeing. Save at
 * the end clears the set's pink cards.
 */

type Answers = Record<string, string>;

function StepBody({
  step,
  answers,
  onAnswer,
}: {
  step: TidyStep;
  answers: Answers;
  onAnswer: (key: string, value: string) => void;
}) {
  const perCard = step.key === "no-team";
  return (
    <div className="space-y-3">
      <h3 className="text-base font-semibold text-ink wrap-anywhere">{step.question}</h3>
      {!perCard && (
        <div role="group" aria-label={step.question} className="flex flex-wrap gap-2">
          {step.choices.map((choice) => (
            <ChoiceChip
              key={choice}
              pressed={answers[step.key] === choice}
              onClick={() => onAnswer(step.key, choice)}
            >
              {choice}
            </ChoiceChip>
          ))}
        </div>
      )}
      <ul className="space-y-2">
        {step.cards.map((card) => (
          <li key={card.id} className="rounded-md border border-rule px-3 py-2">
            <p className="text-sm font-medium text-ink wrap-anywhere">{card.line}</p>
            <p className="text-sm text-ink-3 wrap-anywhere">{card.note}</p>
            {perCard && (
              <div role="group" aria-label={`Team for ${card.line}`} className="mt-2 flex flex-wrap gap-2">
                {step.choices.map((choice) => (
                  <ChoiceChip
                    key={choice}
                    pressed={answers[card.id] === choice}
                    label={`${choice} for ${card.line}`}
                    onClick={() => onAnswer(card.id, choice)}
                  >
                    {choice}
                  </ChoiceChip>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function TidyStandIn({
  count,
  onClose,
  onSave,
}: {
  count: number;
  onClose: () => void;
  onSave: () => void;
}) {
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Answers>({});

  const last = index >= TIDY_STEPS.length;
  const step = last ? null : TIDY_STEPS[index];

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  const answered = (s: TidyStep): boolean =>
    s.key === "no-team" ? s.cards.every((c) => answers[c.id]) : Boolean(answers[s.key]);

  return createPortal(
    <Theme>
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 outline-none"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <div className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-rule-strong bg-raised-deep shadow-offset">
          <WizardChrome
            title={`Tidy up ${SET_SHORT}`}
            titleId={titleId}
            subtitle={last ? "Ready to save" : step!.subtitle}
            done={index}
            planned={TIDY_STEPS.length + 1}
          />
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {step ? (
              <StepBody
                step={step}
                answers={answers}
                onAnswer={(key, value) => setAnswers((prev) => ({ ...prev, [key]: value }))}
              />
            ) : (
              <p className="text-base text-ink">
                {plural(count || TIDY_TOTAL_CARDS, "pink card")} tidied. Save and the parallels waiting on them start
                building.
              </p>
            )}
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-rule-strong px-5 py-3">
            <NeonButton variant="negative" outline onClick={onClose}>
              Cancel
            </NeonButton>
            <div className="flex flex-wrap gap-2">
              {index > 0 && (
                <NeonButton variant="secondary" outline onClick={() => setIndex(index - 1)}>
                  Back
                </NeonButton>
              )}
              {step ? (
                <NeonButton variant="primary" disabled={!answered(step)} onClick={() => setIndex(index + 1)}>
                  Next
                </NeonButton>
              ) : (
                <NeonButton
                  variant="primary"
                  onClick={() => {
                    onSave();
                    onClose();
                  }}
                >
                  Save tidy-up
                </NeonButton>
              )}
            </div>
          </footer>
        </div>
      </div>
    </Theme>,
    document.body,
  );
}
