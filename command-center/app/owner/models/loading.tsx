import { PageSkeleton } from "@/components/feedback/Skeleton";
import { getDictionary } from "@/lib/i18n/server";

/** The Models hub's loading state: shown while the registry, prices, balances, runway and recent jobs are read. */
export default async function OwnerModelsLoading() {
  const { t } = await getDictionary();
  return (
    <div className="oc-page">
      <PageSkeleton label={t.ux.loading} />
    </div>
  );
}
