import { useId, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { INSERT_PARALLELS, INSERT_PARENTS, ROW_BY_ID, rowName } from "./fixture";
import { OpensLine, Panel, Pill, StandInDialog, plural } from "./ui";

/**
 * Step 3: group each parallel under the insert it belongs to. A stand-in for
 * ParallelGroupingModal (two panes: Inserts on the left, a box per insert on
 * the right), which reads Convex. The real one drags; this one has a button per
 * row, the way its keyboard path does. Save applies, Cancel discards.
 */

type Grouping = Record<string, string | null>;

/** The insert a parallel was detected as belonging to (the dialog's suggestion). */
const suggestionFor = (id: string): string | null => ROW_BY_ID.get(id)?.parentId ?? null;

function GroupDialog({
  grouping,
  onSave,
  onClose,
}: {
  grouping: Grouping;
  onSave: (next: Grouping) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const [draft, setDraft] = useState<Grouping>({ ...grouping });

  const ungrouped = INSERT_PARALLELS.filter((r) => !draft[r.id]);
  const suggestions = ungrouped.filter((r) => suggestionFor(r.id));
  const place = (id: string, parent: string | null) => setDraft((prev) => ({ ...prev, [id]: parent }));

  return (
    <StandInDialog
      wide
      title="Group Parallels"
      titleId={titleId}
      onClose={onClose}
      footer={
        <>
          <NeonButton variant="negative" outline onClick={onClose}>
            Cancel
          </NeonButton>
          <NeonButton
            variant="primary"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            Save groupings
          </NeonButton>
        </>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-3">Group each parallel under its insert, or leave it top-level.</p>
        {suggestions.length > 0 && (
          <NeonButton
            variant="secondary"
            onClick={() => suggestions.forEach((r) => place(r.id, suggestionFor(r.id)))}
          >
            Accept all suggestions ({suggestions.length})
          </NeonButton>
        )}
      </div>
      <div className="mt-4 grid gap-6 md:grid-cols-2">
        <section aria-label="Inserts" className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">Top-level</h3>
          <ul className="space-y-1.5">
            {INSERT_PARENTS.map((row) => (
              <li key={row.id} className="rounded-md border border-rule px-3 py-2 text-sm text-ink wrap-anywhere">
                {row.name}
              </li>
            ))}
            {ungrouped.map((row) => {
              const suggested = suggestionFor(row.id);
              return (
                <li
                  key={row.id}
                  className="space-y-2 rounded-md border border-neon-blue-text bg-wash-blue px-3 py-2 text-sm text-ink"
                >
                  <span className="block min-w-0 wrap-anywhere">{row.name}</span>
                  {suggested && (
                    <NeonButton
                      variant="secondary"
                      outline
                      className="!h-auto max-w-full !whitespace-normal !py-1.5 text-left"
                      onClick={() => place(row.id, suggested)}
                    >
                      {`Group ${row.name} under ${rowName(suggested)}`}
                    </NeonButton>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
        <section aria-label="Parallels" className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">Parallels</h3>
          <ul className="space-y-2">
            {INSERT_PARENTS.map((parent) => {
              const kids = INSERT_PARALLELS.filter((r) => draft[r.id] === parent.id);
              return (
                <li key={parent.id} className="rounded-md border border-rule-strong p-3">
                  <p className="text-sm font-medium text-ink wrap-anywhere">{parent.name}</p>
                  {kids.length === 0 ? (
                    <p className="mt-1 text-sm text-ink-3">No parallels</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {kids.map((kid) => (
                        <li
                          key={kid.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-chip px-2.5 py-1.5 text-sm text-ink"
                        >
                          <span className="min-w-0 wrap-anywhere">{kid.name}</span>
                          <button
                            type="button"
                            aria-label={`Remove ${kid.name} from parallels`}
                            onClick={() => place(kid.id, null)}
                            className="rounded px-2 py-0.5 text-sm text-ink-3 hover:bg-hover-raised hover:text-ink focus-outline"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </StandInDialog>
  );
}

export default function GroupParallelsStep({
  grouping,
  onSave,
}: {
  grouping: Grouping;
  onSave: (next: Grouping) => void;
}) {
  const [open, setOpen] = useState(false);
  const left = INSERT_PARALLELS.filter((r) => !grouping[r.id]);

  return (
    <div className="space-y-4">
      <OpensLine screen="Group Parallels" />
      <Panel
        id="set-up-group-heading"
        title="Parallels of inserts"
        aside={
          <>
            <Pill tone={left.length > 0 ? "warn" : "success"}>
              {left.length > 0 ? `${plural(left.length, "parallel")} left to place` : "All placed"}
            </Pill>
            <NeonButton variant="secondary" outline onClick={() => setOpen(true)}>
              Group Parallels
            </NeonButton>
          </>
        }
      >
        <ul className="space-y-2">
          {INSERT_PARENTS.map((parent) => {
            const kids = INSERT_PARALLELS.filter((r) => grouping[r.id] === parent.id);
            return (
              <li key={parent.id} className="rounded-md border border-rule p-3">
                <p className="text-sm font-medium text-ink wrap-anywhere">{parent.name}</p>
                {kids.length > 0 && (
                  <ul className="mt-1.5 space-y-1 pl-3 text-sm text-ink-2">
                    {kids.map((kid) => (
                      <li key={kid.id} className="wrap-anywhere">
                        {kid.name}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          {left.map((row) => (
            <li key={row.id} className="rounded-md border border-notice-warn-rule bg-notice-warn-bg p-3">
              <p className="text-sm font-medium text-notice-warn-ink wrap-anywhere">{row.name}</p>
              <p className="text-sm text-notice-warn-ink">Top-level, not under an insert</p>
            </li>
          ))}
        </ul>
      </Panel>
      {open && <GroupDialog grouping={grouping} onSave={onSave} onClose={() => setOpen(false)} />}
    </div>
  );
}
