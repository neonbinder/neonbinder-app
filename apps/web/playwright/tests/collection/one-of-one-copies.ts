// NEO-979: the steps the two "two copies of a 1/1" specs share (not a spec itself, as
// ebay-over-80-title-fixture.ts is not): one card with a print run of 1, and two raw copies of it in
// one listed box, each with its own photo, price and Notes. With no Title add-on both copies would list
// under one title, so one of them is held back until the collector gives it a few words of its own.
//
//   inventory-ebay-listing-two-one-of-ones-each-list-under-their-own-title.spec.ts
//   inventory-myslabs-two-one-of-ones-each-list-and-the-sold-copy-leaves.spec.ts
//
// Everything here is found as a user finds it (GUIDE hard rule 2): the card panel by its dialog name,
// a copy's form by its form name, the add-on by its field, group and "Title:" line.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page } from "@playwright/test";
import { editCardButton } from "../../support/cards";
import { nameOf, quantityField } from "../../support/collection";
import { expectDashboardLoaded } from "../../support/dashboard";
import { LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/set-builder";

/** The words that set the second copy apart: a phrase of its own note, short enough for eBay's 80. */
export const ADD_ON = "FOX dress";
/** The copies' notes. "hair up" is in both, so it sets nothing apart and is never offered. */
export const NOTE_A = "Waist-up portrait, hair up, GQ suit";
export const NOTE_B = `Full-length portrait, hair up, ${ADD_ON}`;

/** The words the screens say. The specs read them as a user does; they import no app copy. */
export const TITLE_TAKEN = "Another copy of this card already has this title.";
export const SHARED_TITLE_TILE = "Another copy of this card already lists under this title. Add a few words to this copy and it goes up.";
const heldNotice = (platform: string) =>
  `Held back from ${platform}: another copy of this card already lists under this title. Add a few words to your copy below and it goes up next sync.`;

export const NO_PHOTO_TILE = "eBay listings need a photo. Add one to a copy of this card and it goes up.";
const NO_PHOTO_NOTICE = "Held back from eBay: listings there need a photo. Add one to your copy below and it goes up next sync.";
/** NEO-973: what "Take this off eBay?" says when the one photo a live listing has is removed. */
export const LAST_PHOTO_WARNING =
  "eBay listings need a photo, and this leaves none. The listing comes down on the next sync. If it goes back up, eBay gives it a new item number and no watchers.";

/** Two of the seed's hand-made front photos, committed for the intake specs (about 1000 px wide). */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake");
export const PHOTO_A = path.join(FIXTURES, "03-bowe-front.jpg");
export const PHOTO_B = path.join(FIXTURES, "05-bell-front.jpg");

/** One copy as the collector types it. `price` is whole dollars, as the Price field takes it. */
export interface CopyInput {
  photo: string;
  price: string;
  note: string;
}

/** A form's "Title add-on" and what sits under it. */
export function titleAddOn(form: Locator) {
  return {
    field: form.getByRole("textbox", { name: "Title add-on", exact: true }),
    fromNote: form.getByRole("group", { name: "From your note", exact: true }),
    taken: form.getByText(TITLE_TAKEN, { exact: true }),
    /** "Title: <title> <n>/80": the title this copy would list under on eBay. */
    preview: (title: string) => form.getByText(`Title: ${title} ${title.length}/80`, { exact: true }),
  };
}

/** The card's panel, "<set> <card>", on Inventory and over the dashboard alike. */
export function cardPanel(page: Page, setLabel: string, short: string) {
  const drawer = page.getByRole("dialog", { name: new RegExp(`^${escapeRe(setLabel)} ${escapeRe(short)}`) });
  const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}`, exact: true });
  return {
    drawer,
    yourCopies,
    short,
    lines: (n: number) => yourCopies.getByRole("heading", { name: `Your copies (${n} ${n === 1 ? "line" : "lines"})`, exact: true }),
    editForm: yourCopies.getByRole("form", { name: /^Edit Raw, / }),
    addForm: drawer.getByRole("form", { name: "Add another copy", exact: true }),
    /** The line of the copy the add-on is on: "Raw, Excellent · FOX dress". */
    labelledLine: yourCopies.getByText(`Raw, Excellent · ${ADD_ON}`, { exact: true }),
    /** A line's own note, quoted among its facts. */
    note: (text: string) => yourCopies.getByText(`“${text}”`),
    said: (text: RegExp) => drawer.getByRole("status").filter({ hasText: text }),
    close: async () => {
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
    },
  };
}
export type CardPanel = ReturnType<typeof cardPanel>;

/** The photo box of a copy's Edit form. `said` is its status line: "" once nothing is being saved. */
export function photoBox(form: Locator) {
  const box = form.getByRole("region", { name: /^Photos of / });
  return {
    front: box.getByRole("button", { name: /^Open front of Raw, / }),
    noFront: box.getByText("No front photo yet"),
    noBack: box.getByText("No back photo yet"),
    addFront: box.getByRole("button", { name: "Add front", exact: true }),
    removeFront: box.getByRole("button", { name: "Remove front", exact: true, disabled: false }),
    file: box.getByLabel("Front photo file", { exact: true }),
    said: box.getByRole("status"),
  };
}

/**
 * With the card's panel open on its two lines, one copy's Edit form: `line` is what tells its Edit button
 * apart ("Raw, Excellent", or that with its add-on after it).
 * Contract: EXIT the form is open on the copy with that note, and a front photo is the only photo it has.
 */
export async function editPicturedCopy(panel: CardPanel, line: string, copy: CopyInput): Promise<void> {
  await expect(panel.lines(2)).toBeVisible();
  await panel.yourCopies.getByRole("button", { name: `Edit ${panel.short}, ${line}`, exact: true }).click();
  await expect(panel.editForm.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue(copy.note);
  const photos = photoBox(panel.editForm);
  await expect(photos.front).toBeVisible();
  await expect(photos.noBack).toBeAttached();
}

/** The one card on the open checklist, as its quantity field names it ("Quantity of <card>"). */
export async function onlyCard(boxList: Locator): Promise<string> {
  const field = boxList.getByRole("textbox", { name: /^Quantity of .+$/ });
  await expect(field).toHaveCount(1);
  const named = /^Quantity of (.+)$/.exec(await nameOf(field));
  expect(named, 'a quantity field named "Quantity of <card>"').not.toBeNull();
  return named![1];
}

/**
 * In the Set Builder with the card's checklist open: give the card a print run of 1 on its drawer.
 * Contract: EXIT the drawer is closed and the print run is saved.
 */
export async function setPrintRunOfOne(page: Page, cardNumber: string): Promise<void> {
  await editCardButton(page, cardNumber).click();
  const printRun = page.getByRole("spinbutton", { name: "Print run", exact: true });
  await expect(printRun).toHaveValue("");
  await printRun.fill("1");
  await printRun.press("Enter");
  await expect(page.getByText(/Saved Print run/)).toBeVisible();
  await page.getByRole("button", { name: "Done editing card" }).click();
  await expect(printRun).toBeHidden();
}

/**
 * The first copy: one in the box off the checklist's quantity field, then its photo, own price and note
 * in the card's panel, whose Edit form opens on the card's one line. `onForm` runs before the save.
 * Contract: ENTRY the checklist is open with the box under "Adding to". EXIT the panel is closed; returns
 * the card's id, as the address bar shows it while the panel is open (`detail=`).
 */
export async function boxFirstCopy(
  page: Page,
  checklist: Locator,
  boxList: Locator,
  panel: CardPanel,
  copy: CopyInput,
  { isMobile, onForm }: { isMobile: boolean; onForm: (form: Locator) => Promise<void> },
): Promise<string> {
  const field = quantityField(boxList, panel.short);
  await expect(field).toHaveValue("0");
  await field.fill("1");
  // The key that leaves a quantity field: Tab on a desktop, Enter on a phone.
  await page.keyboard.press(isMobile ? "Enter" : "Tab");
  await expect(page.getByRole("status").filter({ hasText: new RegExp(`^Boxed 1 more of ${escapeRe(panel.short)}\\.`) })).toBeVisible();
  await expect(field).toHaveValue("1");

  await checklist.getByRole("button", { name: `Details for ${panel.short}`, exact: true }).click();
  await expect(panel.lines(1)).toBeVisible();
  await expect(page).toHaveURL(/[?&]detail=[A-Za-z0-9_]+(&|$)/);
  const cardId = new URL(page.url()).searchParams.get("detail") ?? "";
  await expect(panel.editForm).toBeVisible();
  const photos = panel.editForm.getByRole("region", { name: /^Photos of / });
  await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(copy.photo);
  await expect(photos.getByRole("status")).toHaveText("Front photo saved.");
  await panel.editForm.getByRole("spinbutton", { name: "Price", exact: true }).fill(copy.price);
  await panel.editForm.getByRole("textbox", { name: "Notes", exact: true }).fill(copy.note);
  await onForm(panel.editForm);
  await panel.editForm.getByRole("button", { name: "Save copy", exact: true }).click();
  await expect(panel.said(new RegExp(`^Saved ${escapeRe(panel.short)}, Raw, Excellent`))).toBeVisible();
  await expect(panel.editForm).toBeHidden();
  await expect(panel.note(copy.note)).toBeVisible();
  await panel.close();
  return cardId;
}

/**
 * The second copy, through the panel's "Add another copy", into the same box, its Title add-on left
 * blank: the form shows the title the first copy already has, says so, and the add goes through anyway.
 * `onForm` runs with the form filled (the specs' axe check).
 * Contract: ENTRY the card's checklist is open and the card has one line. EXIT two lines; the panel is closed.
 */
export async function addSecondCopy(
  checklist: Locator,
  panel: CardPanel,
  copy: CopyInput,
  { box, sharedTitle, onForm }: { box: string; sharedTitle: string; onForm: () => Promise<void> },
): Promise<void> {
  await checklist.getByRole("button", { name: `Details for ${panel.short}`, exact: true }).click();
  await expect(panel.lines(1)).toBeVisible();
  // Details opens the card's one line for editing: the first copy is a 1/1 for sale, so it has the field too.
  await expect(titleAddOn(panel.editForm).preview(sharedTitle)).toBeVisible();
  await panel.editForm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel.editForm).toBeHidden();

  await panel.drawer.getByRole("button", { name: `Add another copy of ${panel.short}`, exact: true }).click();
  await expect(panel.addForm).toBeVisible();
  const home = panel.addForm.getByRole("combobox", { name: "Where it lives", exact: true });
  await home.selectOption({ label: `${box} (box, for sale)` });
  await expect(home.getByRole("option", { selected: true })).toHaveText(`${box} (box, for sale)`);
  const photos = panel.addForm.getByRole("region", { name: /^Photos of / });
  await photos.getByLabel("Front photo file", { exact: true }).setInputFiles(copy.photo);
  await expect(photos.getByRole("img", { name: "Front of your new copy", exact: true })).toBeVisible();
  await panel.addForm.getByRole("spinbutton", { name: "Price", exact: true }).fill(copy.price);
  await panel.addForm.getByRole("textbox", { name: "Notes", exact: true }).fill(copy.note);

  const addOn = titleAddOn(panel.addForm);
  await expect(addOn.field).toHaveValue("");
  // "Title:" comes with the card's facts; the error and the note's phrases hang on it.
  await expect(addOn.preview(sharedTitle)).toBeVisible();
  // The visible line describes the field; the same words are also in its live region.
  await expect(addOn.field).toHaveAccessibleDescription(new RegExp(escapeRe(TITLE_TAKEN)));
  await expect(addOn.fromNote.getByRole("button", { name: `Use ${ADD_ON}`, exact: true })).toBeVisible();
  // R2, beside that button: a phrase the other copy's note also holds sets nothing apart.
  await expect(addOn.fromNote.getByRole("button", { name: "Use hair up", exact: true })).toHaveCount(0);
  await onForm();

  // The error blocks nothing: the copy goes in under the title it shares.
  await panel.addForm.getByRole("button", { name: "Add to inventory", exact: true }).click();
  await expect(panel.addForm).toBeHidden();
  await expect(panel.said(new RegExp(`^Added ${escapeRe(panel.short)}, Raw, Excellent.*with its front photo\\.`))).toBeVisible();
  await expect(panel.lines(2)).toBeVisible();
  await expect(panel.note(copy.note)).toBeVisible();
  await panel.close();
}

/** The set on the dashboard's Sync status for one marketplace, and its tiles for a copy held on a shared title or (eBay) for a photo. */
export function sharedTitleOnDashboard(page: Page, set: string, platform: string) {
  const region = page.getByRole("region", { name: "Sync status", exact: true });
  const article = region.getByRole("article", { name: new RegExp(`\\b${escapeRe(set)}\\b.* on ${platform}$`) });
  const links = article.getByRole("link");
  return { region, article, tile: links.filter({ hasText: SHARED_TITLE_TILE }), noPhotoTile: links.filter({ hasText: NO_PHOTO_TILE }) };
}

/**
 * The dashboard's held tile, opened: the card's panel with the reason, the Edit form already on the
 * SECOND copy (its own price and note) and the keyboard on its Title add-on.
 * Contract: EXIT that form is open over the dashboard, its add-on blank and its title still the shared one.
 */
export async function openHeldCopy(
  page: Page,
  panel: CardPanel,
  held: CopyInput,
  { set, platform, reason, sharedTitle }: { set: string; platform: string; reason: string; sharedTitle: string },
): Promise<void> {
  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  const { tile } = sharedTitleOnDashboard(page, set, platform);
  await expect(tile).toHaveCount(1);
  await tile.click();
  await expect(panel.drawer).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]held=${escapeRe(reason)}(&|$)`));
  await expect(panel.drawer.getByText(heldNotice(platform), { exact: true })).toBeVisible();
  await expect(panel.lines(2)).toBeVisible();
  await expect(panel.editForm).toBeVisible();
  await expect(panel.editForm.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue(held.note);
  await expect(panel.editForm.getByRole("spinbutton", { name: "Price", exact: true })).toHaveValue(new RegExp(`^${held.price}(\\.00)?$`));
  const addOn = titleAddOn(panel.editForm);
  await expect(addOn.field).toBeFocused();
  await expect(addOn.field).toHaveValue("");
  await expect(addOn.preview(sharedTitle)).toBeVisible();
  // The visible line describes the field; the same words are also in its live region.
  await expect(addOn.field).toHaveAccessibleDescription(new RegExp(escapeRe(TITLE_TAKEN)));
}

