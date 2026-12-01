import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import type { CSSProperties } from "react";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { Count } from "./OwnerFacts";

type ReadoutItem = {
  label: string;
  count: number | null;
  tone?: "ok" | "warn" | "fail";
};

export function OwnerReadout({
  title, items, format, f, empty, link, layout = "bars",
}: {
  title: string;
  items: ReadoutItem[];
  format: (value: number) => string;
  f: OwnerConsoleDictionary["facts"];
  empty?: string;
  layout?: "bars" | "ring" | "rows";
  link?: { href: string; label: string };
}) {
  const max = items.reduce((highest, item) => Math.max(highest, item.count ?? 0), 1);
  const total = items.reduce((sum, item) => sum + (item.count ?? 0), 0);
  const showRing = layout === "ring" && total > 0 && items.every(({ count }) => count !== null && count >= 0);
  const itemColor = (index: number) => {
    const tone = items[index].tone;
    return tone ? `var(--color-${tone})` : `var(--oc-plot-${index % 6 + 1})`;
  };
  let accumulated = 0;
  const stops = showRing ? items.map(({ count }, index) => {
    const start = accumulated / total * 100;
    accumulated += count ?? 0;
    return `${itemColor(index)} ${start}% ${accumulated / total * 100}%`;
  }) : [];

  return (
    <section className="oc-card">
      <h2 className="oc-h2">{title}</h2>
      {items.length > 0 ? (
        <div className={showRing ? "oc-readout-ring-layout" : undefined}>
          {showRing && (
            <div className="oc-readout-ring" aria-hidden style={{ backgroundImage: `conic-gradient(${stops.join(", ")})` }}>
              <span>{format(total)}</span>
            </div>
          )}
          <dl className={layout === "rows" ? "oc-readout oc-readout-rows" : "oc-readout"}>
            {items.map(({ label, count, tone }, index) => (
              <div className="oc-readout-item" data-tone={tone} key={label}
                style={showRing ? { "--oc-item-color": itemColor(index) } as CSSProperties : undefined}>
                <dt>{label}</dt>
                <dd>
                  <Count n={count} f={f} format={format} />
                  {!showRing && layout !== "rows" && count !== null && (
                    <span aria-hidden className="oc-readout-track">
                      <span style={{ width: `${Math.max(0, count) / max * 100}%` }} />
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <p className="oc-note">{empty}</p>
      )}
      {link && (
        <Link href={link.href} className="oc-tool oc-action-link">
          {link.label} <ArrowUpRight size={15} aria-hidden />
        </Link>
      )}
    </section>
  );
}
