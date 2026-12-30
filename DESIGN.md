---
name: Neon Binder
description: A collector's binder in two modes — dark pages lit in neon, or bright Trapper Keeper sheets with a hard neon offset.
colors:
  neon-green: "#00D558"
  neon-pink: "#FF2E9A"
  neon-blue: "#00C2FF"
  neon-yellow: "#FFE600"
  neon-orange: "#FF9E00"
  neon-teal: "#00E5C0"
  neon-purple: "#A44AFF"
  neon-electric: "#5B7CFF"
  neon-magenta: "#EE3AEE"
  neon-lime: "#B2F000"
  ink-on-neon: "#000000"
  dark-surface: "#0A0A0A"
  dark-raised: "#1E2939"
  dark-raised-deep: "#101828"
  dark-sheet: "#020618"
  dark-field: "#0F172B"
  dark-hover: "#1E2939"
  dark-rule: "#2A394E"
  dark-rule-strong: "#314158"
  dark-control: "#62748E"
  dark-ink: "#FFFFFF"
  dark-ink-2: "#CAD5E2"
  dark-ink-3: "#90A1B9"
  dark-focus: "#00C2FF"
  dark-selection: "#00C2FF"
  dark-neon-purple-text: "#B56BFF"
  dark-neon-pink-text: "#FF40A3"
  dark-neon-electric-text: "#7B96FF"
  dark-neon-magenta-text: "#FF4DFF"
  dark-notice-danger-rule: "#DF1C8A"
  light-surface: "#F7F8FC"
  light-raised: "#FFFFFF"
  light-field: "#FFFFFF"
  light-hover: "#F0F2F9"
  light-rule: "#DDE0EA"
  light-rule-strong: "#BCB9CF"
  light-control: "#757090"
  light-ink: "#18122B"
  light-ink-2: "#322B48"
  light-ink-3: "#57516E"
  light-focus: "#7A2BD9"
  light-selection: "#006DA6"
  light-offset: "#00C2FF"
  light-neon-green-text: "#007A3B"
  light-neon-pink-text: "#C40068"
  light-notice-danger-bg: "#FDE9F2"
  light-notice-danger-rule: "#C40068"
  light-neon-blue-text: "#006DA6"
  light-neon-yellow-text: "#7A6400"
  light-neon-orange-text: "#9A4D00"
  light-neon-teal-text: "#007060"
  light-neon-purple-text: "#7A2BD9"
  light-neon-electric-text: "#3A4FE0"
  light-neon-magenta-text: "#A21CAF"
  light-neon-lime-text: "#516900"
  paper: "#FFFFFF"
typography:
  display:
    fontFamily: "Neon, sans-serif"
    fontSize: "30px"
    fontWeight: 400
    lineHeight: 1
  headline:
    fontFamily: "Lexend, Arial, Helvetica, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.33
  title:
    fontFamily: "Lexend, Arial, Helvetica, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.4
  body:
    fontFamily: "Lexend, Arial, Helvetica, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "Lexend, Arial, Helvetica, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.33
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  2xl: "16px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "32px"
components:
  button-primary:
    backgroundColor: "{colors.neon-green}"
    textColor: "{colors.ink-on-neon}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    typography: "{typography.body}"
  button-secondary:
    backgroundColor: "{colors.neon-blue}"
    textColor: "{colors.ink-on-neon}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-tertiary:
    backgroundColor: "{colors.neon-purple}"
    textColor: "{colors.ink-on-neon}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-quaternary:
    backgroundColor: "{colors.neon-yellow}"
    textColor: "{colors.ink-on-neon}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-negative:
    backgroundColor: "{colors.neon-pink}"
    textColor: "{colors.ink-on-neon}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  input:
    backgroundColor: "{colors.dark-field}"
    textColor: "{colors.dark-ink}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  card:
    backgroundColor: "{colors.dark-raised}"
    textColor: "{colors.dark-ink}"
    rounded: "{rounded.lg}"
    padding: "16px"
  binder-tab-active:
    backgroundColor: "{colors.dark-raised-deep}"
    width: "170px"
---

# Design System: Neon Binder

## Overview

**Creative North Star: "The Neon Binder"**

The app is a binder. Sections are index tabs on the right edge, each with its own ink. Moving between pages turns a page. The work on the pages (checklists, card rows, label fields) sits on quiet surfaces. Neon is the binder's signage: the wordmark, the lit tab, the one button that moves you forward. It is not the wallpaper.

Because the people using it are both cataloguing at a desk and selling at a show table, the working surfaces are crisp and precise rather than playful. Dense lists, `text-sm` body, tight controls, keyboard-first. Personality comes from the wordmark, the neon and the voice of the copy, not from decorating the tools.

**Two modes (NEO-356).** Every screen renders in either:

- **Dark**, the original look: a black room with neon signs in it. Graphite cards, slate wells, glows on what is lit.
- **Light**, theme 6, "Trapper Keeper Glo": white sheets on a cool page, a hard neon offset under each sheet, the binder tab's coloured edge, and no glows (on paper a glow is a smudge).

The person picks Light, Dark or System under Profile → Settings. The choice is saved to their profile and follows them to every device. `<html data-theme>` is always resolved to `light` or `dark`, and every colour follows it through the roles below. A few things are fixed by design whatever the mode: paper (labels, placeholder sheets and QR codes print black on white), card faces and other physical objects, the public storefronts, the binder-tracking night shelf, and the NEO-350 prototypes (`ForceDark`).

