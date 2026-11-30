import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { Count } from "./OwnerFacts";

type ReadoutItem = {
  label: string;
  count: number | null;
  tone?: "ok" | "warn" | "fail";
};

export function OwnerReadout({
  title, items, format, f, empty, link,
}: {
  title: string;
  items: ReadoutItem[];
  format: (value: number) => string;
  f: OwnerConsoleDictionary["facts"];
  empty?: string;
  link?: { href: string; label: string };
}) {
  const max = items.reduce((highest, item) => Math.max(highest, item.count ?? 0), 1);
  return (
    <section className="oc-card">
      <h2 className="oc-h2">{title}</h2>
      {items.length > 0 ? (
        <dl className="oc-readout">
          {items.map(({ label, count, tone }) => (
            <div className="oc-readout-item" data-tone={tone} key={label}>
              <dt>{label}</dt>
              <dd>
                <Count n={count} f={f} format={format} />
                {count !== null && (
                  <span aria-hidden className="oc-readout-track">
                    <span style={{ width: `${Math.max(0, count) / max * 100}%` }} />
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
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
