/**
 * NEO-939: Add cards on a pick above one checklist (a set, a sport, "Any sport"),
 * and the recorded answers a spec gives its card check. Used by
 * `collection/add-cards-wide-pick-*`.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { addCardViaForm } from "./cards";
import { collectorCascade } from "./collection";
import { LAUNCH_GATE } from "./fixtures";

const SCANS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "intake");

/**
 * Scan fixtures (`fixtures/intake/`) to drop as they are. Nothing is recorded for them, so
 * the card check asks the real models: every such pair costs money. For
 * `add-cards-wide-pick-live-card-check` only; every other wide spec uses `recordScans`.
 */
export function scanPaths(...names: string[]): string[] {
  return names.map((name) => path.join(SCANS, name));
}

/** A version check's answer: a version's label ("Base", "Parallel > Gold") or "unsure", and how sure, 0 to 100. */
export interface RecordedCheck {
  version: string;
  sure: number;
}

/** What the card check is told it read off one scanned pair, and what each model then says. */
export interface RecordedAnswers {
  number: string;
  name: string;
  /** The set wording printed on the card; it is what ranks the sets that hold the number. */
  setText: string;
  year: string;
  /** "57/99", for a card with a serial number printed on it. */
  serial?: string;
  /** Asked only when more than one version is possible. */
  haiku?: RecordedCheck;
  /** Asked only when `haiku` met no bar. */
  sonnet?: RecordedCheck;
}

/** One scanned card: the two fixture photos (`fixtures/intake/`) and the answers recorded for them. */
export interface RecordedScan {
  front: string;
  back: string;
  answers: RecordedAnswers;
}

/**
 * Store each pair's recorded answers (`/testing/store-intake-recording`) and return
 * the photos to drop, front then back, pair by pair: the hop's prefix opens the front
 * photo's file name, which is how a test deployment finds the answers instead of
 * asking a model (the back carries it too, in case the pair is read the other way up).
 * Add cards sends a pile in natural name order, so each pair sits in a numbered folder,
 * as a zip's would: the pairs go up in the order given. The photos themselves still go
 * through the ordinary pipeline (crop, read, pair); only the card check's three model
 * calls are recorded.
 *
 * Contract: ENTRY signed in, on any page. EXIT on the testing hop; go to a page.
 */
export async function recordScans(
  page: Page,
  pairs: readonly RecordedScan[],
): Promise<{ name: string; mimeType: string; buffer: Buffer }[]> {
  const files = [];
  for (const [i, { front, back, answers }] of pairs.entries()) {
    const recording = {
      read: {
        card_number: answers.number,
        names: [answers.name],
        copyright_year: answers.year,
        set_text: answers.setText,
        insert_title: null,
        serial: answers.serial ?? null,
        // The front's border, twelve numbers. These sets have no confirmed Base scan to compare with.
        border: Array.from({ length: 12 }, () => 100),
      },
      ...(answers.haiku ? { haiku: answers.haiku } : {}),
      ...(answers.sonnet ? { sonnet: answers.sonnet } : {}),
    };
    await page.goto(`/testing/store-intake-recording?recording=${encodeURIComponent(JSON.stringify(recording))}`);
    const stored = page.getByRole("status").filter({ hasText: /File prefix: \S+$/ });
    // A fresh load of the app signs in again before it stores: the launch gate.
    await expect(stored).toBeVisible({ timeout: LAUNCH_GATE });
    const prefix = /File prefix: (\S+)$/.exec((await stored.innerText()).trim())?.[1];
    if (!prefix) throw new Error("The recording hop named no file prefix.");
    files.push(
      { name: `${i + 1}/${prefix}1-front.jpg`, mimeType: "image/jpeg", buffer: await readFile(path.join(SCANS, front)) },
      { name: `${i + 1}/${prefix}2-back.jpg`, mimeType: "image/jpeg", buffer: await readFile(path.join(SCANS, back)) },
    );
  }
  return files;
}

/**
 * In the open checklist's add-card form: a card linked to its player, by the one name on
 * both. `player` says whether the name is on file yet: "new" makes the player, "onFile"
 * links the one an earlier card made. The card check finds a card through its player.
 */
export async function addPlayerCard(
  page: Page,
  { cardNumber, playerName }: { cardNumber: string; playerName: string },
  player: "new" | "onFile",
): Promise<void> {
  await addCardViaForm(page, {
    cardNumber,
    playerName,
    beforeSubmit: async () => {
      // The picker's list drops under its field: lift the form first, as a person does.
      await page.getByRole("heading", { name: "Add Card" }).hover();
      await page.mouse.wheel(0, 250);
      await page.getByRole("button", { name: "Add a player to the new card", exact: true }).click();
      const find = page.getByRole("textbox", { name: "Find a player for the new card" });
      await find.fill(playerName);
      await page.getByRole("option", { name: `${player === "new" ? "Create player" : "Add"} ${playerName}`, exact: true }).click();
      await expect(page.getByRole("button", { name: `Remove player ${playerName}`, exact: true })).toBeVisible();
      // Leaving the picker closes its list, which hangs over Submit.
      await page.getByRole("textbox", { name: "Card name", exact: true }).click();
      await expect(find).toBeHidden();
    },
  });
}

/** Add cards' "Set: …" button, whatever it is set to. */
export function setPickButton(page: Page): Locator {
  return page.getByRole("button", { name: /^Set: / });
}

/** The Set panel's button for a pick that waits for it: "Use 2026 Topps Chrome", "Use Any sport". */
export function pickUseButton(page: Page, title: string): Locator {
  return page.getByRole("button", { name: `Use ${title}`, exact: true });
}

/**
 * Open the Set panel and drill it to a whole set, stopping there: the caller presses
 * `pickUseButton`. Contract: ENTRY on Add cards, the panel closed, nothing picked yet.
 */
export async function drillSetPanelToSet(
  page: Page,
  target: { sport: string; year: string; manufacturer: string; set: string },
): Promise<void> {
  await setPickButton(page).click();
  const { drill } = collectorCascade(page, "Sport, year, brand, set and variant");
  await drill("Sports", target.sport, "Years");
  await drill("Years", target.year, "Brands");
  await drill("Brands", target.manufacturer, "Sets");
  await drill("Sets", target.set, "Variant Types");
}

/** The run's lanes and tiles, by the names a collector hears. */
export function intakeLanes(page: Page) {
  const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
  return {
    waiting,
    saved: page.getByRole("region", { name: /^Saved, \d+$/ }),
    /** A card in Needs you, by its name ("#1 Abe Example"). */
    tile: (card: string) => waiting.getByRole("article", { name: card, exact: true }),
    /** How the run is going ("Everything is read. 2 waiting for you, 0 saved."). */
    runLine: page.getByRole("status").filter({ hasText: /^(Working on your photos\.|Everything is read\..*|Done reading\..*|\d+ saved\..*)$/ }),
  };
}
