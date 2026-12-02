import { Skeleton } from "@/components/feedback/Skeleton";
import { LoadingGrace } from "@/components/motion/LoadingGrace";
import { getDictionary } from "@/lib/i18n/server";

export default async function OwnerLoading() {
  const { t } = await getDictionary();
  return (
    <div className="oc-page">
      {/* Next's prefetched route can clear the tab title until the report's metadata is ready. */}
      <title>{`${t.ownerConsole.title} · Nightshift`}</title>
      <p className="oc-loading-status" role="status">{t.ux.loading}</p>
      <LoadingGrace className="oc-loading-layout">
        <div className="oc-kpis" aria-hidden>
          {[0, 1, 2, 3].map((tile) => (
            <div className="oc-kpi oc-loading-tile" key={tile}>
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          ))}
        </div>
        <div className="oc-dashboard-grid" aria-hidden>
          <div className="oc-card oc-loading-tile">
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-28 w-full" />
          </div>
          <div className="oc-card oc-loading-tile">
            <Skeleton className="h-3 w-1/3" />
            {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-5 w-full" />)}
          </div>
        </div>
      </LoadingGrace>
    </div>
  );
}
