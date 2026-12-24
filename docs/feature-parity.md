# Feature parity: web, Mac, Windows

NeonBinder ships on three clients: the web app (`apps/web`), a native Mac app
(SwiftUI, `apps/macos`) and a native Windows app (WinUI 3, `apps/windows`). All
three use the same Convex backend and share no client code. The UI and flow may
differ per platform; the features may not (NEO-874).

**How to use this file**

- Every PR that adds or changes a user-facing feature adds or updates its row
  here, in the same PR.
- A feature counts as shipped on a platform only when that platform's column
  says `shipped`.
- The `feature-parity-auditor` agent checks the Web, Mac and Win columns
  against the diff. A feature that is `shipped` on one platform and `—` on
  another is a parity gap.
- **Client logic** lists rules the web runs in the browser (the L-codes,
  defined below). A native client can't import TypeScript. Before a native
  build of that feature starts, each rule moves behind a Convex function, and
  the web moves onto the same function. Native clients never re-implement a
  rule.
- Status values: `shipped`, `building`, `—` (not started).

**Device codes:** SCN scanner · CAM camera · PRT print at true page size ·
FILE file pick or drag-drop · CLIP clipboard · OAUTH browser sign-in hand-off ·
DND drag between targets · KEY keyboard-first flow with app shortcuts.

**Launched:** Mac — not yet · Windows — not yet. A platform is launched at its
first store or direct-download release; from then on every feature PR ships
on it (the parity auditor switches from native-PR mode to every-PR mode).

Inventory taken from `origin/main` at 348d5544 (2026-12-17).

## Client-side logic register

