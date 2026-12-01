import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import { ArrowUpRight, ChartBar, ChartPie, Layers3, List } from "lucide-react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { Count } from "./OwnerFacts";

type ReadoutItem = {
  label: string;
  count: number | null;
  tone?: "ok" | "warn" | "fail";
  format?: (count: number) => string;
};

const HEADING_ICONS = { bars: ChartBar, ring: ChartPie, rows: List, tiles: Layers3 };

export function OwnerReadout({
  title, items, format, formatShare, f, empty, link, layout = "bars", featured, children,
}: {
  title: string;
  items: ReadoutItem[];
  format: (value: number) => string;
  formatShare?: (ratio: number) => string;
  f: OwnerConsoleDictionary["facts"];
  empty?: string;
  layout?: keyof typeof HEADING_ICONS;
  featured?: ReadoutItem;
  children?: ReactNode;
  link?: { href: string; label: string };
}) {
  const HeadingIcon = HEADING_ICONS[layout];
  const max = items.reduce((highest, item) => Math.max(highest, item.count ?? 0), 1);
  const total = items.reduce((sum, item) => sum + (item.count ?? 0), 0);
  const showRing = layout === "ring" && total > 0 && items.every(({ count }) => count !== null && count >= 0);
  const showBars = layout === "bars" || (layout === "ring" && !showRing);
  const readoutClass = { bars: "oc-readout-bars", tiles: "oc-metric-tiles", ring: "oc-readout-legend", rows: "oc-readout-rows" }[showBars ? "bars" : layout];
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
      <div className="oc-chart-head">
        <h2 className="oc-h2"><HeadingIcon size={15} className="oc-readout-heading-icon" aria-hidden />{title}</h2>
        {link && (
          <Link href={ownerToolHref(link.href)} className="oc-tool oc-readout-detail" aria-label={link.label} title={link.label}>
            <span className="oc-panel-detail-label">{link.label}</span>
            <ArrowUpRight size={15} aria-hidden />
          </Link>
        )}
      </div>
      {items.length > 0 ? (
        <div className={showRing ? "oc-readout-ring-layout" : undefined}>
          {showRing && (
            <div className="oc-readout-ring" aria-hidden style={{ backgroundImage: `conic-gradient(${stops.join(", ")})` }}>
              <span>{format(total)}</span>
            </div>
          )}
          <dl className={`oc-readout ${readoutClass}`}>
            {items.map(({ label, count, tone, format: formatValue = format }, index) => (
              <div className="oc-readout-item" data-tone={tone} key={label}
                style={showRing ? { "--oc-item-color": itemColor(index) } as CSSProperties : undefined}>
                <dt>{label}</dt>
                <dd>
                  {showRing && formatShare && count !== null
                    ? <span className="oc-val" title={formatValue(count)}>{formatShare(count / total)}</span>
                    : <Count n={count} f={f} format={formatValue} />}
                  {showBars && count !== null && (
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
      {children}
      {featured && (
        <dl className="oc-readout-featured" data-tone={featured.tone}>
          <dt>{featured.label}</dt>
          <dd><Count n={featured.count} f={f} format={featured.format ?? format} /></dd>
        </dl>
      )}
    </section>
  );
}
