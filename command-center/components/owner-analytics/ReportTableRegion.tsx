import type { ReactNode } from "react";

/** A wide table can be scrolled with arrow keys once its region has focus. */
export function ReportTableRegion({ label, children }: { label: string; children: ReactNode }) {
  return <div className="oa-table-wrap" role="region" aria-label={label} tabIndex={0}>{children}</div>;
}
