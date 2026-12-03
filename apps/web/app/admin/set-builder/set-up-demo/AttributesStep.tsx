import { useState } from "react";
import AttributesGrid from "@/components/SetUp/AttributesGrid";
import { StepFooter } from "./footer-host";
import { IDS } from "./demo-store";
import type { StepProps } from "./step-types";

/**
 * Step 7: every insert's and parallel's attributes in one grid, before any
 * card is built. The grid is the real wizard's own (`components/SetUp/AttributesGrid`):
 * it reads the rows through queries and saves through the Attributes panel's
 * mutations, and this demo's fake Convex client answers both.
 */
export default function AttributesStep({ go }: StepProps) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Attributes
      </h2>
      <AttributesGrid
        setId={IDS.set}
        baseId={IDS.base}
        insertTypeId={IDS.insertsType}
        parallelTypeId={IDS.parallelsType}
        onEditingChange={setEditing}
      />
      <StepFooter nextLabel="Build it" onNext={() => go.next()} held={editing} reason="Close the attributes first." />
    </div>
  );
}
