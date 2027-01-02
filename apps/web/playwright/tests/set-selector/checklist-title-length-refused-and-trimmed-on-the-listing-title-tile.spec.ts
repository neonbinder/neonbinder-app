// Origin: .maestro/flows/set-selector/checklist-title-length-limits-and-fixer.yaml (Maestro suite retired in NEO-341; see git history)
//
// R1: listing length limits. The card drawer refuses a title over 80 and warns
// on a variation over 65; the card then waits in the Tidy Up walk (NEO-645),
// where its "Listing title" tile shows the 80 meter, keeps a typed title that
// cannot fit in an editor that refuses it, regenerates a variation's title by
// the NEO-693 cut ("Variation: <name>" down to "Variation"), and trims the variation, then
// offers the trim to the other cards with the same variation ("Apply to the 2
// cards with the same variation" -> "Applied to 2 cards."). Every walk write
// rebuilds the title from the card's facts (NEO-645 T4), so the saved trim
// retitles #101 with the variation in it, and Apply to all retitles both other
// cards, the one whose title was typed by hand included (only the variation is
// compared; a typed title is overwritten).
//
// The trim goes below 65 on purpose. NEO-693 (Jason, 2026-11-29): a variation
// card's title says "Variation: <name>"; the quiet cut shortens it to "VAR:
// <name>" (step 4), and only from the Tidy Up line may the name go ("Variation"
// at step 21 when that alone fits, "VAR" at step 25). With 64 characters of name the
// rebuilt title still has to leave the name out (`assessListingTitle`).
// Trimmed to "Gold" the rebuilt title keeps "VAR: Gold" (or "Variation: Gold")
// and leaves out nothing but the TC chip on every worker (a card with a team and
// no player is born a Team Card, NEO-915; a chip is the first thing a full title drops).
// Before NEO-693 the name was never cut, so Regenerate on the tile rebuilt an
// over-80 title; now it rebuilds one that fits, so on #101 the refusing editor
// is proved with a typed title. A REGENERATED title over 80 is proved last, on
// a second checklist under the same set: an insert whose long name (a level's
// name is part of the description, never cut) keeps the rebuilt title over 80
// with every cut taken, and Regenerate keeps it in the editor that refuses it.
// NEO-839: that title is over 80 as saved and as rebuilt, and the footer counts it
// once ("1 to fix", Save & next held). Then the case an operator hits: a title that
// fits is saved, and Regenerate brings back one over 80. It is in the box only, yet
// the tile is pink, the footer says 1 to fix and Save & next is held; Esc puts the
// saved title back with the walk still open, and Save & next takes the card. Last, a title
// edited in the box and never saved with Save title: an emptied box holds the card (one to fix,
// no "Fits now"), and once it fits Save & next writes it and moves on (the card reads back the edit).
// Last of all, a second card born over 80: its box holds the stored title (one to fix), a title
// typed to fit lets the card go (the stored one no longer holds it, Jason), and Save & next alone
// writes the trim and moves on.
//
// NEO-645: a card's own name is always in its title, after the levels and
// before the number, and is never cut. These cards have no player, so each
// card's name is its title's subject. The names are short fixed words, not
// minted: the set is this attempt's alone, so nothing needs them unique, and a
// token-length name would push the team out of the trimmed title. The set and
// team names are the token padded to its longest (12 characters), so every
// worker builds the same titles and each is asserted exactly: NEO-713 picks the
// small trims (here only the "#") per title by the fewest characters, so a title
// at the 80 boundary keeps or loses its "#" by the token's length. NEO-1099
// (Jason, 2026-12-31: "Yes, filler never costs"): "Insert" is in a title only
// when nothing had to be trimmed for it.
// Every title below was computed with `assessListingTitle` at that length.
//
// Fixture: a per-worker hand-made set (R7a, `tlf-` in SET-REGISTRY.md) with
// three cards: #101 (the one the drawer checks are made on), #102 (generated
// title) and #103 (title typed by hand), all with the same over-long variation
// and the same minted team. Desktop and mobile: one spec; the only branch is
// the phone's wrapping check (NEO-535), keyed on `isMobile`.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import { setBuilderReady, drillToCustom } from "../../support/set-builder";
import { expectNoOverCapLook, expectOverCapLook } from "../../support/theme";
import {
  expectWalkLeft,
  finishTidyWalk,
  mustFixLine,
  needsYouPill,
  openTidyWalk,
  saveAndNext,
  saveForLater,
  tidyCardHeader,
  tidyFooterButton,
  tidyTile,
  tidyUpName,
  tidyWalk,
} from "../../support/tidy-walk";

