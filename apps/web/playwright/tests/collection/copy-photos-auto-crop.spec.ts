// NEO-988 (R1): Auto crop on a saved copy's photos. A signed-in collector marks
// an ordinary Base row Have, opens its line's Edit form and adds a front and a
// back photo, each a card lying on a wide background. One press of "Auto crop"
// is accepted at once ("Cropping the photos…", "Touching it up…" on the tiles,
// the button held) and both crops land in the background: each saved file is
// now the card without its background. Undo brings back the very photos they
// added. Then, with a photo that is already just the card, a press (by keyboard)
// changes nothing and says why on that side. The note is about that photo: it
// goes with it when the sides are swapped, and goes for good when it is replaced.
//
// Why the file's size, and why the FULL-SIZE file: a tile keeps its 5:7 frame
// whatever the photo inside, so nothing in the box says "cropped". The tile's own
// thumbnail can't say it either: these scans are 1000x1400 and the card in them is
// 5:7 too, so the thumbnail is 257x360 before AND after a perfect crop. The size
// is read from the picture the card photo viewer shows, which is the saved photo
// itself (`/image`), through `servedPhotoSize` (support/photo-viewer.ts).
//
// Fixtures: `public/placeholder-fixtures/` 01 and 02 (1000x1400 drawn scans, the
// card about 714x1000 on a dark background), which the FAST photo service crops
// without the heavy model (the pair the eBay listing spec picks for the same
// reason), and `fixtures/intake/01-mcfadden-front.jpg` (992x1392, the card fills
// the frame), which the same cascade answers "already cropped".
//
// The box itself (add, replace, remove, swap) is copy-photos-add-replace-remove;
// a crop by hand is card-photo-viewer-rotate-crop-saved-copy. One side landing
// before the other, and one side failing while the other lands, depend on which
// render wins, so they are CopyPhotosField.autocrop.test.tsx's. So is axe on the
// rendering state: the scan (light and dark) can outlast a warm render.
//
// R7/R7a: writes ONLY the signed-in user's `collectionCopies`,
// `collectionCopyPhotos` and photo render tickets on the TWELFTH ordinary Base row
// of the seed's 2024 Topps Chrome Base (SET-REGISTRY.md), never the set, its cards,
// players or teams. Self-cleaning: the copy is removed through the UI, which
// detaches its photos; the bootstrap reset clears any left behind. The R2 objects
// land in the dev bucket, which expires them.
//
// R5: every collector action and our own writes (the press accepted, Undo) get
// 7 s. The only longer wait is the crops landing, EDIT_LANDS
// (support/photo-viewer.ts, Jason 2026-11-10): the same fast photo service, the
// same possible cold start, the same asynchronous new file. A photo that goes on to
// the heavy service does not fit it: for these fixtures that is a finding about the
// crop, never a reason to raise it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeRe } from "../../support/cards";
import { confirmRemoved, drillToCollectorBase, ordinaryBaseRows, shortNameOf } from "../../support/collection";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { EDIT_LANDS, photoViewer, servedPhotoSize } from "../../support/photo-viewer";
import { placeholderScans } from "../../support/placeholder-intake";

/** The size of both drawn scans: under the 1600px a saved photo is held to, so it is saved as it is. */
const SCAN = { w: 1000, h: 1400 };
/** A photo that is already just the card. */
const CARD_ONLY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "intake", "01-mcfadden-front.jpg");
const CARD_ONLY_SIZE = { w: 992, h: 1392 };