**Key Characteristics:**
- Three surface steps per mode: the page, a raised sheet, an input well.
- One neon hue per binder section, shown on the lit tab (a glow in dark, a coloured edge in light).
- Neon fills always carry black ink, in both modes.
- In light, each neon is deepened for use as text, so it reaches 4.5:1 on white.
- The Neon display face appears only in the wordmark.
- Index-tab navigation carries the binder metaphor. Route changes are instant: no page-turn transition.

## Colors

### How colour works

A component paints with **roles**, never with palette steps. Each role is a CSS variable set twice in `apps/web/app/theme.css`: on `:root` (dark, the pre-NEO-356 look value for value) and on `[data-theme="light"]`. Its `@theme inline` block turns every role into a Tailwind colour, so `bg-raised` compiles to `var(--raised)` and follows the mode with no `dark:` variant. Opacity modifiers work (`bg-chip/60`).

`apps/web/src/theme/tokens.ts` mirrors the values as data, for code that computes with a colour (team livery picked for contrast against the surface it sits on, Clerk's appearance). `tokens.test.tsx` fails on any drift and holds the light palette to its contrast promises.

The ESLint rule `theme/no-raw-palette` bans, in `app/`, `components/`, `src/` and `lib/`: any palette step on a colour utility, grey (`bg-gray-900`, `text-slate-300`) or hued (`bg-red-600`, `text-amber-300`, `from-pink-500`), white or black as paint (`text-white`, `bg-black/60`), a raw hex in an arbitrary value (`ring-[#00C2FF]`), and any `dark:` variant. Its only allowlist is `scripts/eslint/theme-allowlist.mjs` → `PERMANENT`: print, the QR code, art, and the forced-dark prototypes, each with a reason.

### Neon (the same fills in both modes)
- **Binder Green** (`neon-green`): the brand and the forward action. Primary buttons, the Dashboard tab, success, the Radix accent (`accentColor="green"`; the green scale's step 9 is this value on sRGB screens, and wide-gamut screens get its Display P3 equivalent).
- **Show-Sign Pink** (`neon-pink`): negative. Backing out (Cancel, Close, Stop, Sign out), taking something away (Delete, Remove, Discard, Abort, Clear, an irreversible confirm, a destructive menu item or × on a chip), and an error (an invalid field's note, counter and box: see Components, Error; every inline error message and error banner is the pink `notice-danger-*` family, see Notices). Never a decorative accent. (A Tilt Red for destructive was tried in NEO-356 and dropped: Jason, 2026-10-23, "the red has really lost the Neon vibe".)
- **Marquee Cyan** (`neon-blue`): secondary buttons, the Collection tab, the light mode's offset shadow.
- **Hazard Yellow** (`neon-yellow`): Inventory; also warnings, and the quaternary button.
- **Admin Orange** (`neon-orange`): Admin and other gated features.
- **Catalog Lime** (`neon-lime`, NEO-944): the admin's Catalog tab, `tab-hue-lime`, its sub-tabs and the Sets to Build count. It sits between Inventory's yellow and Dashboard's green. Like both, its fill is faint on white (1.4:1), so in light it is never the only signal.
- **Label Teal** (`neon-teal`): Print Shop, shipping and labels.
- **Add Cards Violet** (`neon-purple`): the Add Cards tab, `tab-hue-purple`, and the tertiary button.
- **Electric Blue** (`neon-electric`, NEO-931): Profile, `tab-hue-electric`.
- **Requests Magenta** (`neon-magenta`, NEO-931): the Requests tab, `tab-hue-magenta`, its count pill, the "New reply" / "New message" tag and the rule on the other side's words in a thread. Not the negative pink: it never marks a cancel, a delete or an error.

Each hue plays three roles: the fill (`bg-neon-X`, borders, rings), the hue as text on the page (`text-neon-X-text`), and the ink on the fill (`text-on-neon-X`, black in both modes). In dark the text is the fill itself, except four hues lifted a touch so they reach 4.5:1 on a graphite card: violet #B56BFF (the fill is under 4.5:1), pink #FF40A3 (the fill is 4.27:1), electric blue #7B96FF (the fill is 4.03:1) and magenta #FF4DFF (the fill is 4.52:1). In light every hue is deepened to 4.5:1 on white (green #007A3B, pink #C40068, cyan #006DA6, yellow #7A6400, orange #9A4D00, teal #007060, violet #7A2BD9, electric blue #3A4FE0, magenta #A21CAF, lime #516900). A neon fill under the pointer is `bg-neon-X-hover`.

### Surfaces, lines and ink

| Role | Use | Dark | Light |
|---|---|---|---|
| `surface` | the page | #0A0A0A | #F7F8FC |
| `raised` | cards, rows, popovers | #1E2939 (gray-800) | #FFFFFF |
| `raised-deep` | panels, menus, the lit tab | #101828 (gray-900) | #FFFFFF |
| `sheet` | big sheets and dialogs | #020618 (slate-950) | #FFFFFF |
| `field` | input wells | #0F172B (slate-900) | #FFFFFF |
| `hover` | a row on the page under the pointer | #1E2939 | #F0F2F9 |
| `rule` | dividers, the header rule: decorative separators only (a boundary that identifies a control uses `control` or `field-rule`). Visible on `surface`, `raised` and `raised-deep` in both modes, and quieter than `rule-strong` on each | #2A394E | #DDE0EA |
| `rule-strong` | card and panel edges | #314158 | #BCB9CF |
| `field-rule` | a text field's edge (3:1) | #314158 | #757090 |
| `control` | a control's boundary: checkbox, radio, chip, a field on a card (3:1) | #62748E | #757090 |
| `ink` | body text and headings | #FFFFFF | #18122B |
| `ink-2` | labels | #CAD5E2 | #322B48 |
| `ink-3` | hints, placeholders, quiet text | #90A1B9 | #57516E |
| `focus` | the focus outline | #00C2FF | #7A2BD9 |
| `selection` | a selected thing's line or ring | #00C2FF | #006DA6 |
| `scrim` | behind a dialog | black 60% | ink 40% |

### Rows, chips and neutral buttons

| Role | Use | Dark | Light |
|---|---|---|---|
| `row`, `row-rule`, `row-hover` | a list row that is a tile (the set picker's columns): fill, edge, under the pointer | gray-700, gray-600, gray-600 | #FFFFFF, #BCB9CF, #F0F2F9 |
| `hover-raised` | a hover ON a raised surface: a popover option, an icon button on a card, a collapsed column card | gray-700 | #F0F2F9 |
| `list-hover` | a flat list row on the page under the pointer (the admin master lists) | slate-900 | #F0F2F9 |
| `list-hover-raised` | a checklist row on a raised card under the pointer | gray-700 at 50% | #F0F2F9 |
| `chip` | a neutral tag or filter chip at rest | gray-700 | #E8EAF2 |
| `chip-strong` | one step up: a tag sitting on a row tile, a chip under the pointer | gray-600 | #DDE0EA |
| `button-neutral`, `button-neutral-hover` | a neutral filled button (Sign In on the landing page, a Cancel beside a neon Save), and the fill of a disabled button or a held text field | slate-700, slate-600 | #E8EAF2, #DDE0EA |

`bg-hover` equals `bg-raised` in dark, so never use it for a hover that sits on a raised surface; that is what `hover-raised` is for.

In dark these tiles are light greys, and `ink-3`, the pink, violet, electric blue and magenta `-text` hues and the error ink (the pink) miss 4.5:1 on all of them (green, cyan and amber miss on the -600 step); in light the one-step-up grey (`chip-strong`, `button-neutral-hover`) misses for green, pink, cyan and yellow text. Quiet text there is `ink-2`, and a destructive hover is a pink fill with black ink. `TEXT_NEVER_ON` in `src/theme/tokens.ts` lists every pair; `tokens.test.tsx` holds it to the palette and scans the class strings. A pressed toggle chip (`ChoiceChip`, `ChoiceRadioGroup`) is `bg-pick-blue text-pick-blue-ink` with a `neon-blue-text` edge: an opaque fill, so it reads the same on a row, on `row-hover` and on the page (a translucent wash with `neon-blue-text` was 3.2:1 under the pointer in dark; the pick pair is 5.7:1 dark, 7.3:1 light).

### Panels and washes

| Role | Use | Dark | Light |
|---|---|---|---|
| `panel`, `panel-hover`, `panel-rule` | a quiet tile on the page (the Print Shop's tool cards and summaries): fill, under the pointer, edge. Pair with `shadow-offset` | `field` at 40%, `field`, `rule` | #FFFFFF, #F0F2F9, #BCB9CF |
| `wash-green`, `wash-blue`, `wash-pink` | gradient stops for a promo panel on the public landing page | the neon at 10% | #FFFFFF (a sheet) |
| `wash-rule-green`, `wash-rule-pink` | that panel's edge | the neon at 30% / 40% | #BCB9CF |

### Hued picks and badges

`pick-X`, `pick-X-rule` and `pick-X-ink` for X in pink, blue, green, purple, orange, teal, amber, red and emerald: a fill, its edge, and ink on the fill. Dark is Tailwind's -900 fill, -700 edge and -300 ink; light is a pale tint of the hue, the same -700 edge (3:1 on white and on the tint) and -800 ink (4.5:1 on the tint). The set picker's columns each select in their own hue (pink sports, blue years, green brands, purple sets, orange variant types, teal variants, amber parallels), and the checklist's attribute badges (RC amber, AU purple, Relic pink, SP red, #'d emerald) use the same family: `bg-pick-amber border-pick-amber-rule text-pick-amber-ink`.

### Notices

`notice-{info,warn,danger,success}-{bg,ink,rule}`: a tinted ground, readable ink, a rule. Dark is the -900 ground / -200 to -300 ink / -700 rule family; light is a pale ground with deep ink. Danger is neon pink in both modes, never red or salmon (Jason, 2026-11-18: "there shouldn't be any salmon, that is not one of our colors. errors are neon pink."). There is one pink for errors, and it is `neon-pink-text`: `notice-danger-ink` is an alias of it (`var(--neon-pink-text)`, #FF40A3 in dark, #C40068 in light), so it carries that role's bars (`TEXT_NEVER_ON`): dark error text never sits on a row, chip or neutral tile (it reads 3.2:1 on `row`, 2.3:1 on `row-hover`); light never on `chip-strong` or `button-neutral-hover`. Where an error has to appear inside such a tile, it sits on its own `field` well (Match Cards' inline name and players editors). The rest of the family is the neon pink's own hue (OKLCH 354). Dark: a 30% wash of `oklch(26% 0.1 354)` for the ground, dark enough that the ink reads 4.9:1 or better on it over a card (floor 4.6:1), and `oklch(60% 0.235 354)` (#DF1C8A) for the rule. Light: a pale pink ground (#FDE9F2) and a rule that is the pink text's own value (#C40068). Do not raise the wash alpha above 30%: the 4.6:1 floor was measured at 30%, and a stronger wash lifts the ground and drops the pink under it. A notice is not a button: buttons never borrow its ground. `text-notice-danger-ink` is the ink for inline error messages. A field past its limit paints the same pink: its count ("84/80 · 4 over"), its note ("Too long to list as-is.") and its box (Jason, 2026-11-18: "our error state color is the neon pink").

A notice ink also stands alone as text on a dialog's `raised-deep` ground, with no tinted ground under it. Measured pairs that screens rely on, pinned by name in `tokens.test.tsx` (the adversarial sweep there covers every other text-on-surface pair):

| Text | Ground | Where | Dark | Light |
|---|---|---|---|---|
| `notice-warn-ink` | `raised-deep` | Reconcile's paused and unasked pane | 12.26:1 | 7.74:1 |
| `neon-green-text` | `raised-deep` | Match Cards' outline Keep buttons on a column | 9.01:1 | 5.46:1 |
| `notice-danger-ink` | `raised` | an error in a card or drawer (CardDetailPanel) | 4.55:1 | 5.92:1 |
| `notice-danger-ink` | `field` | an error in its own well inside a Match Cards tile | 5.53:1 | 5.92:1 |
| `notice-danger-ink` | its own `notice-danger-bg` over `surface` / `raised` / `raised-deep` / `field` | a danger banner | 5.96:1 / 4.88:1 / 5.53:1 / 5.56:1 | 5.11:1 |
| `notice-danger-rule` | `surface` / `raised` | a danger banner's edge (3:1 for a mark) | 4.40:1 / 3.26:1 | 5.58:1 / 5.92:1 |
| `on-variant` (#000000) | `variant-base` / `variant-parallel` / `variant-insert` / `variant-insert-parallel` | a box divider card's name (4.5:1) and, on a spread section's divider, its `currentColor` caret (3:1); the fills and ink are the same in both modes | 18.76:1 / 11.85:1 / 12.02:1 / 10.74:1 | 18.76:1 / 11.85:1 / 12.02:1 / 10.74:1 |
| `focus` (#7A2BD9, light) | kraft (#E7DFCC, a box's cardboard) | the focus ring on My Boxes' stacked-row buttons: a row's column, a divider (3:1 for a mark) | n/a (dark rings with `kraft-ink`) | 4.98:1 |

### State that differs by mode

- **`selection-line`**: transparent in dark, #006DA6 in light. Where a selection is otherwise a fill, a tint alone is a colour-only mark on paper (WCAG 1.4.1), so light adds a line. Applied through the `selection-edge` utility.
- **`--glow`**: 1 in dark, 0 in light. Every glow multiplies its alpha by it (`rgb(0 194 255 / calc(0.6 * var(--glow)))`), as does the black ground that lit neon art sits on. It is a number, not a colour, so it has no Tailwind class.
- **`offset-shadow`**: transparent in dark; cyan in light (green on a complete set).
- **`paper`** / **`on-paper`**: #FFFFFF and #000000 in both modes, for on-screen previews of printed things (the spine sheet, the QR tile). Print documents themselves render in isolated documents and keep literal colours.

### Named Rules
**The Signage Rule.** Neon marks identity and action: the wordmark, the lit tab, the primary button, a status. Working surfaces stay on the neutral roles. If a screen reads as "neon everywhere", something is decorating instead of signalling.

**The Black Ink Rule.** Text on a neon fill is always black, in both modes. White on neon pink is 3.44:1 and on cyan 2.07:1; black is 5:1 or better on every hue. One ink keeps the buttons reading as one family.

**The Text Is Not The Fill Rule.** Neon used as text is `text-neon-X-text`, never `text-neon-X`. In dark they match (violet, pink, electric blue and magenta aside); in light the fill is not legible enough as text.

**The One Hue Per Section Rule.** A section's colour is fixed by its tab (Dashboard green, Collection cyan, Inventory yellow, Add Cards violet, Requests magenta, Catalog lime, Admin orange, Print Shop teal, Profile electric blue). It governs the section's identity: its tab, its headings, its emphasis. Don't borrow another section's hue for that.

**The Own Hue Per Tool Rule.** Inside a section, a set of sibling tools shown side by side (the Print Shop index, the landing page's feature cards) gives each tool's icon, and its hover edge, its own neon hue, no two alike where the set allows. That is the one place a section shows hues other than its own, because there the colour tells the tools apart rather than saying where you are. Pink (negative: cancel and destructive) is never an icon hue. Where a tool appears in two such sets it takes the same hue in both where it can: Spine Labels are orange on the Print Shop index and on the landing page.

**The Role Not Step Rule.** Reach for the role that names the job (`hover-raised`, `chip`, `selection-line`), never for a role that happens to have the right value in one mode (`bg-rule-strong` as a hover fill, `bg-ink/10` as a chip). The second one breaks the other mode.

## Typography

**Display Font:** Neon (self-hosted `Neon.ttf`, sans-serif fallback)
**Body Font:** Lexend (Google Fonts, 400/500/600/700 loaded; a metric-matched Arial fallback, `Lexend Fallback`, holds line breaks while it loads). Radix Themes' own system-font stack is overridden on `.radix-themes`, or every screen silently renders in San Francisco / Segoe UI.

**Character:** A glowing tube-sign script for the name, over a wide, very legible geometric sans built for reading. The sign is the only flourish; everything else is Lexend.

### Hierarchy
- **Display** (400, 30px; 20px below 1024px in the app header, and below 640px on the public pages): the "Neon Binder" wordmark only, in `text-wordmark` (inherits in dark, brand green #007A3B in light). It never wraps.
- **Headline** (700, 1.5rem): page titles.
- **Title** (700, 1.25rem): section and card headings. `text-xl` is the most-used heading size.
- **Body** (400, 0.875rem): the working size. `text-sm` is the most-used class in the app.
- **Label** (400, 0.75rem): metadata, badges, helper text, meters. Field labels are `text-sm` in `ink-2`.
- **Numeral** (Neon, `text-4xl` up to `text-7xl`): a stat's number, lit in its hue with a glow in dark (`cb-numeral cb-glow` on the dashboard, `mc-percent` on the collection scoreboards). Its words lock up beside it as two lines on its baseline, sized to fill the figure's height (`cb-numeral-words`: `text-sm` beside `text-4xl`, `text-base` beside `text-5xl`, 600, `ink`), or sit centred beneath it in a narrow block. Never one small line at the numeral's foot a word-space away: it reads as a caption that has drifted off.

Label is the floor. Nothing in the working UI is set below `text-xs`: an arbitrary `text-[10px]` or `text-[11px]` is off the scale.

### Named Rules
**The One Sign Rule.** The Neon face is the wordmark, and the one other place it lights up is a stat's numeral. It is never used for headings, buttons or body copy.

**The Four Weights Rule.** Lexend runs at 400 (body), 500 (labels, tabs), 600 (card and section titles) and 700 (page headings, numbers). Nothing lighter than 400, nothing heavier than 700. Headings wrap balanced and prose wraps `pretty` by default.

## Layout

The signed-in shell is a sticky top header (the brand mark and wordmark left, account and sign-out right, a 2px `rule` underneath), a main column, and the binder index tabs fixed to the right edge, vertically centred. From `lg` (1024px) up the tabs show; below it they collapse into a slide-in mobile nav behind a menu button. Below `sm` (40rem) the header is not sticky, and from `sm` up `scroll-padding-top: 80px` keeps scrolled-to targets clear of it.

Pages are padded generously (16px header, 32px main) and content runs in narrow measured columns: `max-w-md` for forms and dialogs, `max-w-2xl` for reading and marketing text. Feature grids step 1 → 2 → 3 columns at `md` and `lg`, with counts chosen so no card is orphaned. Spacing follows the 4px Tailwind scale; 8, 16 and 32px are the recurring steps.

## Elevation & Depth

Depth is mostly tonal: `surface` → `raised` → `field`, separated by `rule` borders. Shadows play three roles:

- **Floating layer** (Tailwind `shadow-lg` / `shadow-xl`): dialogs, dropdowns, popovers, in both modes.
- **Neon glow** (dark only): marks "lit", meaning the active binder tab and a few live highlights. Scaled by `--glow`, so it is absent in light.
- **Hard offset** (light only, `shadow-offset`): a 5px 5px 0 cyan shadow, bottom and right, no blur, under scoreboards, the set picker's columns, sheets, popovers and notices. Green when the element or a child carries `data-complete="true"`. The other two edges get a 1px `rule-strong` hairline, left and top, drawn inset so it moves nothing; without it a white sheet on the cool page barely reads as a card. A sheet with its own full border (`border`, `border-2`) skips the hairline rather than doubling its edge. It holds under the pointer too: a `hover:shadow-lg` glow on the same element shows in dark only. Dark keeps whatever shadow the element had.

### Shadow Vocabulary
- **Tab glow** (`0 0 12px 2px <hue>/0.4, inset 0 0 8px <hue>/0.1`): the active binder tab in dark, in its section's hue. Light draws a 4px inset edge in the hue on every tab, 6px on the lit one.
- **Breathing sign** (`text-shadow: 0 0 12px currentColor`, pulsing over 2s, `animate-neon-glow`): neon text that needs to draw the eye. Scaled by `--glow`; still under reduced motion.

### Named Rules
**The Lit Means Active Rule.** A neon glow says "this is where you are" or "this is live". Never put a glow on a resting element for decoration.

**The No Glow Alone Rule.** Light has no glows, so a selected or active state never rests on a glow alone: give it a line too (`border-selection`, `ring-selection`, or `selection-edge`).

**The Glow Not Fade Rule.** Neon text pulses its halo, never its opacity. `animate-pulse` on neon pink drops it to about 3:1 at the trough; the glow keeps the letters at full colour. One 12px halo, never stacked.

## Shapes

Gently rounded, tool-like corners. Controls and buttons use 6px (`rounded-md`, the most common radius); cards and panels 8px (`rounded-lg`); marketing sections and hero panels 16px (`rounded-2xl`). Pills and avatars are fully round. Radix runs at `radius="large"`. Borders are 1px, with the header's 2px rule the only heavier line.

The physical objects keep their real geometry: placeholder cards are true 2.5" × 3.5", and spine labels match the binder's ring width.

## Components

### Signature utilities (app/theme.css)
Applied explicitly in components. The one class a utility reads is `border`: `shadow-offset` skips its hairline on a sheet with a full border.
- `focus-outline`: 2px `focus` outline, 2px clear of the control. Focus is always an outline, never a box-shadow ring (a shadow rule can clobber a ring).
- `shadow-offset`: the light mode's hard neon offset and its hairline (above).
- `selection-edge`: a 4px edge down a row's left in `selection-line`, for a committed selection on a hued pick. A different shape from the keyboard highlight's full ring, so "selected" and "where Enter lands" read apart by more than colour. It composes with ring and shadow utilities.
- `binder-tab`, `binder-row` + `tab-hue-X`: the index tabs and mobile menu rows; the lit one is `aria-current="page"`.
- `pip`, `pip-owned`, `pip-want`, `pip-missing`: the collection scoreboard's pips; in light they differ by shape as well as colour (a dot, a thick amber ring, a thin ring).
- `shelf-ledge`, `shelf-ledge-special`: the binder shelf's ledges.
- `brand-mark-mask`: the light mode's single-colour Mark (`public/logo-mark.svg`); `BrandMark` applies it, and dark keeps the neon PNG.

### Buttons
Crisp, solid and few. One neon fill per decision. Every action button is `NeonButton` (`apps/web/components/modules/NeonButton.tsx`), the one place a button's colour is decided (Jason, 2026-10-23: "when we try to update things like the color again it is one single button"). The lint rule `theme/neon-button-only` refuses a neon fill on a raw `<button>`; a selected chip, tab or toggle is state, not a button, and stays a `<button>`.
- **Shape:** gently rounded (6px). `size` is Radix's 1, 2 (the default) or 3.
- **`variant="primary"`:** Binder Green fill, black ink. Hover is `neon-green-hover`.
- **`variant="secondary"`:** Marquee Cyan fill, black ink.
- **`variant="tertiary"`:** Add Cards Violet fill, black ink.
- **`variant="quaternary"`:** Hazard Yellow fill, black ink. For a fourth action where violet is already taken. Used by the lowest listed price (NEO-1098).
- **`variant="negative"`:** Show-Sign Pink fill, black ink. Cancel and destructive alike. A quiet destructive link or × is `ink-3` that turns `text-neon-pink-text` under the pointer. In a confirm dialog (`ConfirmDialog`) the pink confirm sits beside a cyan (`secondary`) Cancel, so the two read apart. A confirm that adds or applies rather than takes away passes `confirmVariant="primary"`: a green confirm beside a pink Cancel. Below Tailwind's `sm` (640px) the dialog's two buttons stack full width, so a long label never runs past the dialog's edge on a phone.
- **`outline`:** any of the five as an outline: the hue's `-text` role as text and a 1px edge on a clear ground, filling with the neon and its black ink under the pointer. A quiet neutral action (Back, Swap sides, Check for new scans) is `secondary outline`.
- **`dashed`:** an outline's edge drawn dashed. It means "a price we've seen" (NEO-1098, Jason: "lets give the purple the dashed line treatment as well. I like how that stands out as different"), against the solid quick prices. Only the seen prices use it: last sold is a dashed `tertiary outline`, lowest listed a dashed `quaternary outline`, last sold always first (`SeenPriceButtons`). Where a column of cards shows them, one key says which colour is which (`SeenPriceKey`, dashed swatches) and the buttons carry no captions; elsewhere each has its caption under it. Each also has a native tooltip and a full accessible name. The suggested common price is not a seen price and stays solid violet.
- **Neutral:** `button-neutral` fill, `ink` or `ink-2` text, `button-neutral-hover` under the pointer.
- **Disabled:** keyed off `disabled` and `aria-disabled` alike, so a button can stay in the tab order and still read as not live. A fill swaps to the `button-neutral` fill and `ink-3` ink in both modes: a dimmed neon (dark once used 45% opacity) still reads as the same hue and looks pressable, and on white a faded neon reads as a pale, still-pressable button. An outline fades to 50%. Not-allowed cursor in both.
- **Quiet actions:** text or ghost buttons in `ink-2` that brighten on hover, for everything that isn't the decision.
- **Buttons stand on their own** (Jason, 2026-12-02: "no need for all the additional text. Buttons need to stand on their own."). A button's label says what it does; no line beside or under it explains it. A choice the admin can take sits as a button next to the others (the Set Up wizard's pink Skip beside Next), never as a sentence about what to do first.

### Inputs / Fields
- **Style:** `field` background, 1px `field-rule` border (3:1 in light), 6px radius, `ink` text, `ink-3` placeholder, 8px × 12px.
- **Focus:** the `focus-outline` (cyan in dark, violet in light).
- **Labels:** visible `text-sm` labels in `ink-2`, above the field (or left of it at 84px minimum width). A row's own name beside its field (`#12 Ohtani` beside its title) is that field's label, and takes the same size and ink.
- **Error:** neon pink is the error colour for an invalid field (Jason, 2026-11-18: "our error state color is the neon pink"). The whole field says so, not just the note: past its cap the box takes a neon pink border, a 1px ring and a 10% tint through `OVER_FIELD_CLASS` (`components/SetSelector/TitleLengthMeter.tsx`), and the note and the counter are `text-neon-pink-text`. The box follows LENGTH alone (`data-over="true"`, set by `overFieldProps`), never `aria-invalid`: a refused save also sets `aria-invalid`, and its message is `notice-danger-ink`, which is the same `neon-pink-text` (see Notices); the box is what stays specific to the cap, so the pink box still means one thing: this text is over its cap. It goes the moment the text fits. A blocking field (the title) also sets `aria-invalid`; an advisory one that still saves (a variation past 65) does not. Either way the note is tied to the field by `aria-describedby`. A held field (`aria-disabled`, `readOnly`) keeps the pink edge and ring and shows the grey `button-neutral` fill (the stacked `aria-disabled:data-[over=true]:` variant outranks the tint). Measured contrast: pink text 4.55:1 on `raised` in dark (a margin of 0.05, so no dimmer pink) and 5.92:1 on white in light; 5.53:1 on `field` in dark; 5.58:1 on `surface` in light; 5.09:1 (dark) and 5.17:1 (light) on the 10% tint. The edge against its ground is 5.53:1 on `field` and 4.55:1 on `raised` in dark, 5.92:1 in light. Pink text fails on `row` and `chip` surfaces in dark (`TEXT_NEVER_ON`). The title and variation fields (card detail panel, Title fixer, Card titles step) use it today; other inline errors use `notice-danger-ink` (neon pink too, see Notices).
- **Off:** native `disabled`, or `aria-disabled` on a `readOnly` field that keeps focus while it waits, swaps the well for the `button-neutral` fill and the ink for `ink-2`, with a not-allowed cursor: the same swap a disabled button makes, one ink step lighter so the held value stays readable (`ink-3` misses 4.5:1 on that fill in dark). `Input` and `Textarea` own it (`components/primitives/field-off.ts`); a caller never fades a field with an opacity. Bare `readOnly` alone is not off: a field read-only only while an autosave lands must not flash grey.

### Checkboxes
- **One primitive:** `components/primitives/Checkbox.tsx`. Never a raw `<input type="checkbox">` and never a native-sized or `accent-*` box.
- **Box:** 16px, `rounded`, `control` border on a `field` fill; checked, `selection` fill and border with a `surface` tick. The tick follows the input's own state (`peer-checked`), so controlled and uncontrolled use both show it. Indeterminate (a caller sets `el.indeterminate` through the ref, as native) takes the same fill with a `surface` dash in place of the tick; no prop.
- **Row:** the whole row is one `<label>` at least 24px tall (WCAG 2.5.8), so the text toggles the box while the box stays small. Rich labels go in as `children`; set the row's type on the Checkbox (`className="text-xs text-ink-2"`). A box with no label is the bare box, for a caller that already wraps it in its own label; its hit area grows to 24px with `.hit-area-24` on the input (a pseudo-element, so no nested label) and it dims to 60% when off.
- **Off:** native `disabled` or `aria-disabled` dims the row to 60% with a not-allowed cursor. `aria-disabled` keeps the box focusable; the caller's `onChange` ignores the change. Focus is the `focus-outline`. In forced-colors mode the border, tick and dash draw in `CanvasText`.

### Lists and pickers
- **Tile rows** (the set picker's columns): `bg-row border-row-rule hover:bg-row-hover`. White tiles with a visible edge in light, never a heavy grey tile.
- **Selected row:** the column's hued pick (`bg-pick-X border-pick-X-rule`) plus `selection-edge`.
- **Keyboard highlight** ("where Enter lands"): a green tint (`bg-neon-green/20`), a 2px inset `ring-neon-green-text`, and in dark a faint inner glow scaled by `--glow`.
- **Popover options:** `hover:bg-hover-raised`; the highlighted option takes the same green tint.
- **Click target:** dashed `border-selection` at rest, solid on hover.

### Cards / Containers
- **Corner Style:** 8px.
- **Background:** `raised` on `surface`; `field` for wells inside it.
- **Shadow Strategy:** none at rest in dark (tonal); `shadow-offset` on sheets in light; floating layers only.
- **Border:** 1px `rule` or `rule-strong` where a card meets a similar tone.
- **Internal Padding:** 16px; 32px on marketing panels.

### Stacked box rows (My Boxes)
A box row too full for one line stacks like cards standing in a real box, collapsing a little more with every card and never in a jump: cards overlap by a step solved to fill the row (down to a 3px edge); then the cards become strips and the 6px in front of each divider and section's front card closes up to nothing; then each section's front card narrows to an edge; then the dividers go edge-on (a strip held at 24px, the WCAG 2.5.8 target size, while the cards can still give; the name wraps across it until the strip is under 64px, then is written sideways at the normal lettering and never clipped: the divider grows taller); then the card edges themselves go below 3px, so no card is ever clipped; and as a last resort, once the cards are at that floor, the dividers go under 24px too so the row always stays one line (the row's button is the equivalent control at that width). The row's left column and each divider become buttons that spread out that row or just the cards behind that divider, one at a time, Escape stacking it again and returning the keyboard to the button that spread it; an open section wraps and grows in place, pushing the rows below it down, and one wider than the row, or too wide to leave the rest of the row its edge-on dividers, takes no room from the other sections' dividers, which stay readable. A row that fits is never stacked (`boxStack.ts`, NEO-805). In a box sorted by set, a divider's section (its run of dividers and the cards behind them) is never split across rows: the rows are dealt so the fullest row is as small as whole sections allow, then as evenly as they allow (no row left empty while another holds two sections), the front rows fuller on a tie, and a section bigger than an even share keeps its row and stacks there (`setFlow.ts`, Jason 2026-12-13: "treat full stacks as priority over balance").
A row's button is named "Row N, X cards" and a divider's by its own text, `aria-expanded` carrying the state; an open row or divider is drawn pressed in (a ring inside its edge, its tab standing taller and, on the row, glowing) and the row's tab carries a decorative chevron, down while stacked and up while spread; a card that spreads its row is ringed like a focused one and scrolled into view, clear of the hunt tray; a photo in the pile wears the drawn card's set-and-number corner; each strip has a 1px edge; the kraft stays physical in both themes, and stacked rows add no motion.

Every card in a box is drawn whole, in a row, on the table strip and on a visitor's share page alike (Jason, 2026-12-14: "show whole cards in unsorted boxes too"): the face is a divider card's size, 72px by 72*7/5 (100.8px), not a 66px card top, and it lifts 6px as a whole (art, ring and quantity badge together) when pointed at or focused. Every row's list and the not-sorted strip leave 14px of headroom above the cards for that lift and its ring, an owner's row picker stays under its card, and a pile's seam texture (`--face-h`) is a whole card tall. A tile off screen holds 101px of height (133px with an owner's picker, 149px on a phone) until it is drawn. The Up for Trade pile keeps its 66px card tops until NEO-826 redraws it. Dig deeper is gone from every box desk.

### Navigation: Binder Index Tabs (signature)
The right-edge vertical tab stack is the binder metaphor made literal. Each tab is an icon plus a `text-base` label in `ink-3` at rest. Every tab is 170px wide; a resting tab sits 10px past the right edge and the active one slides fully out (hover pulls a resting tab out 6px), so the movement is a transform, never a width change. The active tab takes its section hue for text; in dark it sits on `raised-deep` and glows, in light every tab carries a 4px edge in its hue and the lit one 6px with a soft drop. A tab can carry an unread count (`tab-count`, NEO-720): text beside the label in a small pill, the tab's hue as the fill with black ink. The link's name stays its label, and the count is its `aria-describedby` ("3 unread", "99+ unread"), which says what the number counts; only Requests (the collector's count) and Admin (the crew's, admins only) carry one. The crew's is unread messages plus shared photos to review (NEO-976), added into one number ("99+" past 99 together) and described one by one ("3 unread", "12 to review", "3 unread, 12 to review"). An admin has two tool sections, each with its own row of sub-tabs that fits one line on a desktop: Catalog (NEO-944: Sets to Build, Set Builder, Players, Teams, Franchises, Leagues, Tags, Caption Words, Scans), which carries no count, and Admin (Collector Requests, Sync Status, Pipeline Runs, Build sets with AI). A list of more than eight tabs (an admin's nine) tightens from 740px of window height and under, and again from 590px (tabs 40px tall, 2px apart); a shorter one tightens from 680px only, so the stack stays clear of the header (nine tabs from about 534px of height up). The Admin section's own nav adds one more count (NEO-916): Collector Requests carries the number of open requests plus shared photos to review in `tab-count tab-count-pink` (neon pink with `on-neon-pink` ink, a count that asks an admin to act), described as "3 open", "12 to review" or "3 open, 12 to review". The page's Shared photos chip carries the photos to review alone in the same pink pill, inside the chip and no taller than it, described "12 to review"; no other chip has one, and no count shows at zero or while it loads. On a phone the Admin count sits on the menu row, and the menu toggle gets a dot while either count is above zero. Below 1024px the same destinations live in a slide-in panel from the right (0.24s, expo ease-out; a 0.15s fade under reduced motion).

### Header and Wordmark
The sticky header carries the brand mark and Neon wordmark at left and account actions at right, with sign-out as a Show-Sign Pink button (leaving, not destroying). The pulling logo appears on the public hero only, where it switches on once like a neon sign (dark, two flickers, lit, then it holds). It never loops, and under reduced motion it is simply lit.

### Clerk
`clerkAppearance(mode)` (`components/modules/clerk-appearance.ts`) skins every Clerk surface from `<ClerkProvider>` in the page's mode. Clerk renders outside our CSS, so the colours are literal hexes, taken from `tokens.ts` where they are roles. Clerk paints its text links in `colorPrimary` (our button fill), so the link elements are pointed at `neon-green-text`; in light a field's edge is drawn in `control`, because Clerk's own edge is 11% of `colorBorder`.

### Helper text: keep it to a minimum
A control gets its label and nothing more (Jason, 2026-11-16: "There is too much text on the screen again"; 2026-12-02: "generally speaking we should keep helper text to a minimum"). No always-on hint line explaining what a field or button does. A line earns its place only when it carries state the user must act on (an error, a blank value and why), and then it is short. When a hint feels needed, change the control or its label first.

### Spinners
Spinners keep turning under reduced motion, at 2.4s a turn, because they are the only sign of loading.

## Do's and Don'ts

### Do:
- **Do** paint with roles, and pick the role by its job, not by its value in one mode.
- **Do** put black ink on every neon fill, in both modes.
- **Do** use `text-neon-X-text`, not `text-neon-X`, for neon text.
- **Do** keep each section in its tab's hue.
- **Do** give each sibling tool's icon its own neon hue (never pink).
- **Do** paint every cancel and destructive action Show-Sign Pink (`NeonButton variant="negative"`).
- **Do** build every action button with `NeonButton`; never hand-roll a neon-filled `<button>`.
- **Do** give a selected or active state a line as well as any glow or tint.
- **Do** scale every glow by `--glow`.
- **Do** honour `aria-disabled` on disabled buttons.
- **Do** stop the glow pulse under `prefers-reduced-motion`.
- **Do** print on white: print documents pin black on white and never load the app stylesheet; on-screen previews of paper use `bg-paper`.
- **Do** look at every new screen in both modes, at desktop and phone widths.
- **Do** let a button's label carry its meaning; keep helper text to a minimum.

### Don't:
- **Don't** add an always-on hint line under a field or beside a button; offer the way forward as a button instead.
- **Don't** use a `dark:` variant, a grey palette step, `text-white`/`bg-black`, or a raw hex in a class. The lint rule refuses them.
- **Don't** branch on `[data-theme=light]` in a component's classes. If a role is missing, add it to `theme.css`, `@theme` and `tokens.ts` together.
- **Don't** use white text on neon pink, cyan or green.
- **Don't** fade neon text with `animate-pulse`; pulse the glow instead.
- **Don't** use the Neon display face anywhere but the wordmark.
- **Don't** set headings in gradient text; a heading takes its section's one hue (One Hue Per Section).
- **Don't** hand-mix a near-neon hex. `#00B7FF` and `#FF2EB3` crept into 80 files before the 2026-10 audit folded them back into Marquee Cyan `#00C2FF` and Show-Sign Pink `#FF2E9A`.
- **Don't** put a glow on a resting element.
- **Don't** use neon pink for anything but the negative: cancel, destructive, and errors (an invalid field, an error message, an error banner).
- **Don't** paint an error red or salmon. Errors are neon pink (`notice-danger-*`); the only reds left are a sport's and a team's own colours and the SP attribute badge (`pick-red`).
- **Don't** reach for a hued palette step (`bg-red-600`). Every hue has a role; the lint rule refuses the step.
- **Don't** draw a divider with `border-rule` inside a `bg-raised` card. In dark mode `rule` (#1D293D) matches the card's fill (#1E2939) and the line vanishes; use `border-rule-strong`.
