"use client";

/**
 * The hub's controls: the period picker, the compare toggle, presentation mode and the export buttons. None of them spends,
 * publishes or writes anything but the export log (an export is recorded before its file is built, server-side).
 */

import { useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Download, Presentation, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { createClient } from "@/lib/supabase/client";
import { PRESETS, type Preset } from "@/lib/owner-analytics/period";
import { fill } from "@/lib/owner-analytics/format";
import { safeNextPath } from "@/lib/safe-redirect";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";

const PRESET_KEY: Record<Preset, "presetToday" | "preset7d" | "preset30d" | "presetMtd" | "presetQtd" | "presetYtd" | "presetCustom"> = {
  today: "presetToday",
  "7d": "preset7d",
  "30d": "preset30d",
  mtd: "presetMtd",
  qtd: "presetQtd",
  ytd: "presetYtd",
  custom: "presetCustom",
};

export function PeriodPicker({
  preset,
  startDay,
  endDay,
  compare,
  includeInternal,
  maxDay,
}: {
  preset: Preset;
  startDay: string;
  endDay: string;
  compare: boolean;
  includeInternal: boolean;
  /** Today in Tashkent: a custom range cannot end after it. */
  maxDay: string;
}) {
  const { t } = useI18n();
  const d = t.ownerAnalytics;
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const appliedRange = JSON.stringify([pathname, params.get("period"), params.get("start"), params.get("end"), preset, startDay, endDay]);
  const initialDraft = { appliedRange, custom: preset === "custom", start: startDay, end: endDay };
  const [draft, setDraft] = useState(initialDraft);
  // Back/Forward restores the report's dates while React keeps this picker mounted.
  if (draft.appliedRange !== appliedRange) setDraft(initialDraft);
  const { custom, start: startDate, end: endDate } = draft;

  function go(next: Record<string, string | null>) {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v === null) q.delete(k);
      else q.set(k, v);
    }
    start(() => router.push(`${pathname}?${q.toString()}`, { scroll: false }));
  }

  return (
    <div>
      <div className="oa-picker oa-period-controls" role="group" aria-label={d.period} aria-busy={pending || undefined}>
        {PRESETS.filter((p) => p !== "custom").map((p) => (
          <button
            key={p}
            type="button"
            className="oa-chip"
            aria-pressed={preset === p && !custom}
            onClick={() => {
              setDraft({ ...initialDraft, custom: false });
              go({ period: p, start: null, end: null });
            }}
          >
            {d[PRESET_KEY[p]]}
          </button>
        ))}
        <button type="button" className="oa-chip" aria-pressed={custom} onClick={() => setDraft({ ...draft, custom: true })}>
          {d.presetCustom}
        </button>
        {custom && (
          <form
            className="oa-picker oa-period-form"
            onSubmit={(ev) => {
              ev.preventDefault();
              go({ period: "custom", start: startDate, end: endDate });
            }}
          >
            <label className="oa-dim">
              {d.from}
              <input type="date" value={startDate} max={maxDay} onChange={(ev) => setDraft({ ...draft, start: ev.target.value })} required />
            </label>
            <label className="oa-dim">
              {d.to}
              <input type="date" value={endDate} max={maxDay} min={startDate} onChange={(ev) => setDraft({ ...draft, end: ev.target.value })} required />
            </label>
            <button type="submit" className="oa-chip">
              {d.apply}
            </button>
          </form>
        )}
        {pending && <span className="oa-note" aria-hidden>{d.loading}</span>}
        <button type="button" className="oa-chip" aria-pressed={compare} onClick={() => go({ compare: compare ? null : "1" })}>
          {d.compare}
        </button>
        <button type="button" className="oa-chip" aria-pressed={includeInternal} onClick={() => go({ internal: includeInternal ? null : "1" })}>
          {d.includeInternal}
        </button>
      </div>
      <p className="sr-only" role="status">{pending ? d.loading : null}</p>
    </div>
  );
}