test(
  "Listing length limits — an over-long card title is refused, and the Tidy Up walk's Listing title tile meters, regenerates and trims it",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const id = env.ATTEMPT_ID;
    // Short single-token names (R7a, `tlf` in SET-REGISTRY.md), each padded to the longest
    // ATTEMPT_TOKEN (12) so every worker builds the same titles (NEO-713, header): the whole
    // generated title, the card's name, "Insert" and the sport included, fits 80 (78 for #101,
    // 79 for #102 and #103). A card with a team and no player is born a Team Card (NEO-915), and
    // its TC chip is the first thing a full title gives up. With both the chip and "Insert" #101
    // is 81: its "#" alone would make 80, but filler never costs a trim (NEO-1099), so "Insert"
    // goes and the "#" and TC stay (74). #102 and #103 are 82 with both, more than the "#" saves,
    // so they leave TC out and keep "Insert" (79). The set is per attempt, so its cards can
    // carry plain numbers.
    const num = "101";
    const team = `TLF${env.ATTEMPT_TOKEN}`.padEnd(15, "x");
    // The cards' own names (NEO-645: in every title, ahead of the number).
    const name = "Capper";
    // `tlfset`, never `tlf` + the token: a set name equal to the team's (TLF + the token,
    // case-folded) is a repeat the generator leaves out of the title.
    const set = `tlfset${env.ATTEMPT_TOKEN}`.padEnd(18, "x");
    const edit = page.getByRole("button", { name: new RegExp(`^Edit card ${num}(, .*)?$`) });
    const cardName = page.getByRole("textbox", { name: "Card name" });
    const cardTitle = page.getByRole("textbox", { name: "Card title", exact: true });
    // NEO-645: an over-long variation is BLUE (worth a check), never pink: the row's mark says so.
    const attentionBadge = page.getByRole("img", {
      name: new RegExp(`^Card ${num}(, .*)? is worth a check: (.*; )?variation text is over the 65-character limit(; .*)?$`),
    });
    const drawer = page.getByRole("dialog", { name: /^Card #/ });
    // NEO-665: what a title left out is the "Left out to fit" list, one pill per item. Every
    // pill but the last ends in an sr-only ", ", and a RegExp is matched against the raw text.
    const pill = (item: string) => new RegExp(`^${escapeRe(item)}(,\\s*)?$`);
    const leftOutList = (within: typeof drawer) => within.getByRole("list", { name: "Left out to fit", exact: true });
    // Born with nothing left out ("Insert" is filler, never listed), the card's name after the
    // level and before the number.
    const generated = new RegExp(`^2024 Topps ${set} Base ${name} #${num} ${team} Baseball TC$`);
    const variationText = "Gold Refractor Image Variation Wearing Sunglasses Holding Bat In Dugout";
    // What the trim saves: short enough that the rebuilt title says "VAR: Gold" and leaves
    // out only the TC chip (NEO-693, NEO-915). "Gold Refractor" does not: it is cut to "Variation".
    const trimmed = "Gold";
    expect(variationText.startsWith(`${trimmed} `)).toBe(true);
    // The title every walk write rebuilds once the trim lands: only TC left out. NEO-693: a
    // variation reads "Variation: <name>", shortened first to "VAR: <name>" (step 4, quiet).
    // With " VAR: Gold" and no TC or "Insert" (step 7) the title is 81 for #101: its "#" alone
    // makes 80. The one-letter-longer #102/#103 names make it 82, one more than the "#" saves,
    // so the sport goes (step 9), and "Insert" then fits with nothing trimmed for it (80, "#"
    // kept). The name, the number and the team stay. Exact, so a wrong pick (or a cut piece
    // kept) fails here.
    const retitled = (n: string, subject: string) =>
      n === num
        ? `2024 Topps ${set} Base ${subject} ${n} VAR: ${trimmed} ${team} Baseball`
        : `2024 Topps ${set} Base Insert ${subject} #${n} VAR: ${trimmed} ${team}`;
    const generatedSibling = { num: "102", name: `${name}B` };
    const typedSibling = { num: "103", name: `${name}C` };
    const typedTitle = `Typed by hand ${env.ATTEMPT_TOKEN} 103`;
    const siblingEdit = (n: string) => page.getByRole("button", { name: new RegExp(`^Edit card ${n}(, .*)?$`) });
    const siblingMark = (n: string) =>
      page.getByRole("img", { name: new RegExp(`^Card ${n}(, [^:]+)? (needs attention|is worth a check): `) });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // A hand-made Base insert under the real Baseball / 2024 / Topps.
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: "Base",
    });

    // ── A card with a brand-new team, so the generated title has a team in it ──
    await page.getByRole("button", { name: "Open add card form" }).click();
    await page.getByRole("textbox", { name: "Card number" }).fill(num);
    await cardName.fill(name);
    await page.getByRole("button", { name: "Add team" }).click();
    const teamSearch = page.getByRole("textbox", { name: "Search teams" });
    await teamSearch.fill(team);
    await teamSearch.press("Enter");
    const newTeam = page.getByRole("dialog", { name: `New team: ${team}` });
    await expect(newTeam).toBeVisible();
    await expect(newTeam.getByRole("textbox", { name: "New team name" })).toHaveValue(team);
    await expectAccessible(page, { within: newTeam, label: "New team dialog" });
    await newTeam.getByRole("button", { name: `Create team ${team}` }).click();
    await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
    // Focusing another field closes the team search.
    await cardName.click();
    await expect(page.getByRole("textbox", { name: "Search teams" })).toBeHidden();
    await page.getByRole("button", { name: "Submit new card" }).click();

    await edit.click();
    await expect(cardName).toBeVisible();

    // ── An over-long listing title is refused ──
    // NEO-606: the whole box says so, not only the note under it: the field is
    // invalid to a screen reader and wears the error pink, and the note is the
    // same pink. Trimmed to fit, all of it lets go.
    const overTitle = "NEO101PAD-EXTREMELY-LONG-LISTING-TITLE-SUFFIX-THAT-BLOWS-PAST-THE-EIGHTY-CHARACTER-CAP";
    // The length note ("Title is N characters — M over the 80-character limit"),
    // not the refused save's own alert, which keeps the danger ink.
    const overNote = drawer.getByRole("alert").filter({ hasText: /^Title is \d+ characters/ });
    await expect(cardTitle).toBeVisible();
    await cardTitle.fill(overTitle);
    await expect(page.getByText(/over the 80-character limit/)).toBeVisible();
    const shorten = page.getByText(/Shorten it before saving/);
    await expect(shorten).toBeVisible();
    await expect(cardTitle).toHaveAttribute("aria-invalid", "true");
    await expectOverCapLook(cardTitle, overNote);
    await expectAccessible(page, { within: drawer, label: "Card detail drawer, over-long title refused" });
    // Trimmed to 80, it fits: no longer invalid, no pink, no note.
    await cardTitle.fill(overTitle.slice(0, 80));
    await expect(drawer.getByText("80/80", { exact: true })).toBeVisible();
    await expect(cardTitle).not.toHaveAttribute("aria-invalid", "true");
    await expect(overNote).toHaveCount(0);
    await expectNoOverCapLook(cardTitle);
    // Back over the cap, for the refusal below.
    await cardTitle.fill(overTitle);
    await expect(cardTitle).toHaveAttribute("aria-invalid", "true");

    await cardTitle.press("Enter");
    await expect(page.getByText(/Saved Card title/)).toBeHidden();
    await expect(cardName).toBeVisible();
    await expect(cardTitle).toHaveValue(/NEO101PAD/);
    await expect(shorten).toBeVisible();

    // Regenerating asks twice before it replaces typed text, then rebuilds it.
    const regenerate = page.getByRole("button", { name: "Regenerate card title" });
    await regenerate.click();
    await expect(page.getByText(/Regenerate again to replace the title you have typed/)).toBeVisible();
    await regenerate.click();
    await expect(cardTitle).not.toHaveValue(/NEO101PAD/);
    await expect(cardTitle).toHaveValue(generated);
    await expect(shorten).toBeHidden();

    // ── NEO-535: the title is ONE line in a wrapping field ──
    // A line break typed or pasted reads as a space, Enter still saves (it is
    // not a new line here), and the field wraps: on a phone an 80-character
    // title takes two lines or more, so none of it is cut off. (On a desktop
    // drawer 80 characters fit on one line, so its height proves nothing there.)
    const eighty = "Wrap check title ".repeat(5).slice(0, 80);
    expect(eighty).toHaveLength(80);
    await cardTitle.fill(eighty.replace(" Wrap", "\nWrap"));
    await expect(cardTitle).toHaveValue(eighty);
    if (isMobile) {
      const titleBox = await cardTitle.boundingBox();
      const nameBox = await cardName.boundingBox();
      if (!titleBox || !nameBox) throw new Error("the title and the card name fields must be measurable");
      expect(titleBox.height, "the title field wraps: taller than the one-line Card name input").toBeGreaterThan(
        nameBox.height * 1.3,
      );
    }
    await cardTitle.press("Enter");
    await expect(page.getByText(/Saved Card title/)).toBeVisible();
    await expect(cardTitle).toHaveValue(eighty);

    // ── NEO-535: Regenerate rebuilds the Description too, when it reads as the
    // builder's own ──
    // The facts already moved the builder's text along with every edit, so a
    // STALE builder text is made by hand here: the card's own description with
    // one fact line it does not have (a Rookie line). It still reads as the
    // builder's, so Regenerate rebuilds it (and says so); a description an
    // operator wrote in their own words is left alone.
    const description = drawer.getByRole("textbox", { name: "Card description", exact: true });
    const builtDescription = await description.inputValue();
    expect(builtDescription).toContain(`#${num}`);
    await description.fill(`${builtDescription}\nRookie Card (RC).`);
    await cardName.click(); // leaving the field saves it
    await expect(page.getByText(/Saved Card description/)).toBeVisible();
    await regenerate.click();
    await expect(cardTitle).toHaveValue(generated);
    await expect(description).toHaveValue(builtDescription);
    await expect(page.getByText(/Description rebuilt/).first()).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card detail drawer, description rebuilt" });

    const handWritten = `Typed by hand for ${id}: not the builder's words.`;
    await description.fill(handWritten);
    await cardName.click();
    await expect(page.getByText(/Saved Card description/)).toBeVisible();
    await regenerate.click();
    // The next write the drawer makes (below) is queued behind Regenerate's
    // own, so once "Saved Variation" shows, a rebuild would have landed.
    const variation = page.getByRole("textbox", { name: "Card variation", exact: true });

    // ── An over-long variation is saved, but flagged ──
    // NEO-606: past 65 the box wears the error pink with its note; it is advice,
    // not a refusal, so the field is never marked invalid.
    const variationNote = drawer.getByText(/a marketplace that caps this field will reject the value/);
    await variation.fill(variationText);
    await expect(variationNote).toBeVisible();
    await expectOverCapLook(variation, variationNote);
    await expect(variation).not.toHaveAttribute("aria-invalid", "true");
    await expectAccessible(page, { within: drawer, label: "Card detail drawer, over-long variation warned" });
    await variation.press("Enter");
    await expect(page.getByText(/Saved Variation/)).toBeVisible();
    await expect(description).toHaveValue(handWritten);
    await expect(page.getByText(/Description rebuilt/)).toHaveCount(0);
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardName).toBeHidden();

    // ── NEO-535: a freshly opened card says what its title left out, and what
    // it was built from, with no Regenerate press ──
    await edit.click();
    await expect(cardName).toBeVisible();
    // The variation is the one pill (NEO-665).
    await expect(leftOutList(drawer).getByRole("listitem")).toHaveText([pill(variationText)]);
    const builtFrom = drawer.getByRole("list", { name: "Title built from" });
    await expect(builtFrom.getByRole("listitem").filter({ hasText: `#${num}` })).toBeVisible();
    await expect(builtFrom.getByRole("listitem").filter({ hasText: team })).toBeVisible();
    // A plain card names no autograph, short print or parallel: none of those
    // is a chip (a chip would claim a fact the card does not have).
    await expect(builtFrom.getByRole("listitem").filter({ hasText: /^(Auto|Short print|Parallel)/ })).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card detail drawer, opened with what the title left out" });
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardName).toBeHidden();

    // ── Two more cards with the same over-long variation, for the trim's Apply to all ──
    // Each takes the existing minted team in the form (a teamless card would be pink), then its
    // variation in the drawer; #103's title is then typed by hand.
    for (const sibling of [generatedSibling, typedSibling]) {
      await page.getByRole("button", { name: "Open add card form" }).click();
      await page.getByRole("textbox", { name: "Card number" }).fill(sibling.num);
      await cardName.fill(sibling.name);
      await page.getByRole("button", { name: "Add team" }).click();
      await page.getByRole("textbox", { name: "Search teams" }).fill(team);
      await page.getByRole("option", { name: new RegExp(`^Add ${team}( · .*)?$`) }).click();
      await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
      await cardName.click();
      await expect(page.getByRole("textbox", { name: "Search teams" })).toBeHidden();
      await page.getByRole("button", { name: "Submit new card" }).click();
      await siblingEdit(sibling.num).click();
      await expect(variation).toBeVisible();
      await variation.fill(variationText);
      await variation.press("Enter");
      await expect(variation).toHaveValue(variationText);
      if (sibling === typedSibling) {
        await cardTitle.fill(typedTitle);
        await cardTitle.press("Enter");
        await expect(cardTitle).toHaveValue(typedTitle);
      }
      await page.getByRole("button", { name: "Done editing card" }).click();
      await expect(cardName).toBeHidden();
    }
    // Read back from the stored cards: the variation landed on both, and #103 kept its typed title.
    for (const sibling of [generatedSibling, typedSibling]) {
      await siblingEdit(sibling.num).click();
      await expect(variation).toHaveValue(variationText);
      await expect(cardTitle).toHaveValue(
        sibling === typedSibling ? typedTitle : new RegExp(`${sibling.name} #${sibling.num} ${team} Baseball$`),
      );
      await page.getByRole("button", { name: "Done editing card" }).click();
      await expect(cardName).toBeHidden();
    }

    // The row carries the blue mark, and the checklist counts the card.
    await expect(attentionBadge).toBeVisible();
    // The header's pill (NEO-335): its visible text is its accessible name, so
    // the exact name is the exact count (all three cards, for the variation).
    // Blue only, so no ", N to fix".
    await expect(needsYouPill(page)).toHaveAccessibleName("3 need you");
    await expectAccessible(page, { label: "Checklist with a worth-a-check mark for an over-long variation" });

    // ── NEO-645: the walk, opened by hand from the pill ──
    // NEO-497: named for the checklist it tidies (year and set; the checklist is
    // the Base row under Insert, and the walk's name drops a trailing "Base").
    // The listing title does not: under an Insert type a row called Base is an
    // ordinary insert (NEO-609), so its name stays in the title like any level's.
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set }) });
    // Walk order is the card number: #101 first, of the three (the header names the variation).
    await expect(tidyCardHeader(page, `#${num} · ${variationText} · ${name}`)).toBeVisible();
    await expectWalkLeft(page, 3, 3);
    const walk = tidyWalk(page);
    const titleTile = tidyTile(page, "Listing title");
    // Blue (should check), not pink: the stored title fits, only the variation is over.
    await expect(titleTile).toHaveAccessibleDescription("To check");
    // A title that fits is shown as text with its meter, not opened for editing.
    const shownTitle = titleTile.getByText(generated);
    await expect(shownTitle).toBeVisible();
    const stored = (await shownTitle.textContent()) ?? "";
    expect(stored.length, "the stored title fits the 80 cap").toBeLessThanOrEqual(80);
    await expect(titleTile.getByText(`${stored.length}/80`, { exact: true })).toBeVisible();
    const titleBox = titleTile.getByRole("textbox", { name: `Card title for #${num}`, exact: true });
    await expect(titleBox).toHaveCount(0);
    await expect(titleTile.getByRole("button", { name: "Edit title", exact: true })).toBeVisible();
    // What the stored title left out (NEO-535), read off the tile: the variation, its one pill (NEO-665).
    const leftOutPills = leftOutList(titleTile).getByRole("listitem");
    await expect(leftOutPills).toHaveText([pill(variationText)]);
    // The variation over 65 gets its trim editor, pink with its note (advice, never invalid).
    const trim = titleTile.getByRole("textbox", { name: "Trim the variation", exact: true });
    const trimNote = titleTile.getByText(/a marketplace that caps this field will reject the value/);
    await expect(trim).toHaveValue(variationText);
    await expectOverCapLook(trim, trimNote);
    await expect(trim).not.toHaveAttribute("aria-invalid", "true");
    // Blue never holds the card: Save & next is usable and no "to fix" line shows (R2).
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expect(mustFixLine(page)).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, Listing title tile with an over-long variation" });

    // ── A title over 80 typed in the tile is kept in an editor that refuses it: pink, with its
    // meter saying how far over; nothing is saved. A line break typed or pasted reads as a
    // space (one line, NEO-535). ──
    const regenerateOnTile = titleTile.getByRole("button", { name: "Regenerate card title", exact: true });
    const typedOver = `${stored} ${variationText}`;
    expect(typedOver.length, "the typed title is over the cap").toBeGreaterThan(80);
    const overLine = titleTile.getByText("Over the limit, so it opens ready to edit.", { exact: true });
    await titleTile.getByRole("button", { name: "Edit title", exact: true }).click();
    await expect(titleBox).toHaveValue(stored);
    await titleBox.fill(`${stored}\n${variationText}`);
    await expect(titleBox).toHaveValue(typedOver);
    await expect(titleBox).toHaveAttribute("aria-invalid", "true");
    await expect(overLine).toBeVisible();
    await expect(titleTile.getByText(`${typedOver.length}/80`, { exact: true })).toBeVisible();
    await expect(titleTile.getByText(`${typedOver.length - 80} over`, { exact: true })).toBeVisible();
    await expect(titleTile.getByRole("button", { name: "Save title", exact: true })).toBeDisabled();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a typed title kept over 80 in the editor" });

    // Typed back to the stored title, it fits and says so; the note names what was left out.
    await titleBox.fill(stored);
    await expect(titleBox).not.toHaveAttribute("aria-invalid", "true");
    await expect(titleTile.getByText("Fits now. Enter saves it.", { exact: true })).toBeVisible();
    await expect(overLine).toHaveCount(0);
    await expect(leftOutPills).toHaveText([pill(variationText)]);
    // Over again, and Regenerate over typed text asks once more first.
    await titleBox.fill(typedOver);
    await expect(overLine).toBeVisible();
    await regenerateOnTile.click();
    await expect(titleTile.getByText("Regenerate again to replace the title you have typed.", { exact: true })).toBeVisible();
    await expect(titleBox).toHaveValue(typedOver);

    // ── Regenerate (NEO-693, Jason 2026-11-29): the card is a variation, so its title says
    // "Variation: <name>". This name never fits, so the cut takes "VAR: <name>" down to
    // "Variation" (step 21: that cut alone brings the title to 80), the name is what was left
    // out, and the rebuilt title fits: Regenerate saves it and the editor closes. The card's
    // name is never cut (NEO-645), so it stays between the level and the number. With
    // " Variation" and no TC or "Insert" the title is 81, and the "#" alone makes 80: the number,
    // the team and the sport stay. ──
    await regenerateOnTile.click();
    await expect(titleBox).toHaveCount(0);
    await expect(titleTile.getByRole("button", { name: "Edit title", exact: true })).toBeVisible();
    const regenerated = titleTile.getByText(`2024 Topps ${set} Base ${name} ${num} Variation ${team} Baseball`, {
      exact: true,
    });
    await expect(regenerated).toBeVisible();
    await expect(shownTitle).toHaveCount(0);
    // The title is full, so the TC chip is out of it too.
    await expect(leftOutPills).toHaveText([pill(variationText), pill("TC")]);

    // ── The variation trimmed: at 65 the note and the pink go ──
    await trim.fill(variationText.slice(0, 65));
    await expect(trimNote).toHaveCount(0);
    await expect(titleTile.getByText("65/65", { exact: true })).toBeVisible();
    await expectNoOverCapLook(trim);
    // Trimmed to a variation the rebuilt title can carry (the header's note), and saved.
    await trim.fill(trimmed);
    await expect(titleTile.getByText(`${trimmed.length}/65`, { exact: true })).toBeVisible();
    await titleTile.getByRole("button", { name: "Save variation", exact: true }).click();
    await expect(titleTile.getByRole("status").filter({ hasText: "Variation saved." })).toBeVisible();
    await expect(trim).toHaveValue(trimmed);
    // NEO-645 T4: the walk's write rebuilt the title, the variation in it and only the chip left out.
    await expect(titleTile.getByText(retitled(num, name), { exact: true })).toBeVisible();
    await expect(leftOutPills).toHaveText([pill("TC")]);
    // ── Apply to all: the trim offered to the two other cards with the same variation ──
    // The hand-typed title on #103 is no reason to leave it out: only the variation is compared,
    // and the write rebuilds its title like any walk write.
    const applyTrim = titleTile.getByRole("button", { name: "Apply to the 2 cards with the same variation", exact: true });
    await applyTrim.click();
    const applied = titleTile.getByRole("status").filter({ hasText: /^(Applying…|Applied|No cards changed)/ });
    await expect(applied).toHaveText("Applied to 2 cards.");
    await expect(titleTile.getByText(/left as (it was|they were)/)).toHaveCount(0);

    // ── Save & next: #101's blue is seen and the walk ends. The trim was the only thing #102 and
    // #103 needed, so Apply to all took both out of the walk (it counted three cards above):
    // the end screen counts the one card fixed here ──
    await saveAndNext(page);
    await expect(walk.getByText("All tidy. Nothing on this checklist needs you.", { exact: true })).toBeVisible();
    await expectWalkLeft(page, 0, 3);
    await expect(walk.getByText("1 card fixed, 0 skipped. Totally rad.", { exact: true })).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, all tidy" });
    // The walk's place is in the address: Back steps to the card, Forward to the end again.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]tidy=(?!done)/);
    await expect(titleTile).toBeVisible();
    await expect(walk.getByText("All tidy. Nothing on this checklist needs you.", { exact: true })).toHaveCount(0);
    await page.goForward();
    await expect(walk.getByText("All tidy. Nothing on this checklist needs you.", { exact: true })).toBeVisible();
    await finishTidyWalk(page);

    // The save WROTE: the row's mark and the pill are gone, the card stays.
    await expect(page.getByText(`#${num}`, { exact: true })).toBeVisible();
    await expect(attentionBadge).toHaveCount(0);
    await expect(needsYouPill(page)).toHaveCount(0);
    // Read back from the card, not the tile's draft: the trim was written (Save & next only
    // marks blue seen, so the gone mark alone would not prove it).
    await edit.click();
    await expect(variation).toHaveValue(trimmed);
    await expect(cardTitle).toHaveValue(retitled(num, name));
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardName).toBeHidden();
    // Apply to all wrote both siblings: the trimmed variation on each and a rebuilt title, #103's
    // typed title overwritten too (NEO-645 T4). Neither carries a mark (each beside its row).
    for (const sibling of [generatedSibling, typedSibling]) {
      await expect(siblingEdit(sibling.num)).toBeVisible();
      await expect(siblingMark(sibling.num)).toHaveCount(0);
      await siblingEdit(sibling.num).click();
      await expect(variation).toHaveValue(trimmed);
      await expect(cardTitle).toHaveValue(retitled(sibling.num, sibling.name));
      await page.getByRole("button", { name: "Done editing card" }).click();
      await expect(cardName).toBeHidden();
    }

    // ── A REGENERATED title over 80 is kept in the editor that refuses it ──
    // NEO-693 lets the variation name go, so #101's rebuilt title fits. This one is over 80 from
    // words no cut takes: the year, the maker, the set and the level's own name (the description).
    // A second checklist under the same set, an insert with a long name, one card with the team:
    // with every cut taken (Insert and the sport quietly, then the team and the number) the title
    // is still `2024 Topps <set> <insert> Capper`, 91 characters with the padded names
    // (computed with `assessListingTitle`). Its only pink is the title.
    const longInsert = "Midnight Thunder Galaxy Explosion Spectacular Showcase";
    const overNum = "201";
    const regeneratedOver = `2024 Topps ${set} ${longInsert} ${name}`;
    expect(regeneratedOver.length, "the rebuilt title is over the cap with every cut taken").toBeGreaterThan(80);
    await drillToCustom(page, {
      sport: "Baseball",
      year: "2024",
      manufacturer: "Topps",
      set,
      variantType: "Insert",
      variant: longInsert,
    });
    const addOverCard = async (cardNumber: string) => {
      await page.getByRole("button", { name: "Open add card form" }).click();
      await page.getByRole("textbox", { name: "Card number" }).fill(cardNumber);
      await cardName.fill(name);
      await page.getByRole("button", { name: "Add team" }).click();
      await page.getByRole("textbox", { name: "Search teams" }).fill(team);
      await page.getByRole("option", { name: new RegExp(`^Add ${team}( · .*)?$`) }).click();
      await expect(page.getByRole("button", { name: `Remove team ${team}` })).toBeVisible();
      await cardName.click();
      await expect(page.getByRole("textbox", { name: "Search teams" })).toBeHidden();
      await page.getByRole("button", { name: "Submit new card" }).click();
    };
    await addOverCard(overNum);
    // Born over the cap: the one card needs a fix.
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");

    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set, variant: longInsert }) });
    await expect(tidyCardHeader(page, `#${overNum} · ${name}`)).toBeVisible();
    const overTile = tidyTile(page, "Listing title");
    const overBox = overTile.getByRole("textbox", { name: `Card title for #${overNum}`, exact: true });
    const overTileLine = overTile.getByText("Over the limit, so it opens ready to edit.", { exact: true });
    await expect(overTile).toHaveAccessibleDescription("To fix");
    // Over the cap, the stored title opens ready to edit.
    await expect(overBox).toHaveValue(regeneratedOver);
    await expect(overTileLine).toBeVisible();
    // Typed to a title that fits, the editor lets go of the refusal.
    await overBox.fill(`${name} ${env.ATTEMPT_TOKEN}`);
    await expect(overBox).not.toHaveAttribute("aria-invalid", "true");
    await expect(overTile.getByText("Fits now. Enter saves it.", { exact: true })).toBeVisible();
    await expect(overTileLine).toHaveCount(0);
    // Jason: Save & next is held only until the title is valid. The saved title is still over 80, but
    // the box holds one that fits and Save & next writes it, so nothing holds the card now.
    await expect(overTile).not.toHaveAccessibleDescription(/To fix/);
    await expect(mustFixLine(page)).toHaveCount(0);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    // Regenerate over the typed text asks once more, then rebuilds: the rebuilt title is over 80,
    // so it is kept in the editor that refuses it, pink, with its meter saying how far over, and
    // nothing is saved.
    const overRegenerate = overTile.getByRole("button", { name: "Regenerate card title", exact: true });
    await overRegenerate.click();
    await expect(overTile.getByText("Regenerate again to replace the title you have typed.", { exact: true })).toBeVisible();
    await overRegenerate.click();
    await expect(overBox).toHaveValue(regeneratedOver);
    await expect(overBox).toHaveAttribute("aria-invalid", "true");
    await expect(overTileLine).toBeVisible();
    await expect(overTile.getByText(`${regeneratedOver.length}/80`, { exact: true })).toBeVisible();
    await expect(overTile.getByText(`${regeneratedOver.length - 80} over`, { exact: true })).toBeVisible();
    await expect(overTile.getByRole("button", { name: "Save title", exact: true })).toBeDisabled();
    await expect(overTile).toHaveAccessibleDescription("To fix");
    // NEO-839: over 80 as saved AND in the box is one thing to fix, never two, and it holds the card.
    await expect(mustFixLine(page)).toHaveText(/^1 to fix before this card can save\./);
    await expect(tidyFooterButton(page, "saveAndNext")).toBeDisabled();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a regenerated title kept over 80 by its insert name" });
    await saveForLater(page);
    // Read back from the card: neither the typed title nor anything shorter was saved.
    const overEdit = page.getByRole("button", { name: new RegExp(`^Edit card ${overNum}(, .*)?$`) });
    await overEdit.click();
    await expect(cardTitle).toHaveValue(regeneratedOver);
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardName).toBeHidden();

    // ── NEO-839: a SAVED title that fits, then Regenerate back over 80: the box alone holds the card ──
    const fitting = `${name} ${env.ATTEMPT_TOKEN}`;
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set, variant: longInsert }) });
    await expect(overBox).toHaveValue(regeneratedOver);
    await overBox.fill(fitting);
    await overTile.getByRole("button", { name: "Save title", exact: true }).click();
    await expect(overBox).toHaveCount(0);
    await expect(overTile.getByText(fitting, { exact: true })).toBeVisible();
    // Saved and fitting: the title was the card's only pink, so the card can go.
    await expect(overTile).not.toHaveAccessibleDescription(/To fix/);
    await expect(mustFixLine(page)).toHaveCount(0);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    // Nothing typed, so one press rebuilds it: over 80, so it stays in the box and is not saved.
    await overRegenerate.click();
    await expect(overBox).toHaveValue(regeneratedOver);
    await expect(overBox).toHaveAttribute("aria-invalid", "true");
    await expect(overTileLine).toBeVisible();
    await expect(overTile).toHaveAccessibleDescription("To fix");
    await expect(mustFixLine(page)).toHaveText(/^1 to fix before this card can save\./);
    await expect(tidyFooterButton(page, "saveAndNext")).toBeDisabled();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a fitting title regenerated over 80 holds the card" });
    // Esc, from where the press left focus (not the box), closes the editor only: the saved title is
    // back, the walk is still open on the card, and nothing holds it.
    await page.keyboard.press("Escape");
    await expect(overBox).toHaveCount(0);
    await expect(overTile.getByText(fitting, { exact: true })).toBeVisible();
    await expect(walk).toBeVisible();
    await expect(tidyCardHeader(page, `#${overNum} · ${name}`)).toBeVisible();
    await expect(overTile).not.toHaveAccessibleDescription(/To fix/);
    await expect(mustFixLine(page)).toHaveCount(0);

    // ── NEO-839: an edit in the box is saved by Save & next, without Save title ──
    // First an emptied box: it holds the card like a title over 80 (one to fix, Save & next held),
    // and never says it fits, even when it was emptied from one that was over.
    const edited = `${name} ${env.ATTEMPT_TOKEN} trimmed`;
    expect(edited).not.toBe(fitting);
    await overTile.getByRole("button", { name: "Edit title", exact: true }).click();
    await expect(overBox).toHaveValue(fitting);
    await overBox.fill(regeneratedOver);
    await expect(overTileLine).toBeVisible();
    await overBox.fill("");
    await expect(overBox).toHaveAttribute("aria-invalid", "true");
    await expect(overTile).toHaveAccessibleDescription("To fix");
    await expect(mustFixLine(page)).toHaveText(/^1 to fix before this card can save\./);
    await expect(tidyFooterButton(page, "saveAndNext")).toBeDisabled();
    await expect(overTile.getByText("Fits now. Enter saves it.", { exact: true })).toHaveCount(0);
    await expect(overTileLine).toHaveCount(0);
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, an emptied title box holds the card" });
    await overBox.fill("   ");
    await expect(overBox).toHaveAttribute("aria-invalid", "true");
    await expect(mustFixLine(page)).toHaveText(/^1 to fix before this card can save\./);
    await expect(tidyFooterButton(page, "saveAndNext")).toBeDisabled();
    // A title that fits lets go, and Save & next (not Save title) is what saves it.
    await overBox.fill(edited);
    await expect(overBox).not.toHaveAttribute("aria-invalid", "true");
    await expect(overTile).not.toHaveAccessibleDescription(/To fix/);
    await expect(mustFixLine(page)).toHaveCount(0);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await saveAndNext(page);
    await finishTidyWalk(page);
    // Read back from the card: the edit Save & next wrote, not the title saved before it.
    await overEdit.click();
    await expect(cardTitle).toHaveValue(edited);
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardName).toBeHidden();

    // ── NEO-839: a card born over 80, trimmed in its box and saved by Save & next alone ──
    // Jason: "As long as save & next is disabled until the title is valid then we are good to go."
    // The title STORED over 80 holds the card until the box holds one that fits; then Save & next
    // writes it first and moves on, with no Save title.
    const bornNum = "202";
    await addOverCard(bornNum);
    await expect(needsYouPill(page)).toHaveAccessibleName("1 needs you, 1 to fix");
    await openTidyWalk(page, { title: tidyUpName({ year: "2024", set, variant: longInsert }) });
    await expect(tidyCardHeader(page, `#${bornNum} · ${name}`)).toBeVisible();
    const bornBox = overTile.getByRole("textbox", { name: `Card title for #${bornNum}`, exact: true });
    await expect(bornBox).toHaveValue(regeneratedOver);
    await expect(overTile).toHaveAccessibleDescription("To fix");
    await expect(mustFixLine(page)).toHaveText(/^1 to fix before this card can save\./);
    await expect(tidyFooterButton(page, "saveAndNext")).toBeDisabled();
    const bornTrimmed = `${name} ${env.ATTEMPT_TOKEN} born over`;
    await bornBox.fill(bornTrimmed);
    await expect(overTile).not.toHaveAccessibleDescription(/To fix/);
    await expect(mustFixLine(page)).toHaveCount(0);
    await expect(tidyFooterButton(page, "saveAndNext", { usable: true })).toBeVisible();
    await expectAccessible(page, { within: walk, label: "Tidy Up walk, a title stored over 80 with a fitting title in the box" });
    await saveAndNext(page);
    await finishTidyWalk(page);
    // Read back from the card: Save & next wrote the trim.
    await page.getByRole("button", { name: new RegExp(`^Edit card ${bornNum}(, .*)?$`) }).click();
    await expect(cardTitle).toHaveValue(bornTrimmed);
    await page.getByRole("button", { name: "Done editing card" }).click();
    await expect(cardName).toBeHidden();
  },
);
