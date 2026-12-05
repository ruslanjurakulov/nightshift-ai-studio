"use client";

import { usePathname } from "next/navigation";
import { useI18n } from "@/lib/i18n/context";
import { SecondFactorActions } from "@/components/auth/SecondFactorActions";

/**
 * What an owner's form shows when the database refused its write for want of a fresh second factor (0289, NS401): the reason,
 * a link to the code page that comes back here, and the app's sign-out. Never a generic error and never a success: nothing
 * was changed. `message` replaces the default sentence where the flow has its own (the channel connect must be started again).
 */
export function SecondFactorNotice({ next, message }: { next?: string; message?: string }) {
  const { t } = useI18n();
  const pathname = usePathname();
  return (
    <div role="alert" className="flex flex-col gap-2 text-xs" style={{ color: "var(--color-fail)" }} data-testid="second-factor-notice">
      <p>{message ?? t.ownerTruth.secondFactorNeeded}</p>
      <SecondFactorActions next={next ?? pathname ?? "/"} verifyLabel={t.ownerTruth.secondFactorVerify} linkClassName="btn-quiet text-sm" />
    </div>
  );
}
