import { Link, useNavigate } from "react-router";
import { BrandMark } from "@/components/primitives/BrandMark";

export default function AboutPage() {
  const navigate = useNavigate();

  return (
    <>
      <header className="sticky top-0 z-10 bg-surface p-4 border-b-2 border-rule flex flex-row justify-between items-center">
        <button
          onClick={() => navigate(-1)}
          className="flex items-center gap-2 px-4 py-2 rounded-md hover:bg-hover focus-outline transition-colors"
        >
          <span className="text-xl">←</span>
          <span>Back</span>
        </button>
        <div className="flex items-center gap-2">
          <BrandMark />
          <span className="neon-header text-wordmark whitespace-nowrap max-sm:!text-xl">Neon Binder</span>
        </div>
        <div className="w-20" />
      </header>

      <main className="min-h-screen bg-surface p-8">
        <div className="max-w-4xl mx-auto">
          {/* Hero Section */}
          <div className="text-center py-12">
            <h1 className="text-5xl font-bold mb-4 text-neon-blue-text">
              About Neon Binder
            </h1>
          </div>

          {/* Content Section */}
          <div className="space-y-8">
            <section className="bg-gradient-to-br from-raised-deep/50 to-raised/50 rounded-2xl p-8 border border-rule-strong/50">
              <h2 className="text-2xl font-bold mb-4 text-neon-green-text">What is Neon Binder?</h2>
              <p className="text-lg text-ink-2 leading-relaxed">
                Neon Binder is a comprehensive sports card collection management platform available as both a website and mobile app. 
                For collectors, Neon Binder provides a free way to catalog and track your cards using verified manufacturer checklists 
                or by creating your own custom checklists. Cards can be added to your collection manually or identified automatically 
                using AI-powered image recognition—simply snap a photo and let the platform do the work.
              </p>
            </section>

            <section className="bg-gradient-to-br from-raised-deep/50 to-raised/50 rounded-2xl p-8 border border-rule-strong/50">
              <h2 className="text-2xl font-bold mb-4 text-neon-blue-text">For Sellers & Dealers</h2>
              <p className="text-lg text-ink-2 leading-relaxed">
                Neon Binder&apos;s paid tier transforms your collection into a cross-platform inventory management system. Sync your 
                inventory to multiple marketplaces including eBay, BuySportsCards.com, SportLots.com, and MySlabs.com, all from one 
                central location. When you list a card, Neon Binder automatically updates inventory across all connected platforms. 
                When a sale occurs, the platform watches for it and adjusts your inventory accordingly, eliminating the risk of overselling. 
                Pull Reports streamline your shipping process, while built-in financial tracking helps you monitor sales performance.
              </p>
            </section>

            <section className="bg-gradient-to-br from-raised-deep/50 to-raised/50 rounded-2xl p-8 border border-rule-strong/50">
              <h2 className="text-2xl font-bold mb-4 text-neon-purple-text">In-Person Sales & Card Shows</h2>
              <p className="text-lg text-ink-2 leading-relaxed">
                Neon Binder also supports in-person sales at card shows and events through QR code generation. Sellers can print QR codes 
                for inventory tracking—when scanned, cards are marked as sold and inventory updates automatically. Buyers can also scan 
                public-facing QR codes to access payment links for Venmo, PayPal, and other services, making transactions quick and seamless.
              </p>
            </section>

            <section className="bg-gradient-to-br from-raised-deep/50 to-raised/50 rounded-2xl p-8 border border-rule-strong/50">
              <h2 className="text-2xl font-bold mb-4 text-neon-pink-text">Secure Integrations</h2>
              <p className="text-lg text-ink-2 leading-relaxed">
                To enable marketplace integrations, users authorize Neon Binder to connect with their accounts through secure authentication 
                tokens. In cases where platforms don&apos;t provide API access (such as SportLots), users sign in through Neon Binder. We use
                those credentials once to establish a session and never store the password.
              </p>
            </section>

            {/* NEO-771 (D14) — nflverse shares its data under CC BY 4.0, which
                asks for credit, a link to the licence and a word on changes. */}
            <section className="bg-gradient-to-br from-raised-deep/50 to-raised/50 rounded-2xl p-8 border border-rule-strong/50">
              <h2 className="text-2xl font-bold mb-4 text-neon-blue-text">Where Our Player Data Comes From</h2>
              <p className="text-lg text-ink-2 leading-relaxed">
                Some of our football player and coach details, like birth dates, teams and seasons, come from{" "}
                <a
                  href="https://github.com/nflverse/nflverse-data"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  nflverse
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
                , shared under the{" "}
                <a
                  href="https://creativecommons.org/licenses/by/4.0/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  Creative Commons Attribution 4.0 license
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
                . We check what comes in and shape it to fit Neon Binder, so our records can differ from theirs.
              </p>
              {/* NEO-834 — hoopR and wehoop share their NBA and WNBA data under
                  CC BY 4.0 (copyright "hoopR.nba authors" and "wehoop.wnba
                  authors"). Same three asks as above: credit, a licence link and
                  a word on changes. NEO-835 — the college basketball sync reads
                  the same two projects' men's and women's college files, so
                  "basketball player details" already covers it. The ESPN pages
                  the coach pass reads get no credit line. */}
              <p className="text-lg text-ink-2 leading-relaxed mt-4">
                Some of our basketball player details, like teams and seasons, come from{" "}
                <a
                  href="https://github.com/sportsdataverse/hoopR-nba-data"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  hoopR
                  <span className="sr-only"> (opens in new tab)</span>
                </a>{" "}
                and{" "}
                <a
                  href="https://github.com/sportsdataverse/wehoop-wnba-data"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  wehoop
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
                , shared under{" "}
                <a
                  href="https://creativecommons.org/licenses/by/4.0/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  CC BY 4.0
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
                . We adjust what comes in to fit Neon Binder, so our records can differ from theirs.
              </p>
              {/* NEO-907 — fastRhockey shares its NHL roster file under CC BY 4.0
                  (sportsdataverse). Same three asks: credit, a licence link and
                  a word on changes. It credits only what the file gives: who
                  played for each team. The NHL's own data (birth dates, draft
                  picks, head coaches) gets no credit line, like the ESPN pages
                  above. */}
              <p className="text-lg text-ink-2 leading-relaxed mt-4">
                Some of our hockey player details, like teams and seasons, come from{" "}
                <a
                  href="https://github.com/sportsdataverse/fastRhockey-nhl-data"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  fastRhockey
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
                , shared under{" "}
                <a
                  href="https://creativecommons.org/licenses/by/4.0/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  CC BY 4.0
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
                . We adjust what comes in to fit Neon Binder, so our records can differ from theirs.
              </p>
              {/* NEO-772 — the college football sync reads CollegeFootballData.com. */}
              <p className="text-lg text-ink-2 leading-relaxed mt-4">
                Data provided by{" "}
                <a
                  href="https://collegefootballdata.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
                >
                  CollegeFootballData.com
                  <span className="sr-only"> (opens in new tab)</span>
                </a>
                .
              </p>
            </section>
          </div>

          {/* CTA Section */}
          <div className="text-center py-16 border-t border-rule mt-12">
            <p className="text-lg text-ink-3 mb-8 max-w-2xl mx-auto">
              Ready to revolutionize how you manage your card collection? Join collectors and sellers across the country who trust Neon Binder.
            </p>
            <p className="text-ink-3">
              Curious what we keep and why? Read our{" "}
              <Link
                to="/privacy"
                className="text-neon-blue-text underline underline-offset-2 hover:text-neon-teal-text focus-outline rounded-sm"
              >
                Privacy Policy
              </Link>
              .
            </p>
          </div>
        </div>
        {/* Scroll headroom (NEO-260) — 208px of empty space so the CTA above
            is not pinned to the bottom edge of the viewport when the document
            bottoms out. Same value as the signed-in shell; the arithmetic
            behind it is in src/layouts/binder-layout.tsx. Keep them in step,
            and do not express it in vh. */}
        <div aria-hidden="true" className="h-[208px]" />
      </main>
    </>
  );
}
