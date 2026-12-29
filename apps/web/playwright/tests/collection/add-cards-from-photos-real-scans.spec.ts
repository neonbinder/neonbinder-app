// NEO-382 (R1): Add cards from photos, signed in. Real card scans go through
// the real pipeline (crop, read, pair), are matched in the set picked, and
// wait for the collector: a sure match says "Matched", a number that names
// one card while the name names another says "Check this" and is put right in
// the review drawer by searching the set, cards saved by keyboard (Enter in
// a Count, y on the focused card), and a card scanned twice is one tile whose
// Count is 2 (NEO-1073): "Different Cards" splits it into one tile a scan, both
// set aside and brought back are one tile again, and Enter saves them as one line.
// Nothing saves until the collector says so; what they save lands in the
// binder, and the Inventory side offers its boxes.
//
// NEO-760: a card leaving the lane (Save, y, Enter, d, the drawer) takes focus
// to the FIRST card left, on its Count; the last one to the "Needs you"
// heading; and a card arriving on the empty lane takes focus to its Count, the
// run's first card too, from the upload controls the collector just used.
// A binder card has no Price, so none of the box run's quick prices either
// ($1/$2/$5/$10, add-cards-box-run-per-card-price), and once Done no
// "Print stickers for this run" (NEO-831).
//
// The scans are eight real 2014 Score football photos (McFadden #160, Bowe
// #315, Bell #174 and a re-scan of the Bowe card, front then back;
// `playwright/fixtures/intake/`). Bowe, Bell and the Bowe re-scan go in first;
// McFadden is dropped later, alone, once the lane is empty. NEO-427: every save
// brings its own scans along (the tile says "Photos are in!", and the card's
// drawer holds the pair, the front and the back each opening the photo viewer).
// NEO-1073: the two Bowe scans are saved as one line of two copies, with one
// pair of photos. The misread case is
// made certain rather than left to the reader (Jason, 2026-10-28): the set we
// build gives #174 to another player and Bell his own #47, so Bell's photo
// reads a number that names one card and a name that names another. That is
// the path the Rookies & Stars "Bell #47 read as 17" scan took.
//
// R7/R7a: writes only a hand-made, per-attempt set (`intk-<worker>-<attempt>`,
// SET-REGISTRY.md) under the real Baseball > 2024 > Topps, with no marketplace
// id beneath it: four hand-added cards. The card names are the real players'
// names on purpose (they are what the photos read; not minted, like vtk's
// kind words), scoped by the per-attempt set. The run and its photos are the
// account's own. Self-cleaning: the saved copies are removed through the
// checklist at the end and the upload session is closed ("Done adding photos");
// the set, its cards and the closed run stand, per attempt.
//
// R3: the Set Builder through `support/set-builder.ts`; both collector
// cascades through `support/collection.ts`. pipeline-pairs-uploaded-scans
// proves pairing on synthetic scans; this spec owns matching and the save.
//
// R5: the reading waits are the placeholder pipeline's own exception (real
// crops and model reads on the preprocess service), the ceiling
// pipeline-pairs-uploaded-scans uses for six photos; every collector action
// runs at 7 s.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator } from "@playwright/test";
import { collectorCascade, confirmRemoved, expectArrivalFocus, expectPhotosSent } from "../../support/collection";
import { addCardViaForm, escapeRe } from "../../support/cards";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { VARIANT_TYPES_SYNC, columnHeading, drillToCustom, selectOrCreate, setBuilderReady } from "../../support/set-builder";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
const scans = (...names: string[]) => names.map((n) => path.join(FIXTURES, n));
/**
 * The placeholder pipeline: real crops and reads. Usually about a minute, but
 * photos that escalate to the heavy model can meet a cold instance: a cold
 * load is ~200-300 s, a warm heavy photo ~40 s (CI run 41212224696, where 6
 * minutes ran out about a minute before the last heavy job finished, ~7.4 min
 * in). Eight minutes covers a cold load plus the queue (NEO-407, Jason
 * 2026-10-31); shard-plan.mjs runs this spec after
 * pipeline-escalation-cold-start on one shard so the two never compete for
 * the heavy instances. pipeline-escalation-cold-start allows ten for its
 * heavier load.
 */
