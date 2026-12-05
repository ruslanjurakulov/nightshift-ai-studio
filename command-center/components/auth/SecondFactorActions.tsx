import Link from "next/link";
import { SignOutButton } from "@/components/SignOutButton";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";

/**
 * The two ways out of a second-factor refusal (0286): verify the code and come back to `next`, or sign out. The sign-out is the
 * app's own (components/SignOutButton, lib/sign-out.ts). It is here because /login/verify treats any aal2 session as verified
 * and sends a session that is aal2 but older than the database's window straight back, so without it that owner has no way
 * out (#882 fixes the root cause).
 */
export function SecondFactorActions({ next, verifyLabel, linkClassName }: { next: string; verifyLabel: string; linkClassName?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="second-factor-actions">
      <Link href={mfaVerifyUrl(next)} className={linkClassName}>
        {verifyLabel}
      </Link>
      <SignOutButton />
    </div>
  );
}
