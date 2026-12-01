import { ALL_CHANNELS_SLUG } from "@/lib/channels";
import type { OwnerPrimaryKey } from "./nav";

/** Reports and administration tools with a stable address inside Owner Command. */
export const OWNER_TOOL_SECTIONS = {
  "/owner-analytics": "overview",
  "/owner-analytics/users": "users",
  "/owner-analytics/usage": "users",
  "/owner-analytics/costs": "providers",
  "/owner-analytics/runway": "providers",
  "/owner-analytics/revenue": "revenue",
  "/owner-analytics/forecast": "revenue",
  "/owner-analytics/tax": "revenue",
  "/customers": "users",
  "/providers": "providers",
  "/model-keys": "providers",
  "/margin": "revenue",
  "/billing": "subscriptions",
  "/alerts": "health",
  "/errors": "health",
  "/logs": "health",
  "/jobs": "health",
  "/security": "settings",
  "/audit": "settings",
} as const satisfies Record<string, OwnerPrimaryKey>;

export type OwnerToolPath = keyof typeof OWNER_TOOL_SECTIONS;

function toolPath(href: string): OwnerToolPath | null {
  const path = href.split(/[?#]/, 1)[0];
  return Object.hasOwn(OWNER_TOOL_SECTIONS, path) ? path as OwnerToolPath : null;
}

export function ownerToolHref(href: string): string {
  const path = toolPath(href);
  if (!path) return href;
  const section = OWNER_TOOL_SECTIONS[path];
  return `/owner/${section}/tools${href}`;
}

export function ownerToolAt(pathname: string): OwnerToolPath | null {
  const [, root, , tools, ...segments] = pathname.split("/");
  if (root !== "owner" || tools !== "tools") return null;
  const path = toolPath("/" + segments.join("/"));
  return path && ownerToolHref(path) === pathname ? path : null;
}

/** Explicitly scoped billing reports and YouTube connection flows keep their channel. */
export function ownerToolFromChannelUrl(pathname: string, search: string): string | null {
  const [, channel, ...segments] = pathname.split("/");
  if (!channel || channel === "owner") return null;
  const path = toolPath("/" + segments.join("/"));
  if (!path || ((path === "/billing" || path === "/providers") && channel !== ALL_CHANNELS_SLUG)) return null;
  return ownerToolHref(path + search);
}