const PIPELINE = 480_000;

test(
  "Add cards from photos: real scans are matched in the set, a misread asks, a double scan counts two, and only a yes saves",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const setName = `intk-${env.WORKER_INDEX}-${env.ATTEMPT_ID}`;
    const cards = [
      { cardNumber: "160", playerName: "Darren McFadden" },
      { cardNumber: "315", playerName: "Dwayne Bowe" },
      { cardNumber: "47", playerName: "Le'Veon Bell" },
      { cardNumber: "174", playerName: "Antonio Brown" },
    ];

    // --- A set of our own, holding the four cards -------------------------------
    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: setName });
    await selectOrCreate(page, "Variant Types", "Insert", { via: "list" });
    await expect(columnHeading(page, "Inserts")).toBeVisible({ timeout: 15_000 });
    // A new type's column pays its first-visit sync before "+ Custom" shows: on
    // a slow preview that ran past drillToCustom's 7 s (twice on desktop).
    await expect(page.getByRole("button", { name: "Add custom Inserts" })).toBeVisible({ timeout: VARIANT_TYPES_SYNC });
    await selectOrCreate(page, "Inserts", "Base", { via: "list" });
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
    for (const card of cards) await addCardViaForm(page, card);

    // --- Set up the run: Main, this set's Base ------------------------------------
    await page.goto("/collection?tab=add");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    await page.getByRole("combobox", { name: "Put them in this binder" }).selectOption({ label: "Main" });
    await page.getByRole("button", { name: "Set: pick one" }).click();
    const { cascade, drill } = collectorCascade(page, "Sport, year, brand, set and variant");
    await drill("Sports", "Baseball", "Years");
    await drill("Years", "2024", "Brands");
    await drill("Brands", "Topps", "Sets");
    await drill("Sets", setName, "Variant Types");
    await drill("Variant Types", "Insert");
    // The variant picked, the panel folds back into its button.
    await cascade
      .getByRole("listbox", { name: "Insert" })
      .getByRole("option")
      .filter({ has: page.getByText("Base", { exact: true }) })
      .click();
    await expect(page.getByRole("button", { name: `Set: 2024 ${setName} Base` })).toBeVisible();
    await expectAccessible(page, { label: "Add cards, set up" });

    // --- Drop six photos: the run starts and lands on the URL ----------------------
    // Bowe, Bell, then the same Bowe card scanned again. McFadden comes later, on
    // his own, into a lane the collector has emptied (NEO-760).
    const dropzone = page.getByLabel("Drag your card photos here, or browse your files");
    // Focus is on "browse your files" when the photos go up, as after a click there.
    await dropzone.focus();
    await dropzone.setInputFiles(
      scans("03-bowe-front.jpg", "04-bowe-back.jpg", "05-bell-front.jpg", "06-bell-back.jpg", "07-bowe-again-front.jpg", "08-bowe-again-back.jpg"),
    );
    // Sending is the pipeline's upload leg (six real scans to storage): its exception.
    await expectPhotosSent(page, 6, { timeout: PIPELINE });
    await expect(page).toHaveURL(/[?&]run=/);
    // The run's home stays a pick (the box or binder can change mid-run), and the
    // defaults name the seller's own condition, never a "your usual" stand-in.
    const home = page.getByRole("combobox", { name: "Put them in this binder" });
    await expect(home.getByRole("option", { name: "Main", selected: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^Defaults: / })).toHaveAccessibleName(
      /^Defaults: (Mint|Near Mint|Excellent|Very Good|Good|Fair|Poor)/,
    );

    const waiting = page.getByRole("region", { name: /^Needs you, \d+$/ });
    const saved = page.getByRole("region", { name: /^Saved, \d+$/ });
    const tile = (label: string) => waiting.getByRole("article", { name: label, exact: true });
    // Exact: "Save 2 matched" and the drawer's "Save this card" never answer for a tile.
    const saveButton = (label: string) => waiting.getByRole("button", { name: `Save ${label}`, exact: true });
    const mcfadden = tile("#160 Darren McFadden");
    const bowe = tile("#315 Dwayne Bowe");
    // NEO-1073: Bowe's scans once "Different Cards" split them: the tile and its controls say which card.
    const BOWE_1 = "#315 Dwayne Bowe, card 1 of 2";
    const BOWE_2 = "#315 Dwayne Bowe, card 2 of 2";
    const firstBowe = tile(BOWE_1);
    const rescan = tile(BOWE_2);
    const differentCards = (scope: Locator) => scope.getByRole("button", { name: "Different Cards", exact: true });
    // Bell's photo reads #174, which is Antonio Brown in this set.
    const bell = tile("#174 Antonio Brown");
    // NEO-760: a card leaving the lane takes focus to the lane's FIRST card left, on
    // its Count (never the next card's, nor a button). Tiles sit in scan order.
    const COUNT = /^(Count|Had \d+ →)$/;
    const firstCount = waiting.getByRole("textbox", { name: COUNT }).first();
    const needsYouHeading = waiting.getByRole("heading", { name: "Needs you", exact: true });

    // Every pair read, paired and matched (the pipeline's exception, above). The
    // run's status line comes first so a stall says where: still reading, a
    // photo left unpaired, or matched into the wrong lane.
    const runStatus = page.getByRole("status").filter({ hasText: /^(Working on your photos\.|Everything is read\..*|Done reading\..*|\d+ saved\..*)$/ });
    // NEO-1073: three pairs, two cards: the Bowe card scanned twice waits once.
    await expect(runStatus).toHaveText("Everything is read. 2 waiting for you, 0 saved.", { timeout: PIPELINE });
    await expect(waiting).toHaveAccessibleName("Needs you, 2");
    // NEO-760: the run's first card arrived while focus sat on the upload control.
    await expectArrivalFocus([bowe, bell].map((t) => t.getByRole("textbox", { name: COUNT })));

    // --- The bands ---------------------------------------------------------------
    await expect(bowe.getByText(/^Matched \d+%$/)).toBeVisible();
    await expect(bell.getByText(/^Check this \d+%$/)).toBeVisible();
    // What was read is shown (as read, so any case), and nothing saved itself.
    await expect(bell.getByText(/^Read: #174 · .*bell/i)).toBeVisible();
    await expect(page.getByRole("region", { name: "Saved, 0" })).toBeVisible();
    // A binder card never has a price (NEO-481: only a box run's tiles do,
    // add-cards-box-run-per-card-price). The tile's count is there, so the
    // absence means something (R2).
    await expect(bowe.getByRole("textbox", { name: COUNT })).toBeVisible();
    await expect(bowe.getByRole("textbox", { name: /price/i })).toHaveCount(0);
    // Nor its quick prices (NEO-760: $1/$2/$5/$10 sit beside a box card's price only).
    await expect(waiting.getByRole("button", { name: /quick price/ })).toHaveCount(0);

    // --- NEO-1073: the card scanned twice is one tile, counted twice and ready to save ------
    const boweCount = bowe.getByRole("textbox", { name: "Count", exact: true });
    await expect(bowe).toHaveCount(1);
    await expect(boweCount).toHaveValue("2");
    await expect(saveButton("#315 Dwayne Bowe")).toBeEnabled();
    // Both scans are on it, each photo button saying which one it opens.
    for (const n of [1, 2]) {
      for (const side of ["front", "back"]) {
        await expect(bowe.getByRole("button", { name: `Open ${side} of #315 Dwayne Bowe, scan ${n} of 2`, exact: true })).toBeVisible();
      }
    }
    // Only the tile that would put scans together offers to keep them apart.
    await expect(differentCards(bowe)).toBeVisible();
    await expect(bell.getByRole("textbox", { name: COUNT })).toHaveValue("1");
    await expect(differentCards(bell)).toHaveCount(0);
    await expectAccessible(page, { label: "Add cards, a card scanned twice on one tile" });

    // --- "Different Cards": one tile a scan, one copy each, focus on the first one's Count ------
    await differentCards(bowe).click();
    await expect(waiting).toHaveAccessibleName("Needs you, 3");
    for (const [t, label] of [[firstBowe, BOWE_1], [rescan, BOWE_2]] as const) {
      await expect(t.getByRole("textbox", { name: COUNT })).toHaveValue("1");
      await expect(t.getByRole("button", { name: `Save ${label}`, exact: true })).toBeEnabled();
      await expect(t.getByRole("button", { name: `Review ${label}`, exact: true })).toBeVisible();
      // Its own scan alone, named for the tile.
      await expect(t.getByRole("button", { name: /^Open front of / })).toHaveCount(1);
      for (const side of ["front", "back"]) {
        await expect(t.getByRole("button", { name: `Open ${side} of ${label}`, exact: true })).toBeVisible();
      }
    }
    await expect(bowe).toHaveCount(0);
    await expect(firstBowe.getByRole("textbox", { name: COUNT })).toBeFocused();
    await expect(differentCards(waiting)).toHaveCount(0);
    // Splitting saves nothing.
    await expect(saved).toHaveAccessibleName("Saved, 0");
    await expectAccessible(page, { label: "Add cards, a tile split into one per scan" });

    // --- d on a card that is not the first: focus goes to the FIRST card's Count ---------
    // Bell is the middle of three, so the first card (Bowe) and the next one (the
    // re-scan) differ: landing on the next card is the old behaviour (NEO-760).
    await saveButton("#174 Antonio Brown").focus();
    await page.keyboard.press("d");
    await expect(waiting).toHaveAccessibleName("Needs you, 2");
    await expect(saved.getByRole("button", { name: "Bring back #174 Antonio Brown" })).toBeVisible();
    await expect(firstCount).toBeFocused();
    await expect(firstBowe.getByRole("textbox", { name: COUNT })).toBeFocused();
    await saved.getByRole("button", { name: "Bring back #174 Antonio Brown" }).click();
    await expect(waiting).toHaveAccessibleName("Needs you, 3");
    await expect(bell.getByText(/^Check this \d+%$/)).toBeVisible();

    // --- Bell, in the drawer: the misread explained, the right card found -----------
    await bell.getByRole("button", { name: "Review #174 Antonio Brown" }).click();
    const reviewDrawer = page.getByRole("dialog", { name: "#174 Antonio Brown" });
    await expect(reviewDrawer.getByText(/One of them is misread/)).toBeVisible();
    await expectAccessible(page, { label: "Add cards, the review drawer", within: reviewDrawer });
    await reviewDrawer.getByRole("button", { name: "Wrong card? Find it" }).click();
    await reviewDrawer.getByRole("combobox", { name: /^Find the card in / }).fill("47");
    await reviewDrawer.getByRole("option", { name: "#47 Le'Veon Bell", exact: true }).click();
    const bellDrawer = page.getByRole("dialog", { name: "#47 Le'Veon Bell" });
    await expect(bellDrawer.getByText("You picked", { exact: true })).toBeVisible();
    await bellDrawer.getByRole("button", { name: "Save this card" }).click();
    await expect(bellDrawer).toBeHidden();
    await expect(saved).toHaveAccessibleName("Saved, 1");
    await expect(waiting).toHaveAccessibleName("Needs you, 2");
    // The drawer closed on the first card left (Bowe), not the next one (the re-scan).
    await expect(firstCount).toBeFocused();
    await expect(firstBowe.getByRole("textbox", { name: COUNT })).toBeFocused();

    // --- The re-scan set aside, then the last card too: the lane is empty -------------------
    await saveButton(BOWE_2).focus();
    await page.keyboard.press("d");
    await expect(waiting).toHaveAccessibleName("Needs you, 1");
    await expect(saved.getByText("Set aside", { exact: true })).toBeVisible();
    // The scan left behind counts for itself alone, and has the plain name again.
    await expect(boweCount).toHaveValue("1");
    await expect(boweCount).toBeFocused();
    // Settled (nothing arriving): the whole screen, with a card set aside.
    await expectAccessible(page, { label: "Add cards, a re-scan set aside" });
    await expect(boweCount).toBeFocused();
    await page.keyboard.press("d");
    await expect(waiting).toHaveAccessibleName("Needs you, 0");
    // The last card: focus goes to the lane's heading.
    await expect(needsYouHeading).toBeFocused();

    // --- McFadden arrives on the empty lane: focus goes to his Count ------------------
    // The bug NEO-760 fixed: the lane was empty and focus stayed on its heading.
    await dropzone.setInputFiles(scans("01-mcfadden-front.jpg", "02-mcfadden-back.jpg"));
    await expectPhotosSent(page, 2, { timeout: PIPELINE });
    await expect(waiting).toHaveAccessibleName("Needs you, 1", { timeout: PIPELINE });
    const mcfaddenCount = mcfadden.getByRole("textbox", { name: COUNT });
    await expect(mcfaddenCount).toBeFocused();
    // The Count is heard with the card it counts.
    await expect(mcfaddenCount).toHaveAccessibleDescription(/^#160 Darren McFadden\b/);
    await expect(mcfadden.getByText(/^Matched \d+%$/)).toBeVisible();

    // --- Brought back, Bowe's two scans are one tile again, not a tile each (NEO-1073) ----------
    const bringBack = (label: string) => saved.getByRole("button", { name: `Bring back ${label}`, exact: true });
    // Set aside, each is a scan again.
    await expect(bringBack("#315 Dwayne Bowe, scan 2 of 2")).toBeVisible();
    await bringBack("#315 Dwayne Bowe, scan 1 of 2").click();
    await expect(waiting).toHaveAccessibleName("Needs you, 2");
    await expect(boweCount).toHaveValue("1");
    // The one left aside is the only one now, so it has the plain name.
    await bringBack("#315 Dwayne Bowe").click();
    await expect(boweCount).toHaveValue("2");
    await expect(waiting).toHaveAccessibleName("Needs you, 2");
    await expect(saved.getByText("Set aside", { exact: true })).toHaveCount(0);
    await expect(differentCards(bowe)).toBeVisible();

    // --- By keyboard: y on the focused card, then Enter in the next one's Count ---------
    // y with a card left: focus goes to the first card's Count, Bowe's.
    await saveButton("#160 Darren McFadden").focus();
    await page.keyboard.press("y");
    await expect(saved).toHaveAccessibleName("Saved, 2");
    await expect(waiting).toHaveAccessibleName("Needs you, 1");
    await expect(boweCount).toBeFocused();
    // Enter in the Count saves both scans as one line, and the last card sends focus to the lane's heading.
    await page.keyboard.press("Enter");
    await expect(saved).toHaveAccessibleName("Saved, 3");
    await expect(waiting).toHaveAccessibleName("Needs you, 0");
    await expect(needsYouHeading).toBeFocused();
    // NEO-427: every save brings its scans to the copy it made, and says so on its
    // tile (a Saved +N, then the photo line). NEO-1073: the two Bowe scans are one
    // save, so one tile, "Saved +2", with one pair of photos.
    for (const [label, copies] of [["#160 Darren McFadden", 1], ["#315 Dwayne Bowe", 2], ["#47 Le'Veon Bell", 1]] as const) {
      const tiles = saved.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
      await expect(tiles).toHaveCount(1);
      await expect(tiles.getByText(`Saved +${copies}`, { exact: true })).toBeVisible();
      await expect(tiles.getByText("Photos are in!", { exact: true })).toHaveCount(1);
    }
    // Positive first (above): none of the three is still slipping them in or stuck.
    await expect(saved.getByText("Slipping in the photos…", { exact: true })).toHaveCount(0);
    await expect(saved.getByText("Photos didn't stick.", { exact: true })).toHaveCount(0);
    await expect(saved.getByText("The scans aged out.", { exact: true })).toHaveCount(0);
    await expect(saved.getByText("These scans won't cut it.", { exact: true })).toHaveCount(0);
    // The new state, on the whole screen: three saved tiles, each with its photo line.
    await expectAccessible(page, { label: "Add cards, saved cards with their photos in" });

    // --- Done adding photos: the session closes ---------------------------------------
    await page.getByRole("button", { name: "Done adding photos" }).click();
    await expect(page.getByText("This run's photos are all in. To add more, start a new run.")).toBeVisible();
    // NEO-831: a binder card has no price, so a finished binder run offers no price
    // stickers (a box run's "Print stickers for this run" waits for the run to end:
    // add-cards-box-run-per-card-price). The run is done (above), so the absence means
    // something (R2).
    await expect(page.getByRole("button", { name: "Print stickers for this run", exact: true })).toHaveCount(0);
    // NEO-370: after Done, leaving asks while any column but Saved holds something.
    // Every pair is saved, so none does and the page loads below without a question.
    for (const column of ["Cropping & reading", "Pairing & matching", "Needs you"]) {
      await expect(page.getByRole("region", { name: `${column}, 0`, exact: true })).toBeVisible();
    }

    // --- In the binder, then clean up ----------------------------------------------
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const checklists = collectorCascade(page);
    await checklists.drill("Sports", "Baseball", "Years");
    await checklists.drill("Years", "2024", "Brands");
    await checklists.drill("Brands", "Topps", "Sets");
    await checklists.drill("Sets", setName, "Variant Types");
    await checklists.drill("Variant Types", "Insert");
    await checklists.drill("Insert", "Base");
    const checklist = page.getByRole("region", { name: `2024 ${setName} Base`, exact: true });
    // One line per card. NEO-1073: Bowe's two scans are one line of two copies.
    for (const [number, copies] of [["160", 1], ["315", 2], ["47", 1]] as const) {
      const short = `#${number}`;
      await expect(
        checklist.getByRole("button", { name: new RegExp(`^Have ${escapeRe(short)}, `), pressed: true }),
      ).toHaveCount(1);
      // A card with one line says "Details for #160"; a stacked card's name would say which line it opens.
      await checklist.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
      const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 ${escapeRe(setName)}.*${escapeRe(short)}`) });
      const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}` });
      const remove = yourCopies.getByRole("button", { name: new RegExp(`^Remove ${escapeRe(short)}, `) });
      await expect(remove).toHaveCount(1);
      // How many copies the line holds, said only when it is more than one ("Raw, Excellent ×2").
      const many = yourCopies.getByRole("listitem").getByText(/×\d+$/);
      if (copies > 1) await expect(many).toHaveText(new RegExp(` ×${copies}$`));
      else await expect(many).toHaveCount(0);
      // NEO-427: each line carries its pair: a thumbnail beside the line...
      await expect(yourCopies.getByRole("img", { name: /^(Front|Back) of / })).toHaveCount(1);
      // ...and the line's own Edit form holds both sides, each opening the card photo viewer (NEO-481).
      const editLine = yourCopies.getByRole("button", { name: new RegExp(`^Edit ${escapeRe(short)}, `) });
      await expect(editLine).toHaveCount(1);
      await editLine.click();
      const editForm = yourCopies.getByRole("form", { name: /^Edit Raw, / });
      const photos = editForm.getByRole("region", { name: /^Photos of / });
      await expect(photos.getByRole("button", { name: /^Open front of / })).toBeVisible();
      await expect(photos.getByRole("button", { name: /^Open back of / })).toBeVisible();
      // One check for a line of one copy and one for the line of two.
      if (number !== "47") {
        await expectAccessible(page, { label: `Card drawer, ${copies === 1 ? "a saved copy" : "a line of two copies"} with scanned photos`, within: drawer });
      }
      await editForm.getByRole("button", { name: "Cancel", exact: true }).click();
      // Cancel closes the form: the line's Edit is back.
      await expect(editLine).toHaveCount(1);
      await expect(photos).toBeHidden();
      await remove.click();
      await expect(remove).toHaveCount(0);
      await confirmRemoved(drawer, `Removed ${short}, Raw, `);
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    }
    // Antonio Brown (#174) was never saved.
    await expect(checklist.getByRole("button", { name: /^Have #174, /, pressed: true })).toHaveCount(0);

    // --- The Inventory side files into boxes ---------------------------------------
    await page.goto("/inventory?tab=add");
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Put them in this box" })).toBeVisible();
    await expectAccessible(page, { label: "Add cards, inventory" });
  },
);
