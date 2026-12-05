"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { createReauthClient } from "@/lib/supabase/reauth";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n/core";
import { useToast } from "@/components/feedback/ToastProvider";
import { PASSWORD_MAX, PASSWORD_MIN } from "@/lib/signup";
import {
  FailureThrottle,
  classifyPasswordUpdateError,
  validatePasswordChange,
  verifyCurrentPassword,
} from "@/lib/account-security";

type PasswordField = "currentPassword" | "newPassword" | "confirmPassword";
type FormError = { message: string; field?: PasswordField };

/**
 * Change the password: the current one (checked by signing in again on a
 * throwaway client; a wrong one is a generic "that password isn't right",
 * throttled here), a new one under the SAME policy as sign-up, typed twice.
 * Then updateUser({ password }) and every OTHER session is signed out — this
 * device stays in. The passwords live in this component's state only: never
 * logged, never stored.
 */
export function PasswordChangeForm({ email }: { email: string }) {
  const { t } = useI18n();
  const a = t.accountSecurity;
  const toast = useToast();
  const throttle = useRef(new FailureThrottle());
  const fields = useRef<Record<PasswordField, HTMLInputElement | null>>({
    currentPassword: null,
    newPassword: null,
    confirmPassword: null,
  });
  const focusOrigin = useRef<Element | null>(null);
  const submitting = useRef(false);
  const errorId = useId();
  const hintId = useId();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (error?.field && document.activeElement === focusOrigin.current) {
      fields.current[error.field]?.focus();
    }
  }, [error]);

  function changeField(field: PasswordField, update: (value: string) => void, value: string) {
    update(value);
    setDone(false);
    if (error?.field === field || (field === "newPassword" && error?.field === "confirmPassword")) {
      setError(null);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    // Move focus on a field error only if it is still where the submit began.
    focusOrigin.current = document.activeElement;
    setError(null);
    setDone(false);
    const problem = validatePasswordChange({ current, next, confirm });
    if (problem) {
      const problems = {
        current_required: { message: a.errPasswordRequired, field: "currentPassword" },
        password_short: { message: fmt(t.signup.errPasswordShort, { n: PASSWORD_MIN }), field: "newPassword" },
        password_long: { message: t.signup.errPasswordLong, field: "newPassword" },
        password_mismatch: { message: t.signup.errMismatch, field: "confirmPassword" },
        password_unchanged: { message: a.errUnchanged, field: "newPassword" },
      } as const;
      setError(problems[problem]);
      return;
    }
    const supabase = createClient();
    const reauth = createReauthClient();
    if (!supabase || !reauth) return;
    submitting.current = true;
    setBusy(true);
    try {
      const verdict = await verifyCurrentPassword(reauth, email, current, throttle.current);
      if (verdict !== "ok") {
        const errors = {
          throttled: { message: a.errThrottle },
          wrong_password: { message: a.errPasswordWrong, field: "currentPassword" },
          rate_limited: { message: a.errRateLimited },
          failed: { message: a.errFailed },
        } as const;
        setError(errors[verdict]);
        return;
      }
      const { error: updateError } = await supabase.auth.updateUser({ password: next });
      if (updateError) {
        const errors = {
          weak_password: { message: t.signup.errWeakPassword, field: "newPassword" },
          same_password: { message: a.errUnchanged, field: "newPassword" },
          session_expired: { message: a.errSession },
          second_factor: { message: a.errSecondFactor },
          rate_limited: { message: a.errRateLimited },
          failed: { message: a.errFailed },
        } as const;
        setError(errors[classifyPasswordUpdateError(updateError)]);
        return;
      }
      // Every other device is signed out; this one stays in. Best effort: the password HAS changed.
      await supabase.auth.signOut({ scope: "others" }).catch(() => undefined);
      setCurrent("");
      setNext("");
      setConfirm("");
      setDone(true);
      toast.success(a.passwordChanged);
    } catch {
      setError({ message: a.errFailed });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <h3 className="g5-h">{a.passwordTitle}</h3>
      <div className="g5-form">
        <label className="g5-field">
          <span className="g5-k">{a.currentPassword}</span>
          <input
            ref={(input) => { fields.current.currentPassword = input; }}
            type="password"
            value={current}
            onChange={(e) => changeField("currentPassword", setCurrent, e.target.value)}
            autoComplete="current-password"
            aria-invalid={error?.field === "currentPassword" || undefined}
            aria-describedby={error?.field === "currentPassword" ? errorId : undefined}
            readOnly={busy}
            required
            className="ns-field"
          />
        </label>
        <label className="g5-field">
          <span className="g5-k">{a.newPassword}</span>
          <input
            ref={(input) => { fields.current.newPassword = input; }}
            type="password"
            value={next}
            onChange={(e) => changeField("newPassword", setNext, e.target.value)}
            autoComplete="new-password"
            aria-invalid={error?.field === "newPassword" || undefined}
            aria-describedby={error?.field === "newPassword" ? `${hintId} ${errorId}` : hintId}
            readOnly={busy}
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            required
            className="ns-field"
          />
        </label>
        <label className="g5-field">
          <span className="g5-k">{a.confirmPassword}</span>
          <input
            ref={(input) => { fields.current.confirmPassword = input; }}
            type="password"
            value={confirm}
            onChange={(e) => changeField("confirmPassword", setConfirm, e.target.value)}
            autoComplete="new-password"
            aria-invalid={error?.field === "confirmPassword" || undefined}
            aria-describedby={error?.field === "confirmPassword" ? errorId : undefined}
            readOnly={busy}
            maxLength={PASSWORD_MAX}
            required
            className="ns-field"
          />
        </label>
      </div>
      <p id={hintId} className="g5-note">{fmt(t.signup.passwordHint, { n: PASSWORD_MIN })}</p>
      {error && (
        <p id={errorId} role="alert" className="g5-note g5-fail-text">
          {error.message}
        </p>
      )}
      {done && (
        <p role="status" className="g5-note">
          {a.passwordChanged}
        </p>
      )}
      <div className="g5-actions">
        <button type="submit" className="btn-quiet px-5 text-sm" aria-disabled={busy || undefined}>
          {busy ? a.passwordSaving : a.passwordSubmit}
        </button>
      </div>
    </form>
  );
}
