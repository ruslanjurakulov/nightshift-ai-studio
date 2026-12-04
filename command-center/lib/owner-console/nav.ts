/**
 * The Owner Console's map (/owner, the platform owner's account in the account switcher). Pure: the shell, the pages and
 * the tests read the same list.
 *
 * Each dashboard lists the tools that hold its detailed data. The route map in tool-routes.ts keeps platform reports
 * in Owner Command and leaves the original section paths available for channel navigation.
 */
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { navGroupsFor, splitPath, STUDIO_SCREENS, type NavItem, type NavKey } from "@/lib/navigation";

export const OWNER_CONSOLE_PATH = "/owner";

export const OWNER_SECTION_KEYS = ["overview", "providers", "models", "users", "subscriptions", "revenue", "health", "settings", "ai"] as const;
export type OwnerSectionKey = (typeof OWNER_SECTION_KEYS)[number];
export type OwnerPrimaryKey = Exclude<OwnerSectionKey, "ai">;

export type OwnerToolKey = keyof OwnerConsoleDictionary["tools"];

export interface OwnerSection {
  key: OwnerSectionKey;
  href: string;
  /** Existing owner tools that hold this section's data today. */
  tools: readonly { key: OwnerToolKey; href: string }[];
}

export const OWNER_SECTIONS: readonly OwnerSection[] = [
  {
    key: "overview",
    href: OWNER_CONSOLE_PATH,
    tools: [
      { key: "ownerAnalytics", href: "/owner-analytics" },
      { key: "commandCenter", href: "/command-center" },
    ],
  },
  {
    key: "providers",
    href: `${OWNER_CONSOLE_PATH}/providers`,
    tools: [
      { key: "providers", href: "/providers" },
      { key: "costs", href: "/owner-analytics/costs" },
      { key: "modelRegistry", href: "/models?view=manage" },
      { key: "modelKeys", href: "/model-keys" },
      { key: "billing", href: "/billing" },
    ],
  },
  // The Models hub: every model with its price, vendor cost, balance, probes and terms on one screen (app/owner/models). Its
  // own page, not a tool: the owner should not have to cross three sections to answer one question about one model.
  { key: "models", href: `${OWNER_CONSOLE_PATH}/models`, tools: [] },
  {
    key: "users",
    href: `${OWNER_CONSOLE_PATH}/users`,
    tools: [
      { key: "analyticsUsers", href: "/owner-analytics/users" },
      { key: "analyticsUsage", href: "/owner-analytics/usage" },
      { key: "customers", href: "/customers" },
    ],
  },
  {
    key: "subscriptions",
    href: `${OWNER_CONSOLE_PATH}/subscriptions`,
    tools: [
      { key: "analyticsRevenue", href: "/owner-analytics/revenue" },
      { key: "analyticsUsers", href: "/owner-analytics/users" },
    ],
  },
  {
    key: "revenue",
    href: `${OWNER_CONSOLE_PATH}/revenue`,
    tools: [
      { key: "analyticsRevenue", href: "/owner-analytics/revenue" },
      { key: "forecast", href: "/owner-analytics/forecast" },
      { key: "runway", href: "/owner-analytics/runway" },
      { key: "tax", href: "/owner-analytics/tax" },
      { key: "margin", href: "/margin" },
    ],
  },
  {
    key: "health",
    href: `${OWNER_CONSOLE_PATH}/health`,
    tools: [
      { key: "errors", href: "/errors" },
      { key: "alerts", href: "/alerts" },
      { key: "jobs", href: "/jobs" },
      { key: "logs", href: "/logs" },
      { key: "audit", href: "/audit" },
    ],
  },
  { key: "settings", href: `${OWNER_CONSOLE_PATH}/settings`, tools: [{ key: "security", href: "/security" }, { key: "audit", href: "/audit" }] },
  { key: "ai", href: `${OWNER_CONSOLE_PATH}/ai`, tools: [] },
];

export const OWNER_PRIMARY_SECTIONS = OWNER_SECTIONS.filter(
  (section): section is OwnerSection & { key: OwnerPrimaryKey } => section.key !== "ai",
);

const LEGACY_GROUPS: Record<OwnerPrimaryKey, readonly NavKey[]> = {
  overview: ["command", "studio", "inbox", "analytics", "brain", "channels", "portfolio", "series", "advisory", "intelligence",
    "decisions", "learning", "memory", "topics", "research", "measure", "feedback", "autonomy", "marketing"],
  providers: ["providers", "models", "modelKeys", "developers"],
  models: [],
  users: ["customers", "accounts"],
  subscriptions: ["billing", "credits", "usage"],
  revenue: ["ownerAnalytics", "margin"],
  health: ["jobs", "agents", "alerts", "errors", "logs", "onboarding", "timeMachine"],
  settings: ["security", "organization", "approvals", "audit", "integrations", "design"],
};

const LEGACY_TOOLS = navGroupsFor(true).flatMap(({ items }) => items);

export function ownerLegacyTools(section: OwnerSectionKey): NavItem[] {
  return section === "ai" ? [] : LEGACY_TOOLS.filter(({ key }) => LEGACY_GROUPS[section].includes(key));
}

/** Legacy tools keep their channel-aware URLs and access rules. Only the confirmed owner's navigation changes. */
export function legacyOwnerSection(pathname: string): OwnerPrimaryKey | null {
  const { segments } = splitPath(pathname);
  const [name, tab] = segments;
  if (!name || STUDIO_SCREENS.includes(`/${name}`)) return null;
  if (name === "owner-analytics") {
    if (tab === "users" || tab === "usage") return "users";
    if (tab === "costs" || tab === "runway") return "providers";
    if (tab === "revenue" || tab === "forecast" || tab === "tax") return "revenue";
  }
  const tool = LEGACY_TOOLS.find(({ href }) => href === `/${name}`);
  if (!tool) return null;
  return (Object.keys(LEGACY_GROUPS) as OwnerPrimaryKey[]).find((section) => LEGACY_GROUPS[section].includes(tool.key)) ?? null;
}

export function ownerSection(key: OwnerSectionKey): OwnerSection {
  const s = OWNER_SECTIONS.find((x) => x.key === key);
  if (!s) throw new Error(`unknown owner section ${key}`);
  return s;
}

/** Which section a pathname belongs to: the longest href that is the path or a parent of it. */
export function currentOwnerSection(pathname: string): OwnerSectionKey | null {
  const clean = pathname.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  let best: OwnerSection | null = null;
  for (const s of OWNER_SECTIONS) {
    if (clean === s.href || clean.startsWith(s.href + "/")) {
      if (!best || s.href.length > best.href.length) best = s;
    }
  }
  return best?.key ?? null;
}
