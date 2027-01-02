# SEO listing titles and physical QR captions

## Two distinct jobs

Listing title (eBay limit 80 characters) should identify card with accurate, high-value keywords in natural order. The QR/price sticker has a 20-character limit and should let the person holding the card distinguish it; target <=15 for readability, 16–20 allowed and smaller text. Do not remove database details simply to fit either field.

## How NeonBinder shortens a title

NeonBinder writes every title and decides what goes when it is over 80 characters. This is the order it uses today. It is here so you can explain a title, not so you can apply it by hand. If a title doesn't follow this list, the list may be out of date: report it once and change nothing.

Each step runs only while the title is still too long, and NeonBinder puts words back when there is room:

1. Other tags (such as ERR or FY)
2. The word "Base"
3. The "-27" of a split season ("2026-27" becomes "2026")
4. "Variation: X" becomes "VAR: X"
5. A repeated RC
6. A repeated RELIC
7. The first type word ("Insert")
8. Further type words ("Parallel")
9. The sport
10. A second "Rookie"
11. A print run that is not a serial number ("PR 5000")
12. Part of the team name (the location, a college or high school team's mascot, or down to a shorter name set on the team)
13. Jr., Sr., II, III, IV
14. Case Hit
15. Cameo names
16. The whole team
17. "Rookie" becomes "RC" in an insert's or parallel's name
18. The card number
19. SP / SSP
20. RC
21. "VAR: X" becomes "Variation", if that alone makes it fit
22. RELIC, when the title already says Memorabilia
23. First names
24. RELIC
25. "VAR: X" becomes "VAR"
26. AUTO

Before each step, and after the last, it also tries small trims, such as the "#", periods and some plurals, but never to keep "Insert" or "Parallel": those two words stay only when the title fits with nothing trimmed for them, and otherwise they go first, also when that lets a word from steps 1 to 6 other than "Base" stay. Any other type word (Autographs, Relics) is trimmed for like any word. A cut still in place at steps 15, 16, 18 or 21 to 26 sends the card to Tidy Up, unless it is the team or the number and Drop Team or Drop Number is on for that row. The other steps never send it there.

- **Never cut:** the year (only a split season's "-27" goes), the brand and set, an insert's or parallel's own name (a word the title already says may be printed once; see the held-back names below), the surname and the serial number (`/50`).
- **So a long title that lost SP, SSP or RC is not a fault.** They go only after the whole team and the card number. (A title with room to spare that lacks one points at the card's attributes, not the title.) Don't add them back, and don't drop a team or number to make room for them.
- The Prospect tag is never printed in a title. "Prospect" appears only when it is part of a name (set, insert, parallel or variation).

You will also see these in titles:

- A set whose leagues all run a split season (NBA, NHL) says "2026-27". A saved **Set name in titles** is used as typed.
- **Held-back names:** a name the set's name already says (a "Midnight" parallel in Topps Midnight), or a brand word repeated later in a name ("Team Finest"), prints only when there is room. It may take the place of "Insert" or "Parallel", never of anything else.
- A card name that differs from its linked player's name only in punctuation, spaces, capitals or accents is printed with the player's spelling. A really different printed name stays.
- A card numbered NNO has no number in its title; NeonBinder never writes "NNO" there.
- A variation whose name already says "Variation" ("Image Variation") is printed as it is, with no "Variation:" or "VAR:" label.
- A print run that is not a serial number ("PR 50") is left out when it equals the serial number's `/50`.

## What you do about a title

1. Resolve player, name, team and attributes first, so the title is built from correct data. A title that already says Auto, Autograph or Autographs does not also print AUTO (a maker's name such as "Historic Autographs" does not count, unless the card also says Signature), and a long title can lose AUTO or RELIC at steps 22 to 26: neither is a fault. Otherwise check the card's attributes; if they are right, leave the title and report it once.
2. Look at the first blue title in each insert or parallel family (or the first pink one if none is blue), with a few representative cards. Most blue titles are fine.
3. If the row's wording is wasteful, shorten **Set name in titles** for the whole row (**Shorten** in the wizard), never the catalog name. Remove repeated brand or set words, articles and filler such as "Authentic". Do not shorten **Refractor to Ref**.
   - It replaces the **whole start of the title, up to and including the row it is saved on**. So include the year, the brand and set, and that row's own insert and parallel names: "2026 Topps Finest" on the whole set, "2026 Topps Finest Chrome Refractor" on that insert. NeonBinder adds only the names of the rows beneath it.
   - Shorten in Tidy Up and the `setNameInTitles` answer save on the card's own row, so type its full name there. `shortName` in `set_attributes_save` saves on the row you name.
   - It is used **only when NeonBinder's own title doesn't fit** (something was left out, or it is over 80). A generated title that already fits does not change, and that is not a fault.
4. **Drop Team when necessary** and **Drop Number when necessary** change no title. NeonBinder has already left the team or number out; the switch says that is fine for this row, so its cards stop asking. Shorten the wording first, then turn on Drop Team, then Drop Number, only for what those titles lost.
5. If one card is still pink, edit that card's title. Keep the player's full name if you can, and use only abbreviations collectors recognize. If a tradeoff is uncertain, ask with two previews and their exact lengths. Never save an inaccurate title, or one over 80.
6. Check the scope of a shared name (whole set, insert or parallel), then re-read several titles. Leave the family's other blue titles alone. Saving Shorten or a `setNameInTitles` answer rebuilds the title of **every card in that row**, not only the cards the question names. It replaces titles typed by hand, and listed cards are sent to eBay again. Preserve manual edits and active listing metadata: if the row has hand-typed titles or listed cards, ask the operator first. `shortName` in `set_attributes_save` changes no title already built. Don't regenerate titles any other way unless the operator asks: `set_update_cards` and `card_edit` rebuild a title only as part of correcting a card's data, and keep typed ones. A swap, or an edit over many cards, needs the operator's ask, with the scope and number of cards stated first. The "Fix card titles" list can be capped or leave out acknowledged warnings, so an empty list does not prove the titles changed.

**Self Titled Parallels:** when an insert's parallels repeat its name (insert "Chrome Refractor", parallel "Black Refractor"), turn it on before the build. Otherwise titles read "Chrome Refractor Black Refractor". With it on, a Set name in titles saved on the insert does not reach its parallels: save it on the whole set or on the parallel.

### Team names

A shorter team name in titles (Fukuoka SoftBank Hawks as **Fukuoka Hawks**) is a short name saved on the team, not a Set name in titles. Never rename the team; report it for the admin.

### Established examples

These are names for the whole row's **Set name in titles**, so each is typed with its year, brand and set, and the row's own name. None of them is permission to edit titles card by card.

- ONIT Athlete -> **ONIT** in listing title; collectors search ONIT. Use whole-family Shorten. If parent and child repeat a color or finish, use Self Titled Parallels.
- Topps Chrome Update Autographs: remove repeated Chrome Update in family so listing title prefix is still 2026 Topps Chrome Update, Auto remains; use across parallels. "VAR: All-Star Game SSP" avoids repeating Variation and retains meaningful designation.
- Bandai team sets: shorten product to e.g. **2026 Bandai Professional Fan Stars Pacific League** (appropriate league; keep relevant product team when useful). Similar approach for Choice sets. Remove Authentic where universal.
- Bowman Chrome: remove duplicate Chrome in "Jumbo Chrome Autograph Relics" following 2026 Bowman Chrome; keep unique Jumbo/Auto/Relic. Spring Breakout repeated Mojo Refractor only once. Where appropriate shorten Autographs -> Auto, remove redundant Bowman/Chrome/Mega etc. only if not erasing distinct format.
- Stadium Club Credentials Gold Rainbow Foilboard: the finish is valuable, so keep it in the row's name. NeonBinder leaves out the team or number first. JSN and Bucs are recognized short names for a title that is still pink, not general permission to replace names.
- Always preview. No title should falsely assert RC, autograph, serial, rarity or team. Don't substitute SEO for catalog accuracy.

## QR caption decisions

NeonBinder writes the caption. Edit one only when it is pink or the operator asked for that edit; the wording advice below is for those captions.

- **The serial number always stays.** On a serial-numbered card, `/N` is the last thing to drop, whatever the print run and whatever order the pieces come in. If the color or finish and `/N` do not both fit, drop the color: `#PTP-26 /100`, never `Black #PTP-26`.
- Pink = must fix. Blue 16–20 is acceptable. Leave blue labels as they are unless the operator asks. First resolve identity/tag/variant; autofill may fix caption without manual typing (e.g. Kyle Pitts Sr -> #107 Pitts).
- Determine collision risk: same printed card code across colors, image variations, signed/unsigned or distinct subjects. Label with enough distinction to match the correct physical card, not just repeated parallel name. Use number plus surname if sufficient, or number plus short finish where printed code identifies card. Retain AU for signed when shared with unsigned. Avoid obscure acronyms when a legible full word fits.
- Prefer whole printed code including suffix, leading zeros and hyphen. Can omit # or spaces/abbreviate long surnames where necessary (don't change actual card number/name); don't strip variation suffix. Approved caption shortcuts: Jaxon Smith-Njigba = JSN, Pete Crow-Armstrong = PCA when resolving a pink; not a canonical rename. Use curated understandable abbreviations, not arbitrary initials. Compare exact measured preview length, readability and collision risk. Keep both names when needed for dual; alternatively keep identifying code and Dual AU.
- Examples:
  - Credentials base #STC-CM McCaffrey (17); signed #STC-CWI Williams AU (20).
  - #CS-AJ-BB Dual AU for signed cosigners where printed code identifies the dual card; check duplicate finish/code. Dual caption may use both names if fits, or distinctive printed code and Dual AU. Do not retain only one signer where ambiguous.
  - Past to Present: #PTP-26; a numbered parallel **#PTP-26 /100**, a one-of-one #PTP-26 /1. Only an unnumbered parallel is captioned by its finish alone (Black #PTP-26).
  - Stadium Club color/serial: #STC-AJ Gold RF /1 and #STC-AJ AU GoldRF /1 (signed vs unsigned). Compact Gold RF is for caption, not advice to abbreviate Refractor in title. Distinguish Luminous, Luminescent and Illuminator: #SS-1 Luminous, #SS-1 Luminescent, #SS-1 Illuminator. Repeated "Stadium Squad Luminous" alone not identifying.
  - For an overlength dual caption, a distinctive insert + printed number can suffice: **Black Color Blast #4** (20), if the card has no serial number and that uniquely identifies it; title remains unchanged. Recheck measured length for two-digit codes; only use this fallback when uniquely identifies.
  - Printing plates and numbered parallels always keep `/N`, then the code, then the finish if it fits. Use approved familiar abbreviations in captions only if legible and unique.
- The generator accepts a caption that another card also has; that is not a bug, because the QR code identifies the card. Judge whether it is good enough for someone matching the sticker to the card in hand. If you are unsure, leave it and ask with candidate captions and measured lengths, grouped into one question where possible, and keep building the rest. Never leave a pink. Record before/after, scope, rule and decision maker. If manual caption already valid do not replace just to optimize aesthetic preference.
