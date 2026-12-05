"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { CREDITS_HEADING } from "@/lib/navigation";

/** The way back to the Credits page (buying and the ledger live there), on this channel. */
export function CreditsLink() {
  const { t } = useI18n();
  const path = useChannelPath();
  return (
    <Link href={path(`/credits#${CREDITS_HEADING}`)} className="btn-quiet min-w-0 max-w-full text-sm">
      <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{t.usage.openCredits}</span>
      <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
    </Link>
  );
}
