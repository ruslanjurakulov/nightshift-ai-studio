import { getDictionary } from "@/lib/i18n/server";

export default async function StudioLoading() {
  const { t } = await getDictionary();
  return (
    <p role="status" className="flex min-h-24 items-center justify-center gap-2 text-sm text-[var(--color-muted)]">
      <span aria-hidden className="size-3 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin" />
      {t.ux.loading}
    </p>
  );
}