/**
 * NEO-973: the dashboard's tile for a copy eBay holds for a photo, opened: the panel with the reason, the
 * Edit form on `held` and the keyboard on "Add front". The sync names the copy it held, so pass the SECOND
 * copy: a panel that opened the card's first copy in a box would show a copy that already has its photo.
 * Contract: EXIT that form is open over the dashboard.
 */
export async function openCopyHeldForPhoto(page: Page, panel: CardPanel, held: CopyInput, set: string): Promise<void> {
  await page.goto("/dashboard");
  await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
  const { noPhotoTile } = sharedTitleOnDashboard(page, set, "eBay");
  await expect(noPhotoTile).toHaveCount(1);
  await noPhotoTile.click();
  await expect(panel.drawer).toBeVisible();
  await expect(page).toHaveURL(/[?&]held=ebay\.noPhoto(&|$)/);
  await expect(panel.drawer.getByText(NO_PHOTO_NOTICE, { exact: true })).toBeVisible();
  await expect(panel.lines(2)).toBeVisible();
  await expect(panel.editForm.getByRole("textbox", { name: "Notes", exact: true }), "the copy with no photo is the one to fix").toHaveValue(held.note);
  const photos = photoBox(panel.editForm);
  await expect(photos.noFront).toBeAttached();
  await expect(photos.front).toHaveCount(0);
  await expect(photos.addFront).toBeFocused();
}

/**
 * The held copy's form saved, then Back: the panel closes onto the dashboard it was opened from.
 * Contract: ENTRY `openHeldCopy` and the add-on filled. EXIT the line reads its add-on; the dashboard is back.
 */
export async function saveAddOnAndGoBack(page: Page, panel: CardPanel, set: string, platform: string): Promise<void> {
  await panel.editForm.getByRole("button", { name: "Save copy", exact: true }).click();
  await expect(panel.said(new RegExp(`^Saved ${escapeRe(panel.short)}, Raw, Excellent`))).toBeVisible();
  await expect(panel.editForm).toBeHidden();
  await expect(panel.labelledLine).toBeVisible();
  // The line's buttons tell the two copies apart by it.
  await expect(panel.yourCopies.getByRole("button", { name: `Edit ${panel.short}, Raw, Excellent, ${ADD_ON}`, exact: true })).toBeVisible();
  await page.goBack();
  await expect(panel.drawer).toBeHidden();
  await expect(page).not.toHaveURL(/[?&](held|detail)=/);
  await expect(sharedTitleOnDashboard(page, set, platform).region).toBeVisible();
}
