import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import {
  BellRing, Clock3, CreditCard, DatabaseBackup, KeyRound, LockKeyhole,
  ScrollText, Shield, ShieldAlert, ShieldCheck, UserCheck, UserRoundX, Users,
} from "lucide-react";
import { ErrorState } from "@/components/ReadError";
import { PresentToggle } from "@/components/owner-analytics/Controls";
import { Count, Kpi, Kpis, Tag } from "@/components/owner-console/OwnerFacts";
import { OwnerAuditTrend } from "@/components/owner-console/OwnerAuditTrend";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { OwnerToolLink } from "@/components/owner-console/OwnerToolLink";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { OwnerSecurityEvents } from "@/components/owner-console/OwnerSecurityEvents";
import { OwnerSecurityPanel } from "@/components/security/OwnerSecurityPanel";
import { fill, int, pct } from "@/lib/owner-analytics/format";
import { getDictionary } from "@/lib/i18n/server";
import {
  ownerSecurityAlerts, ownerSecurityTrail, securityDailyCounts, SECURITY_EVENT_LIMIT, SECURITY_SEVERITIES,
  type OwnerSecurityTrailRow,
} from "@/lib/owner-console/security";
import { ownerSection } from "@/lib/owner-console/nav";
import { presentMode } from "@/lib/server/owner-analytics";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { readOwnerSecurity, readOwnerSecurityEvents } from "@/lib/server/owner-reads";
import { ownerRpcOn } from "@/lib/server/owner-rpc";
import { createClient } from "@/lib/supabase/server";
import "@/app/(app)/[channel]/owner-analytics/owner-analytics.css";
import "../../(app)/app-pages-g5.css";

export const dynamic = "force-dynamic";

const AUDIT_HEADING_ID = "owner-audit-trail-heading";

