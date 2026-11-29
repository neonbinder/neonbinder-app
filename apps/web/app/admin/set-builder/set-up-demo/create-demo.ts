import { ConvexReactClient } from "convex/react";
import { DemoClient } from "./demo-client";
import { registerChecklistAnswers, registerSelectorAnswers, registerTidyAnswers } from "./demo-answers";
import { DemoStore, seedChecklist } from "./demo-store";
import { CHECKLIST_FILE } from "./fixture";

/** One store and one fake client for the page's life. */
export function createDemo() {
  const store = new DemoStore(
    seedChecklist(CHECKLIST_FILE.fileName, CHECKLIST_FILE.sectionCount, CHECKLIST_FILE.rowCount, CHECKLIST_FILE.byteSize),
  );
  const client = new DemoClient(store);
  registerSelectorAnswers(client, store);
  registerChecklistAnswers(client, store);
  registerTidyAnswers(client, store);
  return { store, client };
}

/** The hooks type the client as a ConvexReactClient; the demo's implements what they call. */
export function asConvexClient(client: DemoClient): ConvexReactClient {
  return client as unknown as ConvexReactClient;
}
