import "./sentry";
// Radix Themes' stylesheet is imported inside globals.css, in its own cascade
// layer under Tailwind's utilities. Never import it here: unlayered, it
// outranks every Tailwind class on a Radix element.
import "@/app/globals.css";

import { lazy, StrictMode, useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router";
import { ClerkProvider } from "@clerk/clerk-react";
import { Theme } from "@radix-ui/themes";
import { PostHogProvider } from "@/components/modules/PostHogProvider";
import { clerkAppearance } from "@/components/modules/clerk-appearance";
import { ThemeProvider, useTheme } from "@/src/theme/ThemeProvider";
import ConvexClientProvider from "@/components/modules/ConvexClientProvider";
import { ProfileThemeSync } from "@/src/theme/ProfileThemeSync";
import { HeldIntakeOwner } from "@/app/collection/final/intake/HeldIntakeOwner";
import { PreviewOwner } from "@/components/modules/CardPhotoViewer/PreviewOwner";
import SignUpReporter from "@/components/modules/SignUpReporter";
import * as Sentry from "@sentry/react";

import ProtectedLayout from "@/src/layouts/ProtectedLayout";
import BinderLayout from "@/src/layouts/binder-layout";
import AdminLayout from "@/src/layouts/AdminLayout";
import AdminSectionLayout, { CatalogSectionLayout } from "@/src/layouts/admin-section-layout";
import ProfileLayout from "@/src/layouts/profile-layout";
import EbayReturnLanding from "@/app/profile/ebay/page";
import PrintLayout from "@/src/layouts/print-layout";

import { ForceDark } from "@/components/primitives/ForceDark";
import {
  Deferred,
  PrefetchBinderTabs,
  loadAdminHub,
  loadCatalogHub,
  loadCollection,
  loadDashboard,
  loadInventory,
  loadAddCards,
  loadPrintHub,
  loadProfilePublic,
} from "@/src/routes/lazy-routes";
import { APP_BOUNDARY_OPTIONS } from "@/src/routes/chunk-reload";
import { catalogRedirectRoutes } from "@/src/routes/catalog-redirects";

// Pages. Only Home (the landing page, and the first paint for most visitors)
// ships in the entry bundle; every other page is its own chunk, fetched when
// its route first renders (ui-audit 2026-10). Before this the entry carried
// all ~45 pages, the /testing harness and the admin set builder included, to
// every visitor of the landing page.
import Home from "@/app/page";
const About = lazy(() => import("@/app/about/page"));
const Privacy = lazy(() => import("@/app/privacy/page"));
const CollectionTracking = lazy(() => import("@/app/collection-tracking/page"));
const AiCardIdentification = lazy(() => import("@/app/ai-card-identification/page"));
const ManagingInventory = lazy(() => import("@/app/managing-inventory/page"));
const ShippingLabelsMarketing = lazy(() => import("@/app/shipping-labels/page"));
const PrintShopMarketing = lazy(() => import("@/app/print-shop/page"));
const EasypostSetup = lazy(() => import("@/app/easypost-setup/page"));
const SignInPage = lazy(() => import("@/app/signin/[[...sign-in]]/page"));
const SignUpPage = lazy(() => import("@/app/sign-up/[[...sign-up]]/page"));
const PublicProfile = lazy(() => import("@/app/u/[username]/page"));
const SalePage = lazy(() => import("@/app/u/[username]/sale/page"));
// NEO-360 — the public share pages, one module for all four.
const publicCollection = () => import("@/app/u/[username]/collection/PublicCollectionPage");
const PublicBinder = lazy(() => publicCollection().then((m) => ({ default: m.PublicBinderPage })));
const PublicBox = lazy(() => publicCollection().then((m) => ({ default: m.PublicBoxPage })));
const PublicWantList = lazy(() => publicCollection().then((m) => ({ default: m.PublicWantListPage })));
const PublicTrade = lazy(() => publicCollection().then((m) => ({ default: m.PublicTradePage })));
const PublicForSale = lazy(() => publicCollection().then((m) => ({ default: m.PublicForSalePage })));
// NEO-764 — the buyer's scan page, logged out.
const BuyerScanPage = lazy(() => import("@/app/track/[token]/page"));
const StickerLinkPage = lazy(() => import("@/app/s/[token]/page"));
const TestSignIn = lazy(() => import("@/app/testing/sign-in/page"));
const TestReset = lazy(() => import("@/app/testing/reset/page"));
const TestSeedCredentials = lazy(() => import("@/app/testing/seed-credentials/page"));
const TestNeedsReauth = lazy(() => import("@/app/testing/needs-reauth/page"));
const TestKilledDrain = lazy(() => import("@/app/testing/killed-drain/page"));
const TestBackdateDashboardVisit = lazy(() => import("@/app/testing/backdate-dashboard-visit/page"));
const TestSeedDashboard = lazy(() => import("@/app/testing/seed-dashboard/page"));
const TestSeedPlaceholderRun = lazy(() => import("@/app/testing/seed-placeholder-run/page"));
const TestFailPlaceholderEntry = lazy(() => import("@/app/testing/fail-placeholder-entry/page"));
const TestSeedPickOrder = lazy(() => import("@/app/testing/seed-pick-order/page"));
const TestSeedBoxLines = lazy(() => import("@/app/testing/seed-box-lines/page"));
const TestBscFake = lazy(() => import("@/app/testing/bsc-fake/page"));
const TestEbayFake = lazy(() => import("@/app/testing/ebay-fake/page"));
const TestMyslabsFake = lazy(() => import("@/app/testing/myslabs-fake/page"));
const TestSeedMlbSuggestion = lazy(() => import("@/app/testing/seed-mlb-suggestion/page"));
const TestSeedMlbFields = lazy(() => import("@/app/testing/seed-mlb-fields/page"));
const TestSeedFootballSuggestion = lazy(() => import("@/app/testing/seed-football-suggestion/page"));
const TestSeedFootballStintLabel = lazy(() => import("@/app/testing/seed-football-stint-label/page"));
const TestSeedFootballLinks = lazy(() => import("@/app/testing/seed-football-links/page"));
const TestSeedBasketballSuggestion = lazy(() => import("@/app/testing/seed-basketball-suggestion/page"));
const TestSeedHockeySuggestion = lazy(() => import("@/app/testing/seed-hockey-suggestion/page"));
const TestSeedSoccerSuggestion = lazy(() => import("@/app/testing/seed-soccer-suggestion/page"));
const TestStoreIntakeRecording = lazy(() => import("@/app/testing/store-intake-recording/page"));
const TestClearStockPhotoConsent = lazy(() => import("@/app/testing/clear-stock-photo-consent/page"));
const TestFakeEbayAuthorize = lazy(() => import("@/app/testing/fake-ebay/authorize/page"));
const Dashboard = lazy(loadDashboard);
const ProfilePublic = lazy(loadProfilePublic);
const ProfileCredentials = lazy(() => import("@/app/profile/credentials/page"));
const ProfileShipping = lazy(() => import("@/app/profile/shipping/page"));
const ProfilePostage = lazy(() => import("@/app/profile/postage/page"));
const ProfilePrizes = lazy(() => import("@/app/profile/prizes/page"));
const ProfileApiKeys = lazy(() => import("@/app/profile/api-keys/page"));
const ProfileSettings = lazy(() => import("@/app/profile/settings/page"));
const AdminHub = lazy(loadAdminHub);
const CatalogHub = lazy(loadCatalogHub);
const AdminSetBuilder = lazy(() => import("@/app/admin/set-builder/page"));
const AdminSetsToBuild = lazy(() => import("@/app/admin/sets-to-build/page"));
const AdminPlayers = lazy(() => import("@/app/admin/players/page"));
const AdminTeams = lazy(() => import("@/app/admin/teams/page"));
const AdminLeagues = lazy(() => import("@/app/admin/leagues/page"));
const AdminTags = lazy(() => import("@/app/admin/tags/page"));
const AdminCaptionWords = lazy(() => import("@/app/admin/caption-words/page"));
const AdminReferenceScans = lazy(() => import("@/app/admin/reference-scans/page"));
const AdminFranchises = lazy(() => import("@/app/admin/franchises/page"));
const AdminCardRequests = lazy(() => import("@/app/admin/card-requests/page"));
const AdminSyncStatus = lazy(() => import("@/app/admin/sync-status/page"));
const AdminBuildWithAi = lazy(() => import("@/app/admin/build-with-ai/page"));
const PipelineRuns = lazy(() => import("@/app/pipeline-runs/page"));
const DesignPrimitives = lazy(() => import("@/app/design/primitives/page"));
const PrintHub = lazy(loadPrintHub);
const PrintLabelHistory = lazy(() => import("@/app/print/labels/page"));
const PrintPlaceholders = lazy(() => import("@/app/print/placeholders/page"));
const PrintQrCode = lazy(() => import("@/app/print/qr/page"));
const PrintShipping = lazy(() => import("@/app/print/shipping/page"));
const PrintBlackoutLabel = lazy(() => import("@/app/print/shipping/blackout/page"));
const PrintSpineLabel = lazy(() => import("@/app/print/spine-label/page"));
const Inventory = lazy(loadInventory);
const AddCards = lazy(loadAddCards);
// NEO-720 — the collector's requests to the crew and the crew's replies.
const Requests = lazy(() => import("@/app/requests/page"));

// NEO-350 — the collection demo and its five reference prototypes are
// lazy-loaded: ~300 fake cards, their art and their CSS stay out of the main
// bundle until someone opens one. The demo lazy-loads its collection pages the same way
const Collection = lazy(loadCollection);
const CollectionPrototype1 = lazy(() => import("@/app/collection/prototypes/p1/page"));
const CollectionPrototype2 = lazy(() => import("@/app/collection/prototypes/p2/page"));
const CollectionPrototype3 = lazy(() => import("@/app/collection/prototypes/p3/page"));
const CollectionPrototype4 = lazy(() => import("@/app/collection/prototypes/p4/page"));
const CollectionPrototype5 = lazy(() => import("@/app/collection/prototypes/p5/page"));
// NEO-464 — the dashboard demo: the signed-in shell on fake data, logged out.
const DashboardDemo = lazy(() => import("@/app/dashboard/demo/DashboardDemoLayout"));
const DashboardDemoPage = lazy(() => import("@/app/dashboard/demo/DashboardDemoPage"));
const DashboardDemoCollection = lazy(() => import("@/app/dashboard/demo/CollectionDemoRoute"));
// NEO-681 — the Set Up wizard prototype: hard-coded, logged out, no Convex.
const SetUpDemo = lazy(() => import("@/app/admin/set-builder/set-up-demo/page"));
// NEO-681 — the real Set Up wizard: a sub-page of the Set Builder, inside the Catalog section.
const SetUp = lazy(() => import("@/app/admin/set-builder/set-up/page"));

const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

/**
 * The old /placeholders stopgap URL, forwarded to the real tool.
 *
 * Carries the QUERY STRING across, which a bare `<Navigate to="/print/placeholders">`
 * silently drops. `?jobId=…` is the whole point of the link: it is how a
 * bookmarked, reloaded or pasted run is reopened, whether it is still going or
 * already finished. Dropping it lands the user on an empty page with their run
 * apparently gone.
 */
function LegacyPlaceholders() {
  const { search } = useLocation();
  return <Navigate to={`/print/placeholders${search}`} replace />;
}

/**
 * The old /set-selector URL, forwarded to the set builder WITH its query
 * string. NEO-224 put the builder's drill in the URL (`?sport=…&year=…`), so
 * an old bookmark or a flow that still navigates to /set-selector would lose
 * the spot it names to a bare `<Navigate>`. Same shape as LegacyPlaceholders.
 */
function LegacySetSelector() {
  const { search } = useLocation();
  return <Navigate to={`/catalog/set-builder${search}`} replace />;
}

/**
 * The old /binder-tracking demo URL (bookmarks, old links), forwarded to the demo
 * app. The old demo put its side in the query (`?demo=on&side=inventory`), so that
 * one lands on /demo/inventory, not on a bare `<Navigate to="/demo">` that drops it.
 * Anything else lands on /demo. The rest of the query (`tab=pick`, `sorder=...`)
 * goes along, so an old deep link still opens its tab. Replaces the entry, so Back
 * leaves the demo.
 */
function LegacyBinderTracking() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const inventory = params.get("side") === "inventory";
  params.delete("demo");
  params.delete("side");
  const rest = params.toString();
  return <Navigate to={`${inventory ? "/demo/inventory" : "/demo"}${rest ? `?${rest}` : ""}`} replace />;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

const SentryErrorBoundary = Sentry.withErrorBoundary(
  function AppContent() {
    return (
      <BrowserRouter>
        <ScrollToTop />
        <Routes>
          {/* Public routes */}
          <Route path="/" element={<Home />} />
          <Route path="/about" element={<Deferred><About /></Deferred>} />
          <Route path="/privacy" element={<Deferred><Privacy /></Deferred>} />
          <Route
            path="/ai-card-identification"
            element={<Deferred><AiCardIdentification /></Deferred>}
          />
          <Route path="/managing-inventory" element={<Deferred><ManagingInventory /></Deferred>} />
          <Route
            path="/shipping-labels"
            element={<Deferred><ShippingLabelsMarketing /></Deferred>}
          />
          <Route path="/print-shop" element={<Deferred><PrintShopMarketing /></Deferred>} />
          {/* NEO-464 — the dashboard demo, logged out on fake data, as one app:
              the signed-in shell with its own tabs (Dashboard, Collection,
              Inventory, Sign up, Back to the tour). */}
          {/* NEO-681 — the Set Up wizard prototype, outside the demo's tab shell
              (its own header and theme switch). The static path outranks /demo. */}
          <Route path="/demo/set-up" element={<Deferred fullPage><SetUpDemo /></Deferred>} />
          <Route path="/demo" element={<Deferred fullPage><DashboardDemo /></Deferred>}>
            <Route index element={<Deferred><DashboardDemoPage /></Deferred>} />
            <Route path="collection" element={<Deferred><DashboardDemoCollection side="collection" /></Deferred>} />
            <Route path="inventory" element={<Deferred><DashboardDemoCollection side="inventory" /></Deferred>} />
          </Route>
          <Route path="/collection-tracking" element={<Deferred><CollectionTracking /></Deferred>} />
          {/* NEO-464 — the old demo URL: bookmarks and links still land on the demo, `side=inventory` on its Inventory. */}
          <Route path="/binder-tracking" element={<LegacyBinderTracking />} />
          <Route path="/easypost-setup" element={<Deferred><EasypostSetup /></Deferred>} />
          <Route path="/signin/*" element={<Deferred><SignInPage /></Deferred>} />
          <Route path="/sign-up/*" element={<Deferred><SignUpPage /></Deferred>} />
          <Route path="/u/:username/sale" element={<Deferred><SalePage /></Deferred>} />
          {/* Dark from the first paint, the wait for its chunk included. */}
          <Route path="/u/:username/binders/:path" element={<ForceDark><Deferred fullPage><PublicBinder /></Deferred></ForceDark>} />
          {/* NEO-804 — a box its owner switched public. Dark from the first paint, like the binder. */}
          <Route path="/u/:username/boxes/:path" element={<ForceDark><Deferred fullPage><PublicBox /></Deferred></ForceDark>} />
          <Route path="/u/:username/want-list" element={<Deferred><PublicWantList /></Deferred>} />
          {/* NEO-829 — Up for Trade is a binder now, so dark from the first paint like the other binders. */}
          <Route path="/u/:username/up-for-trade" element={<ForceDark><Deferred><PublicTrade /></Deferred></ForceDark>} />
          <Route path="/u/:username/for-sale" element={<Deferred><PublicForSale /></Deferred>} />
          {/* NEO-829 — dark from the first paint: an open binder's light rules and the card overlay read <html data-theme>. */}
          <Route path="/u/:username" element={<ForceDark><Deferred><PublicProfile /></Deferred></ForceDark>} />
          {/* NEO-831 — a price sticker's short link: the token is case-sensitive; it replaces itself with the seller's sale page. */}
          <Route path="/s/:token" caseSensitive element={<ForceDark><Deferred><StickerLinkPage /></Deferred></ForceDark>} />
          {/* NEO-764 — a label's private scan link. Dark from the first paint, like the public binder. */}
          <Route path="/track/:token" caseSensitive element={<ForceDark><Deferred><BuyerScanPage /></Deferred></ForceDark>} />
          <Route path="/testing/sign-in" element={<Deferred><TestSignIn /></Deferred>} />
          <Route path="/testing/reset" element={<Deferred><TestReset /></Deferred>} />
          <Route
            path="/testing/seed-credentials"
            element={<Deferred><TestSeedCredentials /></Deferred>}
          />
          <Route path="/testing/needs-reauth" element={<Deferred><TestNeedsReauth /></Deferred>} />
          <Route path="/testing/killed-drain" element={<Deferred><TestKilledDrain /></Deferred>} />
          <Route
            path="/testing/backdate-dashboard-visit"
            element={<Deferred><TestBackdateDashboardVisit /></Deferred>}
          />
          <Route path="/testing/seed-dashboard" element={<Deferred><TestSeedDashboard /></Deferred>} />
          <Route
            path="/testing/seed-placeholder-run"
            element={<Deferred><TestSeedPlaceholderRun /></Deferred>}
          />
          {/* NEO-481: fails one of the caller's real uploaded scans, for the hand-crop rescue spec. */}
          <Route
            path="/testing/fail-placeholder-entry"
            element={<Deferred><TestFailPlaceholderEntry /></Deferred>}
          />
          <Route path="/testing/seed-pick-order" element={<Deferred><TestSeedPickOrder /></Deferred>} />
          {/* NEO-815: fills one of the caller's boxes with many lines, and empties it again, for the whole-box specs. */}
          <Route path="/testing/seed-box-lines" element={<Deferred><TestSeedBoxLines /></Deferred>} />
          {/* NEO-552: sets and clears the caller's fake BuySportsCards faults, orders and the BSC call gate. */}
          <Route path="/testing/bsc-fake" element={<Deferred><TestBscFake /></Deferred>} />
          {/* NEO-555: sets up the caller's fake eBay seller and orders, and runs their sales poll now. */}
          <Route path="/testing/ebay-fake" element={<Deferred><TestEbayFake /></Deferred>} />
          {/* NEO-749: connects the caller's fake MySlabs seller, lists its slabs, marks one sold and runs their sales poll now. */}
          <Route path="/testing/myslabs-fake" element={<Deferred><TestMyslabsFake /></Deferred>} />
          {/* NEO-677: plants one MLB sync suggestion on a player or team the spec made. */}
          <Route path="/testing/seed-mlb-suggestion" element={<Deferred><TestSeedMlbSuggestion /></Deferred>} />
          <Route path="/testing/seed-mlb-fields" element={<Deferred><TestSeedMlbFields /></Deferred>} />
          {/* NEO-771: the football twins — an nflverse suggestion, the head-coach label, fixture source links. */}
          <Route path="/testing/seed-football-suggestion" element={<Deferred><TestSeedFootballSuggestion /></Deferred>} />
          <Route path="/testing/seed-football-stint-label" element={<Deferred><TestSeedFootballStintLabel /></Deferred>} />
          <Route path="/testing/seed-football-links" element={<Deferred><TestSeedFootballLinks /></Deferred>} />
          <Route path="/testing/seed-basketball-suggestion" element={<Deferred><TestSeedBasketballSuggestion /></Deferred>} />
          <Route path="/testing/seed-hockey-suggestion" element={<Deferred><TestSeedHockeySuggestion /></Deferred>} />
          <Route path="/testing/seed-soccer-suggestion" element={<Deferred><TestSeedSoccerSuggestion /></Deferred>} />
          {/* NEO-939: stores one scanned pair's recorded model answers and prints the file prefix to upload it under. */}
          <Route path="/testing/store-intake-recording" element={<Deferred><TestStoreIntakeRecording /></Deferred>} />
          {/* NEO-976: forgets the caller's answer to the stock photo question, for the spec that drives it. */}
          <Route
            path="/testing/clear-stock-photo-consent"
            element={<Deferred><TestClearStockPhotoConsent /></Deferred>}
          />
          {/* NEO-555: the fake eBay's consent screen; Connect lands here on a deployment wired to the fake. */}
          <Route path="/testing/fake-ebay/authorize" element={<Deferred><TestFakeEbayAuthorize /></Deferred>} />

          {/* Protected routes — wrapped in binder shell */}
          <Route element={<ProtectedLayout />}>
            <Route
              element={
                <>
                  <PrefetchBinderTabs />
                  <BinderLayout />
                </>
              }
            >
              <Route path="/dashboard" element={<Deferred><Dashboard /></Deferred>} />
              {/* NEO-350 — the collection demo: a permanent, hard-coded
                  marketing demo (never Convex), the same page the Collection tab
                  shows at /demo/collection. Not the future real
                  collection. */}
              <Route path="/collection" element={<Deferred><Collection /></Deferred>} />
              {/* NEO-350 — the five collection prototypes the demo was built
                  from, kept signed-in only as a reference. Hard-coded data
                  (no Convex). Under /collection so the Collection tab stays
                  lit (NavLink matches the prefix). */}
              <Route path="/collection/1" element={<Deferred><CollectionPrototype1 /></Deferred>} />
              <Route path="/collection/2" element={<Deferred><CollectionPrototype2 /></Deferred>} />
              <Route path="/collection/3" element={<Deferred><CollectionPrototype3 /></Deferred>} />
              <Route path="/collection/4" element={<Deferred><CollectionPrototype4 /></Deferred>} />
              <Route path="/collection/5" element={<Deferred><CollectionPrototype5 /></Deferred>} />
              <Route path="/inventory" element={<Deferred><Inventory /></Deferred>} />
              {/* NEO-931 — Add cards from photos, into any binder or box. */}
              <Route path="/add-cards" element={<Deferred><AddCards /></Deferred>} />
              {/* NEO-720 — its own binder tab; ?request=<id> opens one thread. */}
              <Route path="/requests" element={<Deferred><Requests /></Deferred>} />
              {/* /placeholders was the NEO-170 stopgap intake. NEO-152 replaced
                  it with the real thing at /print/placeholders, so the old path
                  redirects rather than 404s: it was never in the nav, but it is
                  in browser histories and in the /testing entry point the E2E
                  suite uses. `replace` so Back does not bounce off it. */}
              <Route path="/placeholders" element={<LegacyPlaceholders />} />
              {/* One route per profile section (NEO-128). Bare /profile keeps
                  working — every existing link and redirect lands on the index
                  and is forwarded to Public Profile. */}
              <Route path="/profile" element={<ProfileLayout />}>
                <Route index element={<Navigate to="/profile/public" replace />} />
                <Route path="public" element={<Deferred><ProfilePublic /></Deferred>} />
                <Route path="credentials" element={<Deferred><ProfileCredentials /></Deferred>} />
                {/* NEO-415 — eBay's consent screen returns here with
                    ?code=&state= (NEO-422's return pages forward to it). Not a
                    section: it forwards to Credentials with eBay picked, the
                    return riding in location state. Eager, so the trip home
                    costs no extra chunk before the panel's. */}
                <Route path="ebay" element={<EbayReturnLanding />} />
                <Route path="shipping" element={<Deferred><ProfileShipping /></Deferred>} />
                <Route path="postage" element={<Deferred><ProfilePostage /></Deferred>} />
                <Route path="prizes" element={<Deferred><ProfilePrizes /></Deferred>} />
                {/* NEO-172 — self-service Clerk API keys. Protected by the
                    same ProtectedLayout gate as the rest of /profile. */}
                <Route path="api-keys" element={<Deferred><ProfileApiKeys /></Deferred>} />
                {/* NEO-356 — Appearance (theme), the collector's app preferences. */}
                <Route path="settings" element={<Deferred><ProfileSettings /></Deferred>} />
              </Route>
              {/* Print Shop (NEO-145) — the print tools under one section.
                  Bare /print lists them; each tool is its own sub-route. */}
              <Route path="/print" element={<PrintLayout />}>
                <Route index element={<Deferred><PrintHub /></Deferred>} />
                <Route path="shipping" element={<Deferred><PrintShipping /></Deferred>} />
                {/* NEO-349 — a solid black 4x6 label to cover the old label on a
                    reused mailer. Nested under shipping in the URL because it
                    goes on the same roll; a sibling route, not a child, so it
                    renders in PrintLayout's Outlet like every other tool. */}
                <Route path="shipping/blackout" element={<Deferred><PrintBlackoutLabel /></Deferred>} />
                {/* NEO-213 — reprint a label already bought on /print/shipping.
                    Note the legacy top-level /labels below is the SHIPPING
                    redirect and predates this route; they are different pages
                    and the redirect deliberately stays where it points. */}
                <Route path="labels" element={<Deferred><PrintLabelHistory /></Deferred>} />
                <Route path="qr" element={<Deferred><PrintQrCode /></Deferred>} />
                <Route path="placeholders" element={<Deferred><PrintPlaceholders /></Deferred>} />
                <Route path="spine-label" element={<Deferred><PrintSpineLabel /></Deferred>} />
              </Route>
              {/* The old top-level routes. They are linked from outside the app
                  and sit in people's bookmarks, so they stay forever as
                  redirects rather than 404ing. */}
              <Route
                path="/labels"
                element={<Navigate to="/print/shipping" replace />}
              />
              <Route
                path="/qr-code"
                element={<Navigate to="/print/qr" replace />}
              />
              <Route path="/design/primitives" element={<Deferred><DesignPrimitives /></Deferred>} />
              {/* Admin-only routes — redirected to /dashboard for non-admins.
                  AdminLayout is the AUTHORIZATION gate; the section layouts
                  inside it are the visual shells with the sub-tabs (NEO-155):
                  Catalog builds the card catalogue (NEO-944), Admin runs the
                  operations tools. */}
              <Route element={<AdminLayout />}>
                <Route path="/catalog" element={<CatalogSectionLayout />}>
                  <Route index element={<Deferred><CatalogHub /></Deferred>} />
                  <Route path="set-builder" element={<Deferred><AdminSetBuilder /></Deferred>} />
                  {/* NEO-681 — the Set Up wizard, a sub-page of the Set Builder: it
                      renders in the app's header and nav, under the Catalog tabs with
                      Set Builder lit (the tab matches by prefix). */}
                  <Route path="set-builder/set-up" element={<Deferred><SetUp /></Deferred>} />
                  {/* NEO-780 — this year's sets that still need building. */}
                  <Route path="sets-to-build" element={<Deferred><AdminSetsToBuild /></Deferred>} />
                  <Route path="players" element={<Deferred><AdminPlayers /></Deferred>} />
                  <Route path="teams" element={<Deferred><AdminTeams /></Deferred>} />
                  {/* NEO-240 — leagues got a table in NEO-156 and no screen
                      until now; every row a mid-import find-or-create wrote
                      stayed exactly as that caller left it. */}
                  <Route path="leagues" element={<Deferred><AdminLeagues /></Deferred>} />
                  {/* NEO-743 — the card-tag vocabulary Tidy Up builds. */}
                  <Route path="tags" element={<Deferred><AdminTags /></Deferred>} />
                  {/* NEO-856 — the words sticker captions are shortened with. */}
                  <Route path="caption-words" element={<Deferred><AdminCaptionWords /></Deferred>} />
                  {/* NEO-939 — one checklist's reference scans (`?checklist=`). */}
                  <Route path="reference-scans" element={<Deferred><AdminReferenceScans /></Deferred>} />
                  {/* NEO-254 — franchises. Teams are one row per historical
                      name; this is where an operator says which of those rows
                      are one continuous club. */}
                  <Route path="franchises" element={<Deferred><AdminFranchises /></Deferred>} />
                </Route>
                <Route path="/admin" element={<AdminSectionLayout />}>
                  <Route index element={<Deferred><AdminHub /></Deferred>} />
                  {/* NEO-361 — collectors' card and set requests. The
                      functions behind it are requireAdmin server-side. */}
                  <Route path="card-requests" element={<Deferred><AdminCardRequests /></Deferred>} />
                  {/* NEO-370 — every collector's marketplace sync, read-only.
                      The functions behind it are requireAdmin server-side. */}
                  <Route path="sync-status" element={<Deferred><AdminSyncStatus /></Deferred>} />
                  {/* NEO-170 — operator view of every user's placeholder
                      pipeline runs, with the abort lever. The queries behind
                      it are requireAdmin server-side. Landed top-level while
                      this section didn't exist yet; its own header comment
                      planned this exact move. */}
                  <Route path="pipeline-runs" element={<Deferred><PipelineRuns /></Deferred>} />
                  {/* NEO-972 — connecting Claude or ChatGPT to build sets. The
                      address it shows is requireAdmin server-side. */}
                  <Route path="build-with-ai" element={<Deferred><AdminBuildWithAi /></Deferred>} />
                </Route>
                {/* The old top-level routes. Kept forever rather than 404ing:
                    /set-selector is bookmarked, and most E2E specs navigate
                    here by URL (signIn("/set-selector") →
                    /testing/sign-in?redirect=/set-selector) instead of
                    tapping the nav tab — this redirect is what keeps them
                    green across the rename. /pipeline-runs gets the
                    same treatment for the NEO-170 era. */}
                <Route path="/set-selector" element={<LegacySetSelector />} />
                {/* NEO-944 — the catalogue tools' old /admin URLs. */}
                {catalogRedirectRoutes}
                <Route
                  path="/pipeline-runs"
                  element={<Navigate to="/admin/pipeline-runs" replace />}
                />
              </Route>
            </Route>
          </Route>
        </Routes>
      </BrowserRouter>
    );
  },
  APP_BOUNDARY_OPTIONS,
);

/**
 * NEO-356 — everything that paints takes the mode from ThemeProvider: Clerk's
 * widgets through `appearance`, Radix through `<Theme appearance>`, and the
 * page through `<html data-theme>` (the provider writes that itself).
 */
function ThemedApp() {
  const { mode } = useTheme();
  const appearance = useMemo(() => clerkAppearance(mode), [mode]);
  return (
    <ClerkProvider publishableKey={clerkPubKey} appearance={appearance}>
      <Theme
        accentColor="green"
        grayColor="sage"
        radius="large"
        appearance={mode}
      >
        <PostHogProvider>
          <ConvexClientProvider>
            <HeldIntakeOwner />
            <PreviewOwner />
            <ProfileThemeSync />
            <SignUpReporter />
            <SentryErrorBoundary />
          </ConvexClientProvider>
        </PostHogProvider>
      </Theme>
    </ClerkProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <ThemedApp />
    </ThemeProvider>
  </StrictMode>,
);