| Code | What the web does in the browser today | Where |
|---|---|---|
| L1 | Set-build executor: the SERVER runs the Set Up build queue since NEO-940 (`setUp.kick`, `convex/setUpExecutor.ts`; a build survives a closed tab); the browser picker (`createRunnerEngine`) is gone. What still runs in the browser: the Build step's "kick again when a held source stops blocking" (`BuildStep.tsx`, a row that was held and now reads Waiting; the watch that was `watchHold`), the build ledger's per-row state (`BuildLedger.tsx` `deriveBuildRows`: held "Waiting on X", tidy, and "Built · N cards left" are derived in the browser from the job rows and the cards, so native needs a server per-row state first), the Match Cards session on a parked row (`useMatchCardsSession`, which commits the admin's own confirmed pairs; see L2), and the one-parallel build panel | `components/SetUp/leaf-build.ts`, `useSetUpRunner.ts`, `components/SetUp/BuildLedger.tsx`, `app/admin/set-builder/set-up/BuildStep.tsx`, `SetSelector/ParallelBuildPanel.tsx`, `CardChecklist.tsx` |
| L2 | Match Cards: the rule no longer lives in a component. Its seed, reducer, pick options and Confirm builder are in `convex/lib/matchCards/`, and `matchCards.questions` (what the dialog asks on a parked row) and `matchCards.confirm` (`dryRun` previews, otherwise commits as the run's actor; admin only, only the admin who fetched the row) run them on the server for the MCP and for native clients (NEO-942). What stays in the browser: the web dialog (`CardPairingModal`, `components/SetUp/useSetUpRunner.ts` `useMatchCardsSession`) still imports those same modules and runs them on the admin's screen, then commits the admin's own confirmed pairs through its existing path, and so does the leaf dialog in `CardChecklist` (its own Match Cards on a leaf's fetch, outside Set Up); neither calls `matchCards.questions` or `matchCards.confirm` yet, so the web moves onto them before a native Match Cards build. One lease covers both ways of confirming a Set Up row: the browser's Confirm takes the row's confirm lease first (`matchCards.claimBrowserConfirm`, extended before each write by `matchCards.renewBrowserConfirm` and released by `matchCards.releaseBrowserConfirm`; the same compare-and-set as the MCP's confirm: row parked, same attempt and batch, no live lease), so an agent's confirm is refused while the browser commits and the browser's is refused while an agent's tail runs. The lease records who holds it (`confirmingBy`, `browser` or `tail`, a literal and never an identity); the three browser lease mutations answer only to the admin whose run the row is (the row's actor; a run whose actor was cleared answers to any admin), renew and release act only on a browser's lease, and a renew refused (the lease lapsed, another confirm took the row) stops the commit with nothing more written or reported. The commit carries the lease it holds (`confirmLease` on `selectorOptions.commitCardChecklist`, passed on to the prelude, chunk, card-count and finalize mutations), and each compares it in its own transaction (the job is this leaf's, parked, that lease, still live), so a lease that lapsed after the last renew writes nothing; the server's tail presents its own lease the same way. The check is mandatory while a lease is live: a commit that presents none (the Set Builder screen's, the browser's refetch) is refused in every phase while the leaf's job is parked with a live lease, whoever holds it, and is unchanged when none is live; the browser's refetch also does nothing while the row shows a confirm holding it. The browser's `setUp.report` is bound to the attempt it read and to the lease it holds (`lease`), so a late report after its lease lapsed settles nothing and clears nothing, a report bound to neither a lease nor a batch is refused while a lease is live, and while a lease is live only the row's admin (any admin when the run has none) is answered. A Confirm refused because a browser holds the row says "Match Cards is saving this row in another tab." only to the run's own admin and "Match Cards is saving this row." to anyone else While a lease is live the Build step's Match Cards button is held (`aria-disabled`, still focusable) and described by a reason line under the row, "An agent is confirming this row." or, for the admin's own other tab, "Match Cards is saving this row in another tab." and, for any other viewer of a browser's hold, "Match Cards is saving this row." (`setUp.jobs` row `confirming`, `agent` or `browser`, and `heldByYou` on a browser hold for the run's admin; a refusal's alert stays until the next Match Cards press; `CardChecklist`'s leaf dialog has no job row and takes no lease). A confirm tail the scheduler starts with less than eleven minutes of its fifteen-minute lease left commits nothing. The decision to skip Match Cards (`matchCardsNeeded`) and the building of the pairing cards are on the server since NEO-940 (`convex/lib/setUp/*` runs in the executor, which parks the row when a card needs the admin) | `SetSelector/CardPairingModal.tsx`, `components/SetUp/pairing-inputs.ts`, `components/SetUp/useSetUpRunner.ts`, `components/SetUp/BuildLedger.tsx`, `convex/lib/matchCards/*`, `convex/matchCards.ts`, `convex/lib/setUp/{matchCardsNeeded,pairingCards,leafBuild}.ts` |
| L3 | Marketplace sync sends the server returnedIds/coveredSides, and the server unlinks on them (invariant 5). Move server-side before a second client exists. | `SetSelector/selector-sync-feedback.ts`, `store-reconciled-until-done.ts`, `convex/selectorSyncStore.ts` |
| L4 | Checklist file parsing (PDF, CSV, XLSX); the staff codes it takes off a name come from `api.attributeTags.list` and are stored with the row (MGR as `manager`, the rest as `chips`) | `lib/checklists/*` (pdfjs-dist, fflate) |
| L5 | Shared rule modules run in the browser: card attention, title preview, team fill, attributes and tags, expected features, base-match probe queue | `convex/features/{cardAttention,generateListing,listingInputs,listingLimits,expectedFeatures}`, `convex/lib/{teamFill,cardAttributes,attributeTags}`, `SetSelector/base-match-probe.ts`, `tidy/walk-memory.tsx` (NEO-906: the browser still drives the open pass and the sitting, i.e. walk memory, trail and skips, through the shared `lib/tidyOpenPass`; native reaches the pass only through `tidyOpenPass.runLeaf` / `runSet`, and the web should move onto those server functions before a native Tidy Up is built; NEO-924: native answers go through `tidyAnswers`, not through the tiles' own mutations) |
| L6 | Collection view model and optimistic write engine; box order; binder page model; smart-binder rule evaluation | `collection/final/data/convexStore.ts` (applyChange), `lib/collection/{box-order,binder-rule}`, `binders/model.ts` |
| L7 | Intake lanes, held-intake tray, chunked uploads with retry | `intake/realLanes.ts`, `intake/heldIntake.ts`, `convex/lib/intakeMatch`, `lib/placeholders/upload-run.ts`, `lib/collection/upload-with-retry.ts`, `lib/upload/direct-upload.ts` |
| L8 | Photo resize and re-encode before upload (HEIC included); crop and rotate geometry | `lib/collection/copy-photo-resize.ts`, `lib/photo-edit/geometry.ts`, `CardPhotoViewer/canvasRender.ts` |
| L9 | Every printed page is laid out as HTML in the client; QR codes are drawn in the client | `lib/print/*-html.ts`, `sheet-layout.ts`, `spine-fonts.ts`, `contrast.ts`, `lib/shipping/label-formats.ts`, `components/modules/QrCode` |
| L10 | Public links built from the page's own origin (scan pages, share links, sticker links) | `SalesTab.tsx`, `pick/PrintStickersButton.tsx`, `print/labels/page.tsx`, `binders/ShareLink.tsx`, `lib/collection/share-links.ts` |
| L11 | Server limits hand-copied into the client (for example `MAX_PHOTOS_OF`) | `RealAddCardsTab.tsx`, `data/store.ts` |
| L12 | Pick-list model; price-sticker plan, caption and minimum | `pick/model.ts`, `stickers/stickerPlan.ts`, `convex/lib/{stickerCaption,stickerMinimum}` |
| L13 | Address parsing, postage error copy, tracking status and delivery progress | `lib/shipping/{parse-address,postage-error,tracking-status,delivery-progress}` |
| L14 | eBay setup gaps, MySlabs money, marketplace pause and re-auth notices | `lib/marketplace/*`, `convex/lib/{ebayListing,listingReadiness,marketplacePause}` |
| L15 | Dashboard top band: which section leads, the side column's order, and which stat tiles are offered and how they read | `dashboard/screen/{DashboardScreen,TopBand}.tsx`, `dashboard/screen/{stats.ts,Hopper.tsx,ToDo.tsx}` |
| L16 | "Needs review" list narrowing by the search box and Sport/League filter (the sport is also sent to `listPending`, but the browser still applies the filter to what comes back) | `lib/mlb-sync/review-filter.ts`, `components/admin/PlayerManagement.tsx` |
| L17 | Add Cards with a wide pick: holding a card in Pairing & matching while it is checked or its card loads; asking the group question once, on the first tile of a group; the pick's title and its checklist-or-scope choice before a run exists; reading the panel's lists once, then filtering them to the run's checklist and container; letting a wide box run start with a condition but no common price (each save is held for its card's price instead) | `intake/realLanes.ts`, `intake/RealAddCardsTab.tsx`, `intake/RealSetButton.tsx`, `intake/WidePickChecklist.tsx`, `inventory/listing/ListingGate.tsx` (`useIntakeRunLock`) |
| L18 | Add Cards' warning on a serial number that looks wrong: not blank and not number/number (spaces around the numbers or the slash, and leading zeros, are fine), a zero in either, or the first number higher than the second. It never blocks a save; judged when the field is left, gone as soon as the value is fine, shown for a value read from the scan too | `lib/collection/serial-odd.ts`, `intake/serialWarning.tsx`, `intake/serial.tsx`, `intake/ui.tsx` |

## A. Sign-in, shell and profile

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| Sign in / sign up | Clerk account; JWT to Convex | `/signin`, `/sign-up` | `auth`, `userProfile` | OAUTH | — | shipped | — | — |
| App shell | Binder tabs, phone nav, admin gate | layouts | `userProfile` | KEY | — | shipped | — | — |
| Appearance | Light, Dark, System theme | `/profile/settings` | `userProfile` | — | tokens in `app/theme.css` | shipped | — | — |
| Defaults | Default condition, minimum print price, how binders open | `/profile/settings` | `userProfile` | — | — | shipped | — | — |
| Public profile | Username, avatar, bio for `/u/:username` | `/profile/public` | `publicProfile` | FILE | — | shipped | — | — |
| Marketplace connections | BSC and SportLots (password sent once, never stored), eBay (OAuth plus policies), MySlabs (API key), BSC listing settings | `/profile/credentials`, `/profile/ebay` | `credentials`, `ebayConnect`, `myslabsConnect`, `marketplacePause` | OAUTH | L14; eBay return-origin allowlist | shipped | — | — |
| Return address | Private ship-from address | `/profile/shipping` | `shipping` | — | L13 | shipped | — | — |
| Postage key | EasyPost key: save, check, clear | `/profile/postage` | `postage` | — | — | shipped | — | — |
| API keys | Self-service Clerk API keys | `/profile/api-keys` | Clerk only | CLIP | — | shipped | — | — |

## B. Dashboard and requests

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| Dashboard | Stats, set board, just completed, hopper, top band (Out the Door, boards or all-shipped tile, with sales and runs-sorted stat tiles filling the column beside it), new listings, to-do, sync holds; could fit (smart binders), boxed copies included, named by their box ("In Dime Box") and opened on the Inventory side | `/dashboard` | `dashboard`, `listingSync`, `inPersonSales`, `syncReports` | — | L5 (title preview), L15 | shipped | — | — |
| Report to crew | Report a data problem from a card or set | dashboard, card drawer | `syncReports` | — | — | shipped | — | — |
| Card and set requests | Ask the crew for a missing card or set; read the replies | `/requests?request=`, Request dialog | `requests`, `collectionRequests`, `catalogPhotos` | FILE | — | shipped | — | — |
| Admin dashboard tiles | Crew desk, usage counts, MLB review count, sets to build | `/dashboard` (admins) | `crewDesk`, `adminUsage`, `mlbSyncSuggestions`, `setsToBuild` | — | — | shipped | — | — |

## C. Collection (binders)

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| My Cards | Owned shelf, need list, quick add, find card, scoreboard | `/collection?tab=cards` | `collection`, `collectionOwnedSearch`, `collectionWants` | KEY | L6 | shipped | — | — |
| Checklists | Sport, year, brand, set cascade; search; have and want toggles; jump to a card | `/collection?tab=checklists`, `/inventory?tab=checklists` | `collectionCatalog`, `collection`, `collectionWants` | KEY | `convex/lib/catalogView` | shipped | — | — |
| My Binders desk | Binders, 9-pocket pages, page turns, pack tray, binder settings, label designer | `/collection?tab=binders` | `collectionContainers`, `boxPages`, `collectionBoxSections` | DND, KEY | L6 | shipped | — | — |
| Smart binders | Rule builder; scheduled fits; show every parallel and more than one copy settings; owned and boxed copies count toward could fit; the cover's "N have, M need" keeps its count past the 900-slot cap (`needs` returns `total`) | binder settings | `binderRules`, `binderFits`, `collectionContainers`, `dashboard` | — | L6 | shipped | — | — |
| Binder scope | "Binder: All" pick narrows every view | `?scope=` | `collection` | — | L6 | shipped | — | — |
| Card drawer | Detail, copies, condition, notes, types, also pictured, move between homes, previous and next | `?card=` on any tab | `collection`, `collectionContainers`, `cardNotes` | KEY | L6 | shipped | — | — |
| Change version | From a saved copy, move it to another version of the same set: pick the version, the one card with the same number is preselected (never a tie), else pick or search; a different name is warned about, beside the confirm; the result says what it moved from and to; photos and details stay with the copy; a boxed copy needs the new version's common price, and one with no price of its own is told when the price it sells at changes; every copy on the line moves together; a plain line can merge into an identical one; private cards aren't offered it | card drawer | `copyVersion`, `listingGate` | KEY | — | shipped | — | — |
| Card photos | Copy photos and catalog photos: add, pair front and back, crop, rotate | card drawer | `copyPhotos`, `photoEdits`, `catalogPhotos` | FILE | L8 | shipped | — | — |
| Undo | Status line undoes the last write | all tabs | `collection` (inverse writes) | KEY | L6 | shipped | — | — |
| Share links | Make a binder, box, want list, trade or for-sale page public and copy its link | binder settings, share | `publicProfile`, `publicCollection` | CLIP | L10 | shipped | — | — |

## D. Inventory (boxes) and selling

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| Inventory list | Search, quantity rows, quick entry, target box | `/inventory?tab=cards` | `collectionInventory`, `collection` | KEY | L6 | shipped | — | — |
| Common price | Per-set price, required before boxing | inventory, intake | `commonPrices` | — | — | shipped | — | — |
| My Boxes desk | Boxes, big box, box stack, sort, listed toggle, public box | `/inventory?tab=boxes` | `collectionContainers`, `boxPages`, `collectionBoxSections` | DND | L6 (box order) | shipped | — | — |
| Quick count into a box | Checklist counts typed straight into a target box | `/inventory?tab=checklists&box=` | `collection`, `collectionInventory` | KEY | — | shipped | — | — |
| Marketplace listing | Listing gate, held cards, Sync, listed-on, MySlabs hold release | card drawer, Sync status | `listingSync`, `listingGate`, `listingDrainMyslabs`, `cardListedOn` | — | L5, L14 | shipped | — | — |
| Sync status | What is syncing, what waits, each set's last result | `/inventory?tab=sync` | `listingSync`, `syncReports` | — | — | shipped | — | — |
| Sales | Marketplace orders (eBay orders on one tracking number placed within 30 days of each other show as one, total after refunds); show sales pending confirm or cancel; packing list; order sticker | `/inventory?tab=sales` | `listingSales`, `inPersonSales`, `orderSticker`, `shipmentTracking` | PRT | L9, L10 | shipped | — | — |
| Pick list | Pull sold cards: mark pulled, sold photos, print sheet | `/inventory?tab=pick` | `pickList` | PRT | L9, L12 | shipped | — | — |
| Price stickers | QR price stickers for the show table | boxes, inventory | `saleStickers`, `stickerCaptions` | PRT | L9, L10, L12 | shipped | — | — |

## E. Intake and scanner (primary native goal)

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| Add cards from photos | One run per home and set; lanes (Reading, Pairing & matching, Needs you, Saved), where a Pairing & matching tile shows the picture and what was read, not the file name (a failed photo keeps it); save, swap, unpair, set aside; change set; recent runs; held tray; Fits: smart binder suggestions (file a card straight into a binder its rule takes it in). Also a top-level Add Cards screen (NEO-931): one picker grouping every binder and box under its own heading, nothing preselected, no photos, scanner code or checklist until one is picked; recent runs of both kinds, each home named with its kind ("Main (binder)"). A refused drop says why inside the drop zone. A send under way starts its run in the picked home even if another run is opened meanwhile, and if it fails the photos stay for that home; photos held for one kind of home never go into a run of the other, they wait for New run, and a run takes no drop while they do; with no run open, a picked home of the other kind is unpicked, so only a new pick sends them | `?tab=add&run=` (both sides), `/add-cards?run=` | `intakeRuns`, `intakePhotos`, `placeholderStream`, `placeholderPairing`, `placeholderPipeline`, `adapters/placeholderUploads`, `binderRules` | FILE, DND, KEY | L7, L8, L11 | shipped | — | — |
| Wide picks and version labels | The set pick takes any level (any sport, a sport, year, brand, set, or an insert with or without its parallels). NB finds each card under the pick, works out which version it is and labels it Matched, Likely Base or Check this; one question answers the cards whose versions NB can't tell apart; a card found nowhere under the pick offers Look in all of the sport. A card waits in Pairing & matching until it is checked, and a saved one names its checklist. In Review, every waiting card with versions to list has a Version box, whether it is Matched, Likely Base, Check this or picked by the collector: it shows the version the card is on, marks it in the list, changes nothing when that one is picked (on a Check this card it confirms NB's guess as the collector's own), and picks another as the collector's own (asking which card when the version holds two or more); Check this also offers Try again (a check that didn't finish), and find by hand. A refresh reopens the pick. A single checklist matches as before. Wide picks sit behind a server switch (`intakeIdentify.widePicksAvailable`); offer them only while it says so. Try again is offered when a row's `canRetry` says so. An insert picked with its parallels reads "<title> and its parallels" (the run's `pickTitle`; before a run exists the client words it, L17), so it never reads like the insert alone | `?tab=add&run=`, `/add-cards?run=` | `intakeRuns`, `intakeIdentify`, `intakeScanner`, `adapters/preprocess` | KEY | L7, L17 | shipped | — | — |
| Save Likely Base in bulk | Wide picks only (behind the server switch): Save N Matched leaves Likely Base out; Save N Likely Base saves those. On a box, cards held back for a missing common price are said once for them all, with a jump to Prices needed | Add cards → Needs you | `intakeRuns` | KEY | — | shipped | — | — |
| Serial number from the scan | The serial read off the card is filled in, editable, and saved on the copy; a card with a serial is one copy, which the save itself keeps to. A serial that looks wrong gets a short warning by the field and still saves (L18) | Add cards | `intakeRuns`, `intakeIdentify` | KEY | L18 | shipped | — | — |
| Prices needed | Wide picks only (behind the server switch): on a box run, the checklists with no common price in one list, with one price for all of them. Each entry carries its checklist's `title` | Add cards (box run) | `intakeChecklistPanel`, `commonPrices` | KEY | L17 | shipped | — | — |
| Wide checklist panel | The panel under a wide pick (behind the server switch): on a box, the cards in stock inside the pick (In stock locked on); on a binder, the cards saved in this run. Each checklist and saved card carries its `title` | Add cards | `intakeChecklistPanel` | — | L17 | shipped | — | — |
| Scanner | Duplex sheet-fed scan of each card, front then back, into the open run. Web today: a separate Mac CLI (`apps/scanner`, bundled SANE) joins by six-character code using an API key. Native: drives the scanner itself, with no code, key or extra download, and uploads with the signed-in user's Clerk session (never an API key or machine token, never `joinIntakeRunByScannerCode`; a function that accepts only the machine token is a server endpoint needed). | Add cards → Use a scanner | today `intakeScanner`, `adapters/placeholderUploads`, `placeholderStream`; native the same minus the join | SCN | Per-model scanner settings, tone, settle, stall watchdog, release on stop (`apps/scanner/src/{scanimage,tone,session}.ts`) | shipped (CLI, Mac only) | — | — |
| Placeholder sheets | Upload scans; review grid; hand-crop rescue; print a 3×3 true-size sheet | `/print/placeholders?jobId=` | `placeholderPipeline`, `placeholderPairing`, `placeholderStream` | FILE, PRT | L7, L8, L9 | shipped | — | — |

## F. Printing and shipping

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| Print Shop hub | Lists the print tools | `/print` | — | — | — | shipped | — | — |
| Shipping label | Address, buy USPS postage (EasyPost), print 4×6 or PWE | `/print/shipping` | `shipping`, `postage`, `usageEvents` | PRT | L9, L13 | shipped | — | — |
| Blackout label | Solid black 4×6 to cover an old label | `/print/shipping/blackout` | — | PRT | L9 | shipped | — | — |
| Label history | Reprint the last 25 labels; USPS scan timeline; buyer scan link | `/print/labels` | `shipping`, `shipmentTracking` | PRT, CLIP | L9, L10, L13 | shipped | — | — |
| QR code | QR for an in-person sale | `/print/qr` | `publicProfile` | PRT | L9 | shipped | — | — |
| Spine labels | Player name in team colours; 11 typefaces; Letter or A4 | `/print/spine-label` | `teams`, `leagues` | PRT | L9 (fonts, contrast) | shipped | — | — |

## G. Set Builder, Set Up and Tidy Up (operator)

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| Set Builder drill | Sport → year → brand → set → variant types, inserts, parallels; create, rename, move set to brand, make insert or parallel, promote to set; attributes panel | `/catalog/set-builder?sport=…` | `selectorOptions`, `brandView`, `setInsertConversion`, `setParallelConversion` | KEY | L5 | shipped | — | — |
| Marketplace tree sync | Fetch BSC and SportLots; sync review; SportLots set review; attach sets; cross-listing import; re-auth and paused notices | Set Builder | `selectorOptions`, `slSetReview`, `marketplaceFetchCache`, `marketplacePause` | — | L3, L14 | shipped | — | — |
| Card checklist | Fetch, Match Cards, commit; card editing (players, teams, features, league, prefix, notes, titles: the set's last words say once when the insert opens with them, NEO-864, and a title carries one of AU, AUTO or Autograph, NEO-904); saving a source checklist builds its parallels one at a time, and the build panel counts the cards saved on the one being built ("60 cards so far", NEO-933) | Set Builder leaf | `cardChecklist`, `checklistCandidates`, `cardPlayersBulk`, `cardSecondaryPlayers`, `cardFeaturesResolve`, `cardNoTeamBulk`, `cardLeague`, `parallelChecklistBuild` (`countParallelCardsSince`, from `getParallelCountStart`) | KEY | L1, L2, L5 | shipped | — | — |
| Publisher checklists | Upload a PDF, CSV or XLSX (a dual listed on one row per signer reads as one card, NEO-914); publisher links; pairs | Set Builder, Set Up | `publishedChecklists`, `publishedChecklistPairs` | FILE | L4 | shipped | — | — |
| Set Up wizard | Fetch, Checklist, Base, Group parallels, Reconcile, Attributes, Build (a parallel links its source cards to the marketplace's by number even when the parallel prints extra letters on the end and keeps the marketplace's own cards no source card claims as cards of the parallel; NEO-917). NEO-940: the Fetch is driven by the server (`setUpFetch.start`, `setUpFetchDriver`; the Fetch step starts it and reads its state; a line's one-line Retry calls `setUpFetch.fetchLine`), and Build it runs on the server, so a fetch and a build carry on with the tab closed and nothing asks the admin to keep the tab open (the server acts through ONE Clerk session per admin, reused across runs, fetches, laps and retries and rotated after 24 hours, and a Clerk 429 is a wait at Retry-After or later, never a failed row, for 10 minutes from the first); a row the server could not build says why ("The admin who started this build can no longer build. Press Retry." or "This row stopped three times before it finished. Press Retry."); Attributes' Next fills each empty Total Cards with the offered count on the server (`setUpTotals.fillOfferedTotals`, "filled in for us"; not once the build is finished, `buildIsFinished`); NEO-942: a row parked on Match Cards can be answered with no screen (`matchCards.questions`, `matchCards.confirm`; the rule is in `convex/lib/matchCards/`; the web dialog still runs it in the browser, L2); `setUpStatus.forSet` is the one read of where a set stands (counts, rows needing someone, fetch ledger, paused, and for a set with no Base whether a parallel must be picked and which parallels it can be) for the MCP | `/catalog/set-builder/set-up` | `setUp`, `setUpExecutor`, `executorSessions`, `setUpStatus`, `setUpTotals`, `setUpFetch`, `setUpFetchDriver`, `matchCards`, `parallelChecklistBuild`, `setReconciliation`, `baseMatchProbe`, `autographFormat`, `tidyAttention` (row counts) | KEY | L1, L2, L5 | shipped | — | — |
| Tidy Up | Walk through names, teams, careers, tags and titles | Set Builder, Set Up | `tidyCards`, `tidyLookups`, `tidyNames`, `tidyEditNames`, `tidySettleTeamNames`, `tidyCameo`, `titleDrops`, `parallelCopyTitles`, `tidyAttention` (per-leaf counts: pink, blue, walk, holds), `lib/tidyWalkOrder`, `lib/careerGapPairs`, `lib/teamPrefill`, `lib/settleWaiting`, `features/cardAttentionLive`, `lib/tidyOpenPass` (the open pass: auto-link, set picks, name lookups; the browser and the server run the one `runOpenPass`), `tidyOpenPass` (`runLeaf`, `runSet`: the open pass with no browser), `tidyWorklist` (`setWorklist`: every open question of a set, pink and blue, grouped by question with evidence and the answers each accepts; read only), `lib/tidyQuestions` (the grouping), `tidyAnswers` (`answer`: batched answers to those questions for the MCP, an admin action; each runs Tidy Up's own write, `dryRun` says what it would do and rolls it back), `lib/tidyAnswerResults` (the result of each answer). Note (NEO-906): the browser still drives the open pass and the sitting (walk memory, trail, skips) through the shared `lib/tidyOpenPass`; native reaches the open pass only via `tidyOpenPass.runLeaf` / `runSet`, and the web should move onto those server functions before a native Tidy Up build | KEY | L5 (heaviest) | shipped | — | — |
| Sets to Build | This year's sets still unbuilt | `/catalog/sets-to-build` | `setsToBuild` | — | — | shipped | — | — |
| Set-building MCP | A remote MCP server any LLM client can use to finish sets. Each admin signs in as themselves through Clerk (OAuth) or presents their own API key; scopes `sets:read` and `sets:build` (an unscoped key is the owner's full access, and `/machine/token` refuses a scoped key). Every tool runs a public Convex function as that admin, so the role is never trusted to the MCP layer. Tools: `guide`, `sets_to_build`, `set_setup` (where a set stands in Set Up: the poll, no faster than every 10 seconds; `parallelSource` says when a set with no Base owes a parallel pick and lists the parallels it can be), `set_fetch` (the Fetch step; `retryFailed` = Retry all), `set_build` (Build it: fills each empty Total Cards with the offered count, optionally picks a parallel for a set with no Base, then queues the build, which the server runs with no one watching; a finished build is not pressed again: it answers `built: false` with a fixed sentence and leaves linking the remaining cards to the admin in the Build step), `set_build_job` (Retry or Skip a failed build row), `match_cards_questions`, `match_cards_preview` and `match_cards_confirm` (Match Cards on a build row `set_setup` lists as parked, NEO-942: questions lists what the dialog asks, each card and checklist row with a handle, the names and numbers on offer with the source that said each and the one the dialog preselects, and the actions that fit it, in pages of 100 up to 300; preview takes the dialog's own actions and says what Confirm would save, keep and drop without saving, refusing the whole list at the first action that is unknown, ambiguous, already settled or changes nothing; confirm commits them and returns at once, the row then shows `confirming` and turns built or failed in `set_setup` (one confirm runs per row: a second is refused while the first runs, and a confirm is refused while builds are paused, and while the browser's own Confirm holds the row); only the admin who pressed Build it can read or answer a row, and one call carries every choice, nothing is remembered between calls), `set_autolink` (the open pass), `set_questions` (the worklist; `limit` 0 = counts only), `set_answer_preview` and `set_answer` (Tidy Up answers, dry run first; `set_autolink` and `set_answer` also wake a build waiting on them), `player_search`, `team_search`, `league_list`; reads carry `readOnlyHint`, writes need `sets:build` and take the write budget (a write row's client may call mutations; a read row's cannot). 120 requests a minute (every verified request is metered, before any Clerk call) and 30 writes a minute, per user and per credential; usage goes to PostHog without inputs, and the name, outcome and timing of every tool call, a sample of credentialed 401 refusals (at most about one every 10 seconds; a 401 with no credential is not reported) and any `submit_feedback` report (a read tool for admins, Clerk's own) go to Clerk's MCP analytics through `@clerk/mcp-tools`, never what a tool read or wrote, and only where `MCP_CLERK_REPORTING` is `1` (off otherwise, `submit_feedback` included); strings from checklists and marketplaces lose control, format, private-use, variation-selector and filler characters (the answer path compares names with the same characters stripped); the guide in `mcp/guide.ts` is served as instructions. No browser or native screen; a client points at the server URL. Production serves nothing until `MCP_RESOURCE_URL` is set; Clerk keeps accepting a revoked API key for about 40 seconds. GET and DELETE without a valid credential get the same 401 challenge as POST, naming both scopes | `POST /mcp`, `/.well-known/oauth-protected-resource` (Convex site) | `mcp/auth`, `mcp/server`, `mcp/reporting`, `mcpReport`, `mcp/session`, `mcp/registry`, `mcp/limits`, `mcp/sanitize`, `mcp/guide`, `mcpAccess`, `lib/clerkMachine`, `lib/budgetMs`, `machineAuth`, `setsToBuild`, `tidyOpenPass`, `tidyWorklist`, `tidyAnswers`, `setUpStatus`, `setUpFetch`, `setUp`, `setUpTotals`, `parallelTypeSource`, `matchCards`, `lib/matchCards/*` | — | — | shipped | — | — |

## H. Admin: entities and operations

Two admin-only tabs (NEO-944): **Catalog** (`/catalog`) holds Sets to Build, the Set Builder and Set Up wizard, Players, Teams, Franchises, Leagues, Tags, Caption Words and Scans; **Admin** (`/admin`) holds Collector requests, Sync status and Pipeline runs. The old `/admin/<tool>` URLs of the Catalog tools forward to `/catalog/<tool>` on the web.

| Feature | What | Route(s) | Convex modules | Device | Client logic | Web | Mac | Win |
|---|---|---|---|---|---|---|---|---|
| Players | Search, edit (incl. short caption name for sticker captions), merge; MLB, NFL, NBA, NHL, NPB, college football and college basketball suggestions; Remove Sync Links; "Needs review" with a Sport chosen reads that sport's own sources and what the all-sports list shows for it (`listPending` `sportId`, NEO-907) | `/catalog/players` | `players`, `playerMerge`, `mlbSyncSuggestions`, `careerCoverage` | — | L16 | shipped | — | — |
| Teams | Edit; New Team dialog; team colours | `/catalog/teams` | `teams`, `teamColorSources` | — | — | shipped | — | — |
| Leagues | Edit leagues | `/catalog/leagues` | `leagues` | — | — | shipped | — | — |
| Franchises | Group a club's historical team rows | `/catalog/franchises` | `franchises` | — | — | shipped | — | — |
| Tags | Card-tag vocabulary: each tag has an optional chip (free text, up to 4 characters, duplicates allowed, with type-ahead of the chips in use) and an optional name, saved together with one Save; neither means left out of listings (Tidy Up's unknown-tag tile takes the same two fields); also the staff codes (HC, PC, MGR…) taken off the end of a name and stored in the card's attributes; Add tag; the starting tags apply until forgotten; TC (a card named after its team) and STAD (a stadium) are put on a card by the server rule `convex/features/autoCardChips.ts`, at birth and when a saved card's name, players or teams change (NEO-923), so clients only show the chips | `/catalog/tags` | `attributeTags` | FILE | L4 | shipped | — | — |
| Caption Words | Abbreviations and droppable words for sticker captions; add, edit, remove (a player's short caption name is edited on the player, under Players) | `/catalog/caption-words` | `captionWords` | — | — | shipped | — | — |
| Reference scans | The front scans NB matches one checklist's cards against, why each is trusted, and Stop using scans / Start using scans again; reached from See matching scans on the Set Builder's card list. No owner is shown | `/catalog/reference-scans?checklist=` | `matchReferences` | — | — | shipped | — | — |
| Pipeline runs | Every user's photo pipeline runs; abort | `/admin/pipeline-runs` | `placeholderPipeline` | — | — | shipped | — | — |
| Collector requests | Every open collector request in one list (Waiting), the card, set and photo requests (Card requests) and the sync reports, the last two with a Resolved switch (off) that lists their decided requests beneath; crew replies, approves, declines or closes; a pink count of open requests on the admin tab (`requests.crewOpenCounts`) | `/admin/card-requests`, crew desk | `collectionRequests`, `requests`, `crewDesk` | — | — | shipped | — | — |
| Sync status (all users) | Read-only view of every collector's sync | `/admin/sync-status` | `listingSync`, `adminUsers` | — | — | shipped | — | — |

## I. Public pages (web-only: native apps link to them)

These pages serve buyers and visitors who have no app. A native app's parity
duty is to create and copy their links (minted by the server, L10) and open
them like any other link, in the system's browser. They are never shown
inside the app (Jason, 2026-12-17).

- Public profile and shared pages: `/u/:username`, `/u/:username/binders/:path`, `/boxes/:path`, `/want-list`, `/up-for-trade`, `/for-sale` (`publicProfile`, `publicCollection`).
- Buyer show sale page: `/u/:username/sale`, with a camera QR scanner and pay sheet (`inPersonSales`).
- Sticker short link `/s/:token` (`inPersonSales`); buyer tracking `/track/:token` (`publicTracking`).
- Marketing and help: `/`, `/about`, `/privacy`, `/collection-tracking`, `/ai-card-identification`, `/managing-inventory`, `/shipping-labels`, `/print-shop`, `/easypost-setup`.

## Not for parity

- Prototypes and demos: `/collection/1`–`/5` (`app/collection/prototypes`), `/demo`, `/demo/collection`, `/demo/inventory`, `/demo/set-up`, `/binder-tracking` (demo redirect).
- Developer and test pages: `/design/primitives`, `/testing/*`.
- Legacy redirects: `/labels`, `/qr-code`, `/placeholders`, `/set-selector`, `/pipeline-runs`.

## Decisions (Jason, 2026-12-17)

- **Public pages (Group I):** links only. "open" means the system's browser,
  never inside the app.
- **CLI scanner** (`apps/scanner`): retired once both native apps scan.
- **Printing (L9):** the server makes each printable page as a true-size PDF;
  web, Mac and Windows all print that file.
- **Prize Pool** (`/profile/prizes`): web-only for now, not in parity.

## Native build order

0. **Server prerequisites (web PRs, before native code).** Move L3
   server-side; have the server mint public URLs (L10) from a fixed
   configured origin, never a client-supplied origin, and export shared
   limits (L11); move printing to server-made PDFs (L9), which carry buyer
   addresses (labels), so they are owner-checked and short-lived; server-side
   file parsing (L4) needs inflate and size caps; prove a Convex client and
   Clerk sign-in on each platform.
1. **Sign-in, shell, theme, profile defaults.** Every later area needs auth,
   the Convex client and the design tokens.
2. **Intake and scanner** (the primary goal). Brings a thin slice of C and D:
   list and create homes, the checklist set picker, common price. Then Add
   cards from photos, which uses the same run model and lanes (L7, L8).
3. **Collection and inventory core.** My Cards, Checklists, the binder and box
   desks, card drawer and photos, undo, share links. L6 is the big client
   model to move server-side.
4. **Selling.** Marketplace connections (OAuth hand-off), listing, Sync
   status, Sales, pick list, price stickers.
5. **Printing and shipping.** Print Shop tools, labels, postage.
6. **Dashboard and requests.**
7. **Admin entities and operations.**
8. **Set Builder, Set Up, Tidy Up last.** Most of the client-only logic lives
   here (L1, L2, L4, L5); each moves behind a Convex function first.

Parity is reached when every row above reads `shipped` in all three columns.
After that, every new feature ships on all three platforms.
