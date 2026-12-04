import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { fill } from "@/lib/owner-analytics/format";
import type { PlanLine } from "@/lib/owner-analytics/payment-plan";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";

export function OwnerProviderPicker({ lines, selectedIndex, href, m }: {
  lines: PlanLine[];
  selectedIndex: number;
  href: (line: PlanLine) => string;
  m: OwnerConsoleDictionary["modelAnalytics"];
}) {
  const selected = lines[selectedIndex];
  const previous = lines.at(selectedIndex - 1);
  const next = lines[selectedIndex + 1] ?? lines[0];
  if (lines.length < 2 || !selected || !previous || !next) return null;

  return (
    <div className="oc-provider-controls">
      <Link href={href(previous)} className="oc-tool" scroll={false} aria-label={fill(m.previousProvider, { name: previous.name })}>
        <ChevronLeft size={15} aria-hidden />
      </Link>
      <details key={selected.provider} className="oc-provider-picker">
        <summary className="oc-tool">{m.chooseProvider}<ChevronDown size={14} aria-hidden /></summary>
        <ul>
          {lines.map((line) => (
            <li key={line.provider}>
              <Link href={href(line)} className="oc-tool" scroll={false} aria-current={line === selected ? "true" : undefined}>
                <bdi>{line.name}</bdi>
              </Link>
            </li>
          ))}
        </ul>
      </details>
      <Link href={href(next)} className="oc-tool" scroll={false} aria-label={fill(m.nextProvider, { name: next.name })}>
        <ChevronRight size={15} aria-hidden />
      </Link>
    </div>
  );
}
