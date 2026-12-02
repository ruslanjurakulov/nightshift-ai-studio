"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { ErrorScreen } from "@/components/feedback/ErrorScreen";
import { OWNER_CONSOLE_PATH } from "@/lib/owner-console/nav";
import { useI18n } from "@/lib/i18n/context";

export default function OwnerError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { t } = useI18n();

  return (
    <ErrorScreen
      error={error}
      homeHref={OWNER_CONSOLE_PATH}
      pendingLabel={pending ? t.ux.loading : undefined}
      reset={() => startTransition(() => {
        router.refresh();
        reset();
      })}
    />
  );
}
