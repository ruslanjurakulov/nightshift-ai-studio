"use client";

import { useI18n } from "@/lib/i18n/context";
import { EmailChangeForm } from "@/components/account/EmailChangeForm";
import { PasswordChangeForm } from "@/components/account/PasswordChangeForm";
import { HandleSection } from "@/components/account/HandleSection";
import { ErrorState } from "@/components/ReadError";
import type { HandleRead } from "@/lib/handles";

/**
 * Settings → Account and security: the sign-in e-mail, the password and the
 * @username, three open sections under one heading. It is the page's one lit
 * desk (`ns-desk`); Developers below it is ruled, not lifted.
 */
export function AccountSecurity({
  email,
  pendingEmail,
  handleRead,
  signupHandle,
}: {
  email: string;
  pendingEmail: string | null;
  handleRead: HandleRead;
  signupHandle: string | null;
}) {
  const { t } = useI18n();
  return (
    <section className="panel ns-desk flex flex-col gap-7" aria-labelledby="account-security-title">
      <div>
        <h2 id="account-security-title" className="t-section">
          {t.accountSecurity.title}
        </h2>
        <p className="g5-sub">{t.accountSecurity.sub}</p>
      </div>
      {handleRead.state === "ready" && <HandleSection row={handleRead.row} signupHandle={signupHandle} />}
      {handleRead.state === "failed" && (
        <div className="flex flex-col gap-3" data-testid="handle-section">
          <h3 className="g5-h">{t.accountSecurity.handleTitle}</h3>
          <ErrorState compact message={t.accountSecurity.handleReadFailed} retryFocusId="main" />
        </div>
      )}
      <div className={handleRead.state !== "unavailable" ? "border-t border-[var(--ns-rule)] pt-7" : undefined}>
        <EmailChangeForm email={email} pendingEmail={pendingEmail} />
      </div>
      <div className="border-t border-[var(--ns-rule)] pt-7">
        <PasswordChangeForm email={email} />
      </div>
    </section>
  );
}
