import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { operatorLookup } from "@/lib/auth/org-roles";
import { channelPath } from "@/lib/channels";
import { getChannelContext } from "@/lib/channels-server";
import { getDictionary } from "@/lib/i18n/server";
import { landingSection } from "@/lib/navigation";

/** A missing or unavailable resource should keep the current workspace's way out. */
export default async function ChannelNotFound() {
  const [{ t }, { slug }, { operator }] = await Promise.all([
    getDictionary(),
    getChannelContext(),
    operatorLookup(),
  ]);
  const copy = t.site.notFound;

  return (
    <div className="rhythm ns-open">
      <PageHeader icon="errors" title={copy.title} subtitle={copy.body} />
      <Link href={channelPath(slug, `/${landingSection(operator)}`)} className="btn-primary w-fit min-h-11 no-underline">
        {t.ux.errorHome}
        <ArrowRight aria-hidden className="size-4 shrink-0" />
      </Link>
    </div>
  );
}