test(
  "Collection: Auto crop trims a copy's front and back photos to the card, Undo brings them back, and a photo already cropped says so",
  { tag: ["@collection"] },
  async ({ page, signIn }) => {
    const [frontScan, backScan] = placeholderScans("placeholder-fixtures");
    await signIn("/collection");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible({ timeout: LAUNCH_GATE });
    const tabs = page.getByRole("navigation", { name: "Collection sections" });
    await tabs.getByRole("link", { name: "Checklists", exact: true }).click();
    const checklist = await drillToCollectorBase(page);

    const row = ordinaryBaseRows(checklist).nth(11);
    await expect(row).toBeVisible();
    const { short, number } = await shortNameOf(row);
    // The Binder picker opens on All, a view that adds nothing (NEO-374): pick Main first.
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "Main" });
    const haveOff = checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false });
    await expect(haveOff).not.toHaveAttribute("aria-disabled", "true");
    await haveOff.click();
    await expect(checklist.getByRole("button", { name: `Have ${short}, Raw, Excellent`, exact: true, pressed: true })).toBeVisible();
    // From here the copy exists until the last step removes it. A crop that never
    // lands must not leave it for the worker's next run: the finally removes it (R7).
    let copyLeft = true;
    const drawer = page.getByRole("dialog", { name: new RegExp(`^2024 Topps Chrome ${escapeRe(short)}`) });
    const yourCopies = drawer.getByRole("region", { name: `Your copies of ${short}` });
    try {
      // --- The line's Edit form, with a front and a back that show their background ----------
      await checklist.getByText(`#${number}`, { exact: true }).click();
      const form = yourCopies.getByRole("form", { name: "Edit Raw, Excellent", exact: true });
      await expect(form).toBeVisible();
      const panel = form.getByRole("region", { name: /^Photos of / });
      const status = panel.getByRole("status");
      const autoCrop = panel.getByRole("button", { name: "Auto crop", exact: true });
      const undo = panel.getByRole("button", { name: "Undo", exact: true });
      // Nothing to crop yet, so nothing offers to (the empty side is there: R2's positive anchor).
      await expect(panel.getByText("No front photo yet")).toBeAttached();
      await expect(autoCrop).toHaveCount(0);
      await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(frontScan);
      await expect(status).toHaveText("Front photo saved.");
      await panel.getByLabel("Back photo file", { exact: true }).setInputFiles(backScan);
      await expect(status).toHaveText("Back photo saved.");

      const tileOf = (side: "front" | "back") =>
        panel.getByRole("button", { name: `Open ${side} of Raw, Excellent`, exact: true });
      const pictureOf = (side: "front" | "back") =>
        tileOf(side).getByRole("img", { name: `${side === "front" ? "Front" : "Back"} of Raw, Excellent`, exact: true });
      /** The saved photo's own size: open it, read the full-size file the viewer shows, close it. */
      const savedSize = async (side: "front" | "back") => {
        await tileOf(side).click();
        const viewer = photoViewer(page, side, short);
        const picture = viewer.getByRole("img", { name: `${side === "front" ? "Front" : "Back"} of ${short}`, exact: true });
        // Never the thumbnail: it is the same size before and after (see the header).
        await expect(picture).toHaveAttribute("src", /\/copy-photo\/[0-9a-f]{32}\/image$/);
        const size = await servedPhotoSize(page, picture, "src", "copy");
        await viewer.getByRole("button", { name: "Close", exact: true }).click();
        await expect(viewer).toBeHidden();
        return size;
      };

      // The photos as added: the whole scan, the precondition the crop changes (R2).
      expect(await savedSize("front"), "the front as added").toEqual(SCAN);
      expect(await savedSize("back"), "the back as added").toEqual(SCAN);
      const frontAsAdded = (await pictureOf("front").getAttribute("src")) ?? "";
      const backAsAdded = (await pictureOf("back").getAttribute("src")) ?? "";
      expect(frontAsAdded, "the two sides are two photos").not.toBe(backAsAdded);

      // --- Auto crop: accepted at once, and held while it works -------------------------------
      await autoCrop.click();
      await expect(status).toHaveText("Cropping the photos…");
      await expect(autoCrop).toBeDisabled();
      // Either tile will do: whichever lands first stops saying it.
      await expect(panel.getByText("Touching it up…", { exact: true }).first()).toBeVisible();

      // --- Both crops land --------------------------------------------------------------------
      // The button is free again only once BOTH sides are settled, cropped or not, so a side
      // that failed is reported by its own words below and not as a wait that ran out.
      // The render: the PIPELINE exception (EDIT_LANDS).
      await expect(autoCrop).toBeEnabled({ timeout: EDIT_LANDS });
      await expect(status).toHaveText("Front and back photos cropped.");
      await expect(panel.getByText("Touching it up…", { exact: true })).toHaveCount(0);
      await expect(pictureOf("front")).not.toHaveAttribute("src", frontAsAdded);
      await expect(pictureOf("back")).not.toHaveAttribute("src", backAsAdded);
      await expect(undo).toBeEnabled();
      await expectAccessible(page, { within: drawer, label: "Card drawer, photos auto cropped, Undo offered" });

      // Each saved file is the card now: the background gone from both ways, the whole card
      // kept (about 714x1000), and still a card's 5:7.
      for (const side of ["front", "back"] as const) {
        const size = await savedSize(side);
        expect(size.w, `the ${side}'s width is the card's`).toBeGreaterThan(650);
        expect(size.w, `the ${side}'s width is the card's`).toBeLessThan(780);
        expect(size.h, `the ${side}'s height is the card's`).toBeGreaterThan(930);
        expect(size.h, `the ${side}'s height is the card's`).toBeLessThan(1080);
        expect(Math.abs(size.w / size.h - 5 / 7), `the ${side} is a card's shape`).toBeLessThan(0.04);
      }

      // --- Undo: the very photos they added, both of them -------------------------------------
      await undo.click();
      await expect(status).toHaveText("Front and back photos are back.");
      await expect(undo).toHaveCount(0);
      // The button that had the keyboard is gone; the side's own button takes it.
      await expect(panel.getByRole("button", { name: "Replace front", exact: true })).toBeFocused();
      await expect(pictureOf("front")).toHaveAttribute("src", frontAsAdded);
      await expect(pictureOf("back")).toHaveAttribute("src", backAsAdded);
      expect(await savedSize("front"), "the front is whole again").toEqual(SCAN);
      expect(await savedSize("back"), "the back is whole again").toEqual(SCAN);
      await expect(autoCrop).toBeEnabled();

      // --- A photo that is already just the card: nothing changes, and it says why ------------
      await panel.getByRole("button", { name: "Remove back", exact: true }).click();
      await expect(status).toHaveText("Back photo removed.");
      await panel.getByLabel("Front photo file", { exact: true }).setInputFiles(CARD_ONLY);
      await expect(status).toHaveText("Front photo saved.");
      await expect(pictureOf("front")).not.toHaveAttribute("src", frontAsAdded);
      const cardOnly = (await pictureOf("front").getAttribute("src")) ?? "";
      // By keyboard this time; one photo, so one is what it says.
      await autoCrop.press("Enter");
      await expect(status).toHaveText("Cropping the photo…");
      await expect(autoCrop).toBeDisabled();
      // Settled, as above (EDIT_LANDS).
      await expect(autoCrop).toBeEnabled({ timeout: EDIT_LANDS });
      await expect(status).toHaveText("Front: This photo is already cropped.");
      await expect(tileOf("front")).toHaveAccessibleDescription("Not cropped");
      await expect(undo).toHaveCount(0);
      await expect(pictureOf("front")).toHaveAttribute("src", cardOnly);
      await expectAccessible(page, { within: drawer, label: "Card drawer, a photo Auto crop left as it was" });
      expect(await savedSize("front"), "the photo is as it was added").toEqual(CARD_ONLY_SIZE);

      // --- The note belongs to the photo: a swap takes it along, a new photo ends it -----------
      // One photo is enough to swap: it moves to the empty side. The status line runs its own
      // words and the note together, so the whole line is asserted: "Front: ..." is gone from it.
      await panel.getByRole("button", { name: "Swap front and back", exact: true }).click();
      await expect(status).toHaveText("Front and back swapped.Back: This photo is already cropped.");
      await expect(panel.getByText("No front photo yet")).toBeAttached();
      await expect(pictureOf("back")).toHaveAttribute("src", cardOnly);
      await expect(tileOf("back")).toHaveAccessibleDescription("Not cropped");
      // Replaced, not removed: a side with no photo could show no note whatever was kept.
      await panel.getByLabel("Back photo file", { exact: true }).setInputFiles(backScan);
      await expect(status).toHaveText("Back photo saved.");
      await expect(pictureOf("back")).not.toHaveAttribute("src", cardOnly);
      await expect(tileOf("back")).toHaveAccessibleDescription("");
      await expect(autoCrop).toBeEnabled();

      // --- Remove the copy (self-cleaning, R7) --------------------------------------------------
      await page.keyboard.press("Escape");
      await expect(form).toBeHidden();
      await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
      await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
      // The list empties optimistically; "Removed ..." is the server's answer. Wait for it
      // before the drawer closes, and only then count the copy as gone.
      await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
      copyLeft = false;
      await drawer.getByRole("button", { name: "Close card detail" }).click();
      await expect(drawer).toBeHidden();
      await expect(checklist.getByRole("button", { name: `Have ${short}`, exact: true, pressed: false })).toBeVisible();
    } finally {
      if (copyLeft) {
        // The body failed with the copy still there. Remove it from a fresh page;
        // a failure here is noted, never thrown over the body's own error.
        try {
          await page.goto("/collection?tab=checklists");
          const again = await drillToCollectorBase(page);
          await again.getByRole("button", { name: `Details for ${short}`, exact: true }).click();
          await yourCopies.getByRole("button", { name: `Remove ${short}, Raw, Excellent`, exact: true }).click();
          await expect(yourCopies.getByText("None yet. Fill in what you know below and add it.")).toBeVisible();
          // Leaving before the server answers could drop the Remove; wait for its notice.
          await confirmRemoved(drawer, `Removed ${short}, Raw, Excellent`);
        } catch (e) {
          test.info().annotations.push({ type: "cleanup", description: `copy of ${short} left behind: ${String(e).slice(0, 200)}` });
        }
      }
    }
  },
);
