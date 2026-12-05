import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { OwnerLinkStatus } from "@/components/owner-console/OwnerToolLink";
import { getDictionary } from "@/lib/i18n/server";
import { ALL_CHANNELS_SLUG } from "@/lib/channels";
import { ownerSection } from "@/lib/owner-console/nav";
import { OWNER_TOOL_SECTIONS, ownerToolAt, type OwnerToolPath } from "@/lib/owner-console/tool-routes";
import { ownerTrendHref, readTrendRange } from "@/lib/owner-console/trend";
import { requireOwnerConsole } from "@/lib/server/owner-console";

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };
type ToolPage = (props: PageProps & { params: Promise<{ channel: string }> }) => React.ReactNode | Promise<React.ReactNode>;

// Use the same readers and permission checks that run at the older operator addresses.
const pages: Record<OwnerToolPath, () => Promise<{ default: ToolPage }>> = {
  "/command-center": () => import("@/app/(app)/[channel]/command-center/page"),
  "/owner-analytics": () => import("@/app/(app)/[channel]/owner-analytics/page"),
  "/owner-analytics/users": () => import("@/app/(app)/[channel]/owner-analytics/users/page"),
  "/owner-analytics/usage": () => import("@/app/(app)/[channel]/owner-analytics/usage/page"),
  "/owner-analytics/costs": () => import("@/app/(app)/[channel]/owner-analytics/costs/page"),
  "/owner-analytics/runway": () => import("@/app/(app)/[channel]/owner-analytics/runway/page"),
  "/owner-analytics/revenue": () => import("@/app/(app)/[channel]/owner-analytics/revenue/page"),
  "/owner-analytics/forecast": () => import("@/app/(app)/[channel]/owner-analytics/forecast/page"),
  "/owner-analytics/tax": () => import("@/app/(app)/[channel]/owner-analytics/tax/page"),
  "/customers": () => import("@/app/(app)/[channel]/customers/page"),
  "/providers": () => import("@/app/(app)/[channel]/providers/page"),
  "/models": () => import("@/app/(app)/[channel]/models/page"),
  "/developers": () => import("@/app/(app)/[channel]/developers/page"),
  "/model-keys": () => import("@/app/(app)/[channel]/model-keys/page"),
  "/margin": () => import("@/app/(app)/[channel]/margin/page"),
  "/billing": () => import("@/app/(app)/[channel]/billing/page"),
  "/alerts": () => import("@/app/(app)/[channel]/alerts/page"),
  "/errors": () => import("@/app/(app)/[channel]/errors/page"),
  "/logs": () => import("@/app/(app)/[channel]/logs/page"),
  "/jobs": () => import("@/app/(app)/[channel]/jobs/page"),
  "/security": () => import("@/app/(app)/[channel]/security/page"),
  "/audit": () => import("@/app/(app)/[channel]/audit/page"),
  "/design": () => import("@/app/(app)/[channel]/design/page"),
};

export default async function OwnerToolPage({ params, searchParams }: PageProps & { params: Promise<{ section: string; tool: string[] }> }) {
  await requireOwnerConsole();
  const { section, tool } = await params;
  const path = ownerToolAt(`/owner/${section}/tools/${tool.join("/")}`);
  if (!path) notFound();

  const [{ default: Tool }, { t }] = await Promise.all([pages[path](), getDictionary()]);
  const key = OWNER_TOOL_SECTIONS[path];
  const dashboard = ownerSection(key).href;
  const back = path.startsWith("/owner-analytics") ? ownerTrendHref(dashboard, await readTrendRange(searchParams)) : dashboard;
  return (
    <div className="oc-detail">
      <Link className="oc-tool oc-detail-back" href={back} aria-label={t.ownerConsole.nav[key]}>
        <OwnerLinkStatus opening={t.ownerConsole.facts.openingTool} indicator={<ArrowLeft size={15} />} />
        {t.ownerConsole.nav[key]}
      </Link>
      <Tool searchParams={searchParams} params={Promise.resolve({ channel: ALL_CHANNELS_SLUG })} />
    </div>
  );
}
