import { useId, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import CopyButton from "@/components/modules/CopyButton";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";

/**
 * /admin/build-with-ai — NEO-972. Where an admin who isn't a developer learns
 * that Claude or ChatGPT can build sets in NeonBinder, and connects one: the
 * address to paste, the steps for each app and a prompt that proves it worked.
 *
 * The address comes from the server, which gives it to admins only. It is
 * never written here: this file ships to every visitor and sits in a public
 * repo.
 *
 * The button and field names in the steps are the vendors' own words, checked
 * on 2026-12-25.
 *
 * The h1 lives in the section layout, so this heads its content with an h2.
 */

const CLAUDE_CONNECTORS = "https://claude.ai/customize/connectors";
const CHATGPT_PLUGINS = "https://chatgpt.com/plugins";

const CHECK_PROMPT = "List your NeonBinder tools, then show me the sets to build.";

const COPY_FAILED = "Couldn't copy. Select the text and copy it by hand.";

const STEPS = "list-decimal space-y-2 pl-6 marker:font-semibold marker:text-neon-orange-text";

export default function BuildWithAiPage() {
  useDocumentTitle("Build sets with AI · Admin");
  const answer = useQuery(api.mcpAccess.connectorAddress, {});
  const address = answer?.address ?? null;

  return (
    <div className="max-w-4xl space-y-8 text-sm text-ink-2">
      <div>
        <h2 className="mb-1 text-2xl font-semibold text-ink">Build sets with AI</h2>
        <p>Hook up Claude or ChatGPT, name a set, and let it do the building. Totally rad.</p>
      </div>

      <Section title="NeonBinder's address">
        {/* min-h-21.5: the box, the button and its message, so the steps below don't jump. */}
        {address ? (
          <div className="min-h-21.5 space-y-3">
            {/* ph-no-capture: session recordings never hold the address. */}
            <Pasteable label="Address to copy" className="ph-no-capture">
              {address}
            </Pasteable>
            <CopyButton tone="blue" value={address} copiedMessage="Address copied." failedMessage={COPY_FAILED}>
              Copy address
            </CopyButton>
          </div>
        ) : (
          <p role="status" className={answer === undefined ? "min-h-21.5" : undefined}>
            {answer === undefined ? "Loading the address…" : "This NeonBinder has no address for AI apps yet."}
          </p>
        )}
      </Section>

      <div className="grid gap-8 lg:grid-cols-2">
        <Section title="Claude">
          <p>On a Team or Enterprise plan, an Owner adds it first. The Free plan allows one custom connector.</p>
          <ol className={STEPS}>
            <li>
              Open <NewTabLink href={CLAUDE_CONNECTORS}>Connectors in Claude</NewTabLink>. Choose <Named>Add</Named>, then{" "}
              <Named>Add custom connector</Named>.
            </li>
            <li>
              Paste the address and choose <Named>Continue</Named>. Keep the settings Claude picked and choose{" "}
              <Named>Add</Named>.
            </li>
            <li>
              Choose <Named>Connect</Named> and sign in to NeonBinder with your own admin account. Allow both permissions:
              reading sets and building sets.
            </li>
          </ol>
        </Section>

        <Section title="ChatGPT">
          <ol className={STEPS}>
            <li>
              On the web, open <NewTabLink href={CHATGPT_PLUGINS}>Plugins in ChatGPT</NewTabLink>. Choose{" "}
              <Named>Add</Named>, then <Named>Add custom MCP server</Named>.
            </li>
            <li>
              Name it NeonBinder, paste the address in <Named>Server URL</Named> and leave <Named>Authentication</Named> on{" "}
              <Named>OAuth</Named>.
            </li>
            <li>
              Tick <Named>I understand and want to continue</Named>, then choose <Named>Create as a plugin</Named>.
            </li>
            <li>
              Connect it and sign in to NeonBinder with your own admin account. Allow both permissions: reading sets and
              building sets.
            </li>
            <li>In a chat, type @ and pick NeonBinder. ChatGPT asks before each change unless you tell it not to.</li>
          </ol>
        </Section>
      </div>

      <Section title="Check it worked">
        <p>Paste this into a new chat:</p>
        <Pasteable label="Prompt to copy">{CHECK_PROMPT}</Pasteable>
        <div className="min-h-9">
          <CopyButton tone="blue" value={CHECK_PROMPT} copiedMessage="Prompt copied." failedMessage={COPY_FAILED}>
            Copy prompt
          </CopyButton>
        </div>
        <p>
          You should see a list of tools, then the sets that still need work. No tools usually means the account you
          signed in with isn&apos;t an admin.
        </p>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-3">
      <h3 id={headingId} className="text-xl font-semibold text-ink">
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * Text to paste somewhere else. A click or a Tab onto it selects all of it, so
 * it can be copied by hand; a long one wraps.
 */
function Pasteable({ label, className = "", children }: { label: string; className?: string; children: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      tabIndex={0}
      onFocus={(e) => window.getSelection()?.selectAllChildren(e.currentTarget)}
      className={`select-all rounded-md border border-field-rule bg-field px-3 py-2 text-ink wrap-anywhere focus-outline ${className}`}
    >
      {children}
    </div>
  );
}

/** A button or field, by the name the other app gives it. */
function Named({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-ink">{children}</strong>;
}

function NewTabLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="rounded-sm font-medium text-neon-blue-text underline hover:decoration-2 focus-outline"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