export function PresentToggle({ on }: { on: boolean }) {
  const { t } = useI18n();
  const d = t.ownerAnalytics;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const requestInFlight = useRef(false);
  const busy = saving || pending;

  async function toggle() {
    if (busy || requestInFlight.current) return;
    requestInFlight.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const res = await fetch("/api/owner-analytics/present", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ on: !on }),
      });
      if (!res.ok) throw new Error(String(res.status));
      start(() => router.refresh());
    } catch {
      setFailed(true);
    } finally {
      requestInFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <span className="oa-picker oa-present-control">
      <button
        type="button"
        className="oa-chip"
        aria-pressed={on}
        aria-label={on ? d.presentToggleOff : d.presentToggleOn}
        aria-disabled={busy || undefined}
        data-failed={failed || undefined}
        onClick={() => void toggle()}
      >
        <Presentation size={14} aria-hidden /> {d.present}
      </button>
      <span className={busy ? "oa-note" : "sr-only"} role="status">{busy ? d.presentSaving : null}</span>
      {failed && (
        <span className="oa-note" data-tone="warn" role="alert">
          {d.presentFailed}
        </span>
      )}
    </span>
  );
}

type Format = "csv" | "xlsx" | "pdf";
type ExportState = { kind: "idle" } | { kind: "busy" } | { kind: "reauth"; format: Format } | { kind: "failed" } | { kind: "tooLarge" } | { kind: "mfa" } | { kind: "expired" };
type ExportButtonsProps = {
  what: string;
  query: string;
  reauthMinutes: number;
  title: string;
  formats?: Array<Format>;
  /** The presentation mode rendered alongside these controls. */
  present?: boolean;
  /** Visible text before the buttons, for a set that is not under its own card title (the header's full report). */
  label?: string;
};

export function ExportButtons(props: ExportButtonsProps) {
  // Prompt and file state belong to the report selection that initiated the export.
  return <ExportSelection key={JSON.stringify([props.what, props.query, props.present ?? false])} {...props} />;
}

/**
 * CSV and XLSX for one table. The file is built on the server from the database, never from what the browser holds, and the
 * server refuses (401 reauth_required) unless the session signed in within the last few minutes; then the owner confirms their
 * password here and the export is tried once more.
 */
