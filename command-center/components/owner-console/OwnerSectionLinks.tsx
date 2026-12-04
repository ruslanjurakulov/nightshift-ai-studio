import Link from "next/link";
import { Activity, Boxes, Coins, CreditCard, LayoutDashboard, Plug, ShieldCheck, Users } from "lucide-react";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { OWNER_PRIMARY_SECTIONS, type OwnerSectionKey } from "@/lib/owner-console/nav";

const ICONS = { overview: LayoutDashboard, users: Users, revenue: Coins, subscriptions: CreditCard, providers: Plug, models: Boxes, health: Activity, settings: ShieldCheck };

export function OwnerSectionLinks({ nav, current, detailed = false, className }: {
  nav: OwnerConsoleDictionary["nav"];
  current: OwnerSectionKey | null;
  detailed?: boolean;
  className: string;
}) {
  const active = current === "ai" ? "overview" : current;
  return OWNER_PRIMARY_SECTIONS.map((section) => {
    const Icon = ICONS[section.key];
    const selected = active === section.key;
    return (
      <li key={section.key}>
        <Link href={section.href} className={className} data-section={section.key} data-active={selected || undefined}
          aria-current={selected ? (detailed || current === "ai" ? "location" : "page") : undefined}>
          <Icon aria-hidden className="size-4 shrink-0" strokeWidth={1.8} />
          <span>{nav[section.key]}</span>
        </Link>
      </li>
    );
  });
}
