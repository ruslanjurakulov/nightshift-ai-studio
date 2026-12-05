import { ChevronLeft, ChevronRight } from "lucide-react";
import { fill } from "@/lib/owner-analytics/format";
import type { PlanLine } from "@/lib/owner-analytics/payment-plan";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { OwnerProviderDisclosure } from "./OwnerProviderDisclosure";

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
  const providerLink = (line: PlanLine) => `${href(line)}#provider-monitor`;

  return (
    <div className="oc-provider-controls">
      <OwnerProviderDisclosure key={selected.provider} label={m.chooseProvider}>
        {lines.map((line) => (
          <li key={line.provider}>
            <a href={providerLink(line)} className="oc-tool" aria-current={line === selected ? "true" : undefined}>
              <bdi>{line.name}</bdi>
            </a>
          </li>
        ))}
      </OwnerProviderDisclosure>
      <a href={providerLink(previous)} className="oc-tool" aria-label={fill(m.previousProvider, { name: previous.name })}>
        <ChevronLeft size={15} aria-hidden />
      </a>
      <a href={providerLink(next)} className="oc-tool" aria-label={fill(m.nextProvider, { name: next.name })}>
        <ChevronRight size={15} aria-hidden />
      </a>
    </div>
  );
}