function ExportSelection({
  what,
  query,
  reauthMinutes,
  title,
  formats = ["csv", "xlsx"],
  label,
}: ExportButtonsProps) {
  const { t } = useI18n();
  const d = t.ownerAnalytics;
  const [state, setState] = useState<ExportState>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const verification = useRef<{ cancelled: boolean } | null>(null);
  const downloadRequest = useRef<AbortController | null>(null);
  const reauthErrorId = useId();
  const buttons = useRef<Partial<Record<Format, HTMLButtonElement | null>>>({});
  const last = useRef<Format>(formats[0]);
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const next = safeNextPath(search ? `${pathname}?${search}` : pathname, pathname);
  useLayoutEffect(() => () => {
    if (verification.current) verification.current.cancelled = true;
    downloadRequest.current?.abort();
  }, []);
  // Focus goes back to the button the owner pressed — after the prompt closes, and after the file is made.
  const refocus = () => requestAnimationFrame(() => buttons.current[last.current]?.focus());
  const close = () => {
    if (verification.current) verification.current.cancelled = true;
    setState({ kind: "idle" });
    setPassword("");
    setReauthError(null);
    refocus();
  };
  const busy = state.kind === "busy";
  const exportDisabled = busy || (checking && state.kind === "reauth");

  async function download(format: Format) {
    if (downloadRequest.current) return;
    const request = new AbortController();
    downloadRequest.current = request;
    last.current = format;
    setState({ kind: "busy" });
    try {
      const res = await fetch("/api/owner-analytics/export", {
        method: "POST",
        cache: "no-store",
        signal: request.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ what, format, query }),
      });
      if (request.signal.aborted) return;
      if (res.status === 401) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (request.signal.aborted) return;
        if (body.error === "reauth_required") {
          setPassword("");
          setReauthError(null);
          setState({ kind: "reauth", format });
          return;
        }
        if (body.error === "mfa_required") {
          setState({ kind: "mfa" });
          return;
        }
        // The session itself ended: only signing in again helps, and the page says how.
        setState({ kind: "expired" });
        return;
      }
      if (res.status === 413) {
        setState({ kind: "tooLarge" });
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      if (request.signal.aborted) return;
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `${what}.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setState({ kind: "idle" });
      refocus();
    } catch {
      if (!request.signal.aborted) setState({ kind: "failed" });
    } finally {
      downloadRequest.current = null;
    }
  }

  async function reauth(format: Format) {
    if (verification.current) return;
    const request = { cancelled: false };
    verification.current = request;
    setChecking(true);
    setReauthError(null);
    setPassword("");
    try {
      const supabase = createClient();
      if (!supabase) {
        setReauthError(d.reauthUnavailable);
        return;
      }
      const { data, error: userError } = await supabase.auth.getUser();
      if (request.cancelled) return;
      if (userError) throw userError;
      const email = data.user?.email;
      const hasPassword = data.user?.identities?.some((identity) => identity.provider === "email");
      if (!email || !hasPassword) {
        setReauthError(d.reauthNoPassword);
        return;
      }
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (request.cancelled) return;
      if (error) {
        setReauthError(error.code === "invalid_credentials" ? d.reauthFailed : d.reauthUnavailable);
        return;
      }
      await download(format);
    } catch {
      if (!request.cancelled) setReauthError(d.reauthUnavailable);
    } finally {
      verification.current = null;
      setChecking(false);
    }
  }

  return (
    <div className="oa-export">
      {label && <span className="oa-note">{label}</span>}
      {formats.map((f) => (
        <button
          key={f}
          type="button"
          ref={(el) => {
            buttons.current[f] = el;
          }}
          onClick={() => { if (!exportDisabled) void download(f); }}
          // Not `disabled`: a disabled button drops keyboard focus to the page body while the file is being made.
          aria-disabled={exportDisabled || undefined}
          aria-busy={busy && last.current === f ? true : undefined}
          aria-label={fill(d.exportFor, { format: f === "csv" ? d.exportCsv : f === "xlsx" ? d.exportXlsx : d.exportPdf, title })}
        >
          <Download size={12} aria-hidden /> {f === "csv" ? d.exportCsv : f === "xlsx" ? d.exportXlsx : d.exportPdf}
        </button>
      ))}
      <span className={busy ? "oa-note" : "sr-only"} role="status">{busy ? d.exportPreparing : null}</span>
      {state.kind === "expired" && (
        <span className="oa-note" data-tone="warn" role="alert">
          {d.sessionEnded} <Link href={`/login?next=${encodeURIComponent(next)}`}>{d.signInAgain}</Link>
        </span>
      )}
      {state.kind === "mfa" && (
        <span className="oa-note" data-tone="warn" role="alert">
          {d.mfaNeeded}{" "}
          <Link href={mfaVerifyUrl(next)}>{d.signInAgain}</Link>
        </span>
      )}
      {state.kind === "tooLarge" && (
        <span className="oa-note" data-tone="warn" role="alert">
          {d.pdfTooLarge}
        </span>
      )}
      {state.kind === "failed" && (
        <span className="oa-note" data-tone="warn" role="alert">
          {d.exportFailed}
        </span>
      )}
      {state.kind === "reauth" && (
        <div
          className="oa-reauth"
          role="dialog"
          aria-modal="false"
          aria-label={d.confirm}
          onKeyDown={(ev) => {
            if (ev.key === "Escape") close();
          }}
        >
          <p className="oa-note">{fill(d.exportReauth, { n: reauthMinutes })}</p>
          <form
            onSubmit={(ev) => {
              ev.preventDefault();
              void reauth(state.format);
            }}
          >
            <label className="oa-slider">
              {d.password}
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(ev) => setPassword(ev.target.value)}
                aria-invalid={Boolean(reauthError) || undefined}
                aria-describedby={reauthError ? reauthErrorId : undefined}
                readOnly={checking}
                required
                autoFocus
              />
            </label>
            {reauthError && (
              <p className="oa-note" data-tone="warn" role="alert" id={reauthErrorId}>
                {reauthError}
              </p>
            )}
            <div className="oa-export">
              <button type="submit" aria-disabled={checking || undefined}>{d.confirm}</button>
              <button type="button" onClick={close}>
                <X size={12} aria-hidden /> {d.cancel}
              </button>
            </div>
            <span className={checking ? "oa-note" : "sr-only"} role="status">{checking ? d.reauthChecking : null}</span>
          </form>
          <p className="oa-note">{d.exportAudited}</p>
        </div>
      )}
    </div>
  );
}

/** Read the page again, in place: the figures that failed are asked for once more, nothing else changes. */
export function RetryButton({ label }: { label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button type="button" className="oa-chip" disabled={pending} onClick={() => start(() => router.refresh())}>
      {label}
    </button>
  );
}