export default async function OwnerConsoleSettings() {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const d = c.securityDashboard;
  const s = t.ownerRpc.security;
  const f = c.facts;
  const enabled = ownerRpcOn();
  const supabase = enabled ? await createClient() : null;
  const [security, events, present] = supabase
    ? await Promise.all([readOwnerSecurity(supabase), readOwnerSecurityEvents(supabase, SECURITY_EVENT_LIMIT), presentMode()])
    : [null, null, false];

  const data = security?.state === "ok" ? security.value : null;
  const trail = events?.state === "ok" ? ownerSecurityTrail(events.value, present) : null;
  const alerts = trail ? ownerSecurityAlerts(trail.rows) : null;
  const daily = trail?.rows.length ? securityDailyCounts(trail.rows, new Date()) : null;
  const admins = data?.admins.length ?? 0;
  const covered = data?.factorsReadable && admins > 0 && data.admins.every((row) => row.verifiedFactors !== null)
    ? data.admins.filter((row) => (row.verifiedFactors ?? 0) > 0).length
    : null;
  const ownersCount = data ? data.admins.filter(({ role }) => role === "owner").length : null;
  const adminCount = data ? data.admins.filter(({ role }) => role === "admin").length : null;
  const session = data?.caller.aal === "aal2" ? true : data?.caller.aal === "aal1" ? false : null;
  const gate = data?.gateOn ?? null;
  const count = (n: number) => int(n, locale);
  const checks = [
    { label: d.sessionCheck, state: session, enabledLabel: d.aal2, disabledLabel: d.aal1 },
    { label: d.hasFactor, state: data?.caller.hasVerifiedFactor ?? null, enabledLabel: d.factorReady, disabledLabel: d.factorMissing },
    { label: d.gate, state: gate, enabledLabel: s.gateOn, disabledLabel: s.gateOff },
    { label: d.sessionGate, state: gate ? data?.caller.passes ?? null : null, enabledLabel: d.passesGate, disabledLabel: d.failsGate },
  ];
  const tones = { critical: "fail", warning: "warn", notice: undefined, info: undefined } as const;
  const auditLink = <OwnerToolLink opening={f.openingTool} href={ownerToolHref("/audit")} prefetch={false} label={c.tools.audit} />;
  const securityLink = <OwnerToolLink opening={f.openingTool} href={ownerToolHref("/security")} prefetch={false} label={c.tools.security} />;
  const unavailableFeed = !enabled ? d.off : events?.state === "unsupported" ? s.unsupported : s.eventsFailed;

  function alertRows(rows: OwnerSecurityTrailRow[] | undefined, empty: string) {
    if (!rows?.length) {
      return <p className="oc-note">{rows ? empty : unavailableFeed}</p>;
    }
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            <BellRing size={15} data-severity={row.severity} aria-hidden />
            <bdi>{Object.hasOwn(s.kinds, row.kind) ? s.kinds[row.kind as keyof typeof s.kinds] : row.kind}</bdi>
            <span className="oc-audit-severity" data-severity={row.severity}>{s.severity[row.severity]}</span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <OwnerPage {...c.sections.settings} actions={supabase && <div className="oc-audit-present"><PresentToggle on={present} /></div>}>
      <div className="oc-stack">
        <div className="oc-security-top"><Kpis>
          <Kpi label={d.secureSignIns} icon={<UserCheck size={17} />} hint={d.signInHistoryUnavailable}><Tag state="unknown" f={f} /></Kpi>
          <Kpi label={d.failedSignIns} tone="fail" icon={<UserRoundX size={17} />} hint={d.signInHistoryUnavailable}><Tag state="unknown" f={f} /></Kpi>
          <Kpi label={d.critical} tone="warn" icon={<ShieldAlert size={17} />} hint={fill(d.sample, { limit: count(SECURITY_EVENT_LIMIT) })}>
            <Count n={trail?.counts.critical ?? null} f={f} format={count} />
          </Kpi>
          <Kpi label={d.mfaCoverage} icon={<ShieldCheck size={17} />} hint={covered === null ? d.adminScope : fill(d.of, { n: count(covered), total: count(admins) })}>
            <Count n={covered === null ? null : covered / admins} f={f} format={(value) => pct(value, locale)} />
          </Kpi>
        </Kpis></div>

        <div className="oc-dashboard-grid oc-security-primary">
          <section className="oc-card oc-login-security">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><LockKeyhole size={16} aria-hidden />{d.loginSecurity}</h2>
              {securityLink}
            </div>
            <p className="oc-note">{d.loginScope}</p>
            <div className="oc-login-security-visual">
              <div className="oc-login-lock" data-tone={session === true ? "ok" : session === false ? "warn" : undefined} aria-hidden>
                <Shield size={61} strokeWidth={1.25} />
                <LockKeyhole size={23} />
              </div>
              <dl className="oc-login-checks">
                {checks.map(({ label, state, enabledLabel, disabledLabel }) => (
                  <div key={label} data-tone={state === null ? undefined : state ? "ok" : "warn"}>
                    <dt>{label}</dt>
                    <dd>{state === null ? <Tag state="unknown" f={f} /> : state ? enabledLabel : disabledLabel}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <dl className="oc-login-metrics">
              <div><Users size={16} aria-hidden /><dt>{d.adminAccounts}</dt><dd><Count n={data ? admins : null} f={f} format={count} /></dd></div>
              <div><KeyRound size={16} aria-hidden /><dt>{d.verified}</dt><dd><Count n={covered} f={f} format={count} /></dd></div>
              <div><Clock3 size={16} aria-hidden /><dt>{d.mfaWindow}</dt>
                <dd>{data?.recentMfaMinutes != null ? fill(s.minutesValue, { n: count(data.recentMfaMinutes) }) : <Tag state="unknown" f={f} />}</dd>
              </div>
            </dl>
          </section>

          <section className="oc-card oc-audit-card oc-security-trail" data-present={present || undefined}>
            <div className="oc-chart-head">
              <h2 className="oc-h2" id={AUDIT_HEADING_ID} tabIndex={-1}><ScrollText size={17} aria-hidden />{d.auditTrail}</h2>
              {auditLink}
            </div>
            {trail ? (
              <>
                <p className="oc-note">{fill(d.sample, { limit: count(SECURITY_EVENT_LIMIT) })}</p>
                {present && <p className="oc-note">{d.presentNote}</p>}
                <OwnerSecurityEvents key={String(present)} rows={trail.rows} present={present} />
              </>
            ) : !enabled || events?.state === "unsupported" ? (
              <p className="oc-note" role="status">{unavailableFeed}</p>
            ) : (
              <ErrorState compact message={unavailableFeed} retryFocusId={AUDIT_HEADING_ID} />
            )}
          </section>
        </div>

        {daily && trail && (
          <div className="oc-dashboard-grid oc-security-charts">
            <OwnerAuditTrend points={daily} d={d} locale={locale} />
            <OwnerReadout layout="ring" title={d.severityMix} f={f} format={count}
              items={SECURITY_SEVERITIES.map((severity) => ({ label: s.severity[severity], count: trail.counts[severity], tone: tones[severity] }))}
            >
              <p className="oc-note">{fill(d.sample, { limit: count(SECURITY_EVENT_LIMIT) })}</p>
            </OwnerReadout>
          </div>
        )}

        <div className="oc-dashboard-grid oc-security-review">
          <OwnerReadout title={d.roleOverview} layout="ring" f={f} format={count}
            items={[
              { label: s.roleOwner, count: ownersCount },
              { label: s.roleAdmin, count: adminCount, tone: "ok" },
            ]}
            link={{ href: "/security", label: c.tools.security }}
          />
          <section className="oc-card oc-security-alerts">
            <div className="oc-chart-head"><h2 className="oc-h2"><ShieldAlert size={16} aria-hidden />{d.suspiciousActivity}</h2></div>
            {alertRows(alerts?.suspicious, d.noAlerts)}
            <OwnerToolLink opening={f.openingTool} className="oc-tool oc-security-card-link" href={ownerToolHref("/audit")} prefetch={false} label={c.tools.audit} />
          </section>
          <section className="oc-card oc-security-alerts oc-security-billing">
            <div className="oc-chart-head"><h2 className="oc-h2"><CreditCard size={16} aria-hidden />{d.billingRisk}</h2></div>
            {alertRows(alerts?.billing, d.noBillingAlerts)}
            <OwnerToolLink opening={f.openingTool} className="oc-tool oc-security-card-link" href="/owner/subscriptions" label={c.sections.subscriptions.title} />
          </section>
        </div>

        <section className="oc-card oc-compliance-status">
          <div>
            <h2 className="oc-h2">{d.complianceBackup}</h2>
            <p className="oc-note">{d.complianceUnavailable}</p>
          </div>
          <dl>
            {[
              { Icon: ShieldCheck, label: d.compliance },
              { Icon: DatabaseBackup, label: d.lastBackup },
              { Icon: Clock3, label: d.restoreTest },
            ].map(({ Icon, label }) => (
              <div key={label}><Icon size={17} aria-hidden /><dt>{label}</dt><dd><Tag state="unknown" f={f} /></dd></div>
            ))}
          </dl>
        </section>

        {security && (
          <OwnerDetails label={s.title}>
            <OwnerSecurityPanel state={security.state} security={data && present ? { ...data, admins: [] } : data} hideAdminList={present} />
          </OwnerDetails>
        )}
        <OwnerTools section={ownerSection("settings")} c={c} nav={t.nav} />
      </div>
    </OwnerPage>
  );
}
