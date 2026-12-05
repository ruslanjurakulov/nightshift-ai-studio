import type { ReactNode } from "react";
import { OwnerTableScroll } from "@/components/owner-console/OwnerTableScroll";

/** A wide table can be scrolled with arrow keys once its region has focus. */
export function ReportTableRegion({ label, children }: { label: string; children: ReactNode }) {
  return <OwnerTableScroll caption={label} scrollClassName="oa-table-wrap">{children}</OwnerTableScroll>;
}
