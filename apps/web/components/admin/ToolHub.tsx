import { Link } from "react-router";
import {
  ArrowPathIcon,
  BuildingOffice2Icon,
  ChatBubbleLeftRightIcon,
  ClipboardDocumentListIcon,
  InboxArrowDownIcon,
  PencilSquareIcon,
  PhotoIcon,
  SignalIcon,
  SquaresPlusIcon,
  TagIcon,
  TrophyIcon,
  UserGroupIcon,
  UserIcon,
} from "@heroicons/react/24/outline";
import type { ToolLink } from "@/src/layouts/admin-section-layout";

/**
 * The tool cards on /catalog (NEO-944) and /admin (NEO-155).
 *
 * A bare section URL lists its tools rather than redirecting to the first one,
 * for the same reason /print does: the sub-tabs above are a strip of names with
 * no room to say what each tool DOES. The hub is where a tool gets a sentence.
 * It is also where the sections still to come land (Features), so an empty
 * "pick a tool" screen is not a thing worth avoiding here.
 *
 * The cards are driven by the same array the section's sub-tabs use, so a tool
 * cannot appear in one and be missing from the other.
 */

const TOOL_DETAILS: Record<
  string,
  {
    description: string;
    icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
    accent: string;
  }
> = {
  "/catalog/set-builder": {
    description:
      "Build set parameters from marketplace data, map them to NeonBinder sets, and reconcile card checklists.",
    icon: SquaresPlusIcon,
    accent: "text-neon-orange-text hover:border-neon-orange-text",
  },
  "/catalog/sets-to-build": {
    description:
      "This year's sets that still need building, each with a link to set it up or sync it.",
    icon: ClipboardDocumentListIcon,
    accent: "text-neon-green-text hover:border-neon-green-text",
  },
  "/catalog/players": {
    description:
      "Search every player we know, add one by hand, and correct names, Hall of Fame status and career history.",
    icon: UserIcon,
    accent: "text-neon-blue-text hover:border-neon-blue-text",
  },
  "/catalog/teams": {
    description:
      "Resolve team colors, confirm ambiguous matches, and correct team details by hand.",
    icon: UserGroupIcon,
    accent: "text-neon-purple-text hover:border-neon-purple-text",
  },
  "/catalog/franchises": {
    description:
      "String a club's old names into one thread — Oilers to Titans — and see every team on it in order.",
    icon: BuildingOffice2Icon,
    // Deliberately the SAME accent as Teams. Franchises are not a fifth kind
    // of entity; they are a lens on team rows, and the shared colour says so.
    accent: "text-neon-purple-text hover:border-neon-purple-text",
  },
  "/catalog/leagues": {
    description:
      "Name the leagues teams play in, set abbreviations and eras, and fold duplicate spellings into one row.",
    icon: TrophyIcon,
    accent: "text-neon-teal-text hover:border-neon-teal-text",
  },
  "/catalog/tags": {
    description:
      "Rename the tags Tidy Up learned, give each a chip and a name, add one, or forget it so Tidy Up asks again.",
    icon: TagIcon,
    accent: "text-neon-magenta-text hover:border-neon-magenta-text",
  },
  "/catalog/caption-words": {
    description:
      "Set the abbreviations and droppable words that fit a sticker caption on its label.",
    icon: PencilSquareIcon,
    accent: "text-neon-yellow-text hover:border-neon-yellow-text",
  },
  "/catalog/reference-scans": {
    description:
      "See the card scans NB matches a checklist against, and stop it using them.",
    icon: PhotoIcon,
    accent: "text-neon-electric-text hover:border-neon-electric-text",
  },
  "/admin/pipeline-runs": {
    description:
      "Watch every user's placeholder pipeline runs and abort the ones that are wedged.",
    icon: SignalIcon,
    accent: "text-neon-green-text hover:border-neon-green-text",
  },
  "/admin/card-requests": {
    description:
      "Everything collectors have open with us: the cards, sets and photos they asked us to add, and the held-back or failing sets they reported. Reply, approve, decline, or close with a note.",
    icon: InboxArrowDownIcon,
    accent: "text-neon-blue-text hover:border-neon-blue-text",
  },
  "/admin/sync-status": {
    description:
      "See every collector's marketplace sync: what's running, what's queued, and each set's last result. Read-only.",
    icon: ArrowPathIcon,
    accent: "text-neon-yellow-text hover:border-neon-yellow-text",
  },
  "/admin/build-with-ai": {
    description:
      "Hook up Claude or ChatGPT to NeonBinder, name a set, and let it do the building.",
    icon: ChatBubbleLeftRightIcon,
    accent: "text-neon-purple-text hover:border-neon-purple-text",
  },
};

export default function ToolHub({ tools }: { tools: ToolLink[] }) {
  return (
    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {tools.map((tool) => {
        const detail = TOOL_DETAILS[tool.path];
        if (!detail) return null;
        const Icon = detail.icon;
        return (
          <li key={tool.path}>
            <Link
              to={tool.path}
              className={`flex h-full gap-4 rounded-lg border border-panel-rule bg-panel p-5 shadow-offset transition-colors hover:bg-panel-hover focus-outline ${detail.accent}`}
            >
              <Icon className="w-8 h-8 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="text-lg font-semibold text-foreground mb-1">
                  {tool.label}
                </h2>
                <p className="text-sm text-ink-3">{detail.description}</p>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
