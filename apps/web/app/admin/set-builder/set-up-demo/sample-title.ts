import { titleChainFacts } from "@/convex/listingShortName";
import { assessNewCardListing, type ListingSetContext } from "@/convex/features/listingInputs";
import type { Option } from "./demo-store";

/**
 * The sample title the Attributes panel prints under "Parallel titles skip
 * “<insert>”" (NEO-619), for the grid's own copy of that switch.
 *
 * `SetAttributesPanel.parallelSampleTitleFor` is not exported, and this demo
 * may not edit a production component, so this runs the same two production
 * functions (`titleChainFacts`, `assessNewCardListing`) on the same inputs the
 * panel feeds them. If the panel's version changes, change this one with it.
 */

const SAMPLE_PLAYER = "<Player>";

function asChainRow(row: Option) {
  const listingShortName = row.metadata?.listingShortName;
  const parallelsNameThemselves = row.metadata?.parallelsNameThemselves;
  return {
    level: row.level,
    value: row.value,
    ...(listingShortName || parallelsNameThemselves
      ? {
          metadata: {
            ...(listingShortName ? { listingShortName } : {}),
            ...(parallelsNameThemselves ? { parallelsNameThemselves } : {}),
          },
        }
      : {}),
  };
}

/** `chain` is root first and ends at `insert`. */
export function parallelSampleTitle(chain: readonly Option[], parallel: Option): string {
  const insert = chain[chain.length - 1];
  const above = chain.filter((c) => c._id !== insert._id).reverse();
  const facts = titleChainFacts([asChainRow(parallel), asChainRow(insert), ...above.map(asChainRow)]);
  const at = (level: string) => chain.find((c) => c.level === level);
  const manufacturer = at("manufacturer");
  const set: ListingSetContext = {
    sportValue: at("sport")?.value ?? "",
    setNameValue: at("setName")?.value,
    inheritedFeatures: {
      ...(at("year") ? { season: at("year")!.value } : {}),
      ...(manufacturer ? { manufacturer: manufacturer.value } : {}),
      ...(insert.features ?? {}),
      ...(parallel.features ?? {}),
    },
    ...facts,
  };
  return assessNewCardListing({ cardNumber: "" }, set, { playerNames: [SAMPLE_PLAYER] }).assessment.title;
}
