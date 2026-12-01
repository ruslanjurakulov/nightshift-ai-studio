import { ArrowUpRight, KeyRound, ScrollText, ShieldAlert, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { ErrorState } from "@/components/ReadError";
import { PresentToggle } from "@/components/owner-analytics/Controls";
import { Count, Kpi, Kpis, Tag, when } from "@/components/owner-console/OwnerFacts";
import { OwnerPage } from "@/components/owner-console/OwnerPage";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { OwnerSecurityEvents } from "@/components/owner-console/OwnerSecurityEvents";
import { OwnerSecurityPanel } from "@/components/security/OwnerSecurityPanel";
import { fill, int } from "@/lib/owner-analytics/format";
import { getDictionary } from "@/lib/i18n/server";
import { ownerSecurityTrail, SECURITY_EVENT_LIMIT, SECURITY_SEVERITIES } from "@/lib/owner-console/security";
import { presentMode } from "@/lib/server/owner-analytics";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { readOwnerSecurity, readOwnerSecurityEvents } from "@/lib/server/owner-reads";
import { ownerRpcOn } from "@/lib/server/owner-rpc";
import { createClient } from "@/lib/supabase/server";
import "@/app/(app)/[channel]/owner-analytics/owner-analytics.css";
import "../../(app)/app-pages-g5.css";

export const dynamic = "force-dynamic";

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
  const admins = data?.admins.length ?? 0;
  const covered = data?.factorsReadable && admins > 0 && data.admins.every((row) => row.verifiedFactors !== null)
    ? data.admins.filter((row) => (row.verifiedFactors ?? 0) > 0).length
    : null;
  const count = (n: number) => int(n, locale);
  const session = data?.caller.aal === "aal2" ? d.aal2 : data?.caller.aal === "aal1" ? d.aal1 : null;
  const tones = { critical: "fail", warning: "warn", notice: undefined, info: undefined } as const;
  const auditLink = <Link className="oc-tool" href="/audit" prefetch={false}>{c.tools.audit}<ArrowUpRight size={14} aria-hidden /></Link>;
  const securityLink = <Link className="oc-tool" href="/security" prefetch={false}>{c.tools.security}<ArrowUpRight size={14} aria-hidden /></Link>;

  return (
    <OwnerPage {...c.sections.settings} actions={supabase && <div className="oc-audit-present"><PresentToggle on={present} /></div>}>
      <div className="oc-stack">
        {supabase && (
          <Kpis>
            <Kpi label={d.gate} icon={<ShieldCheck size={16} />}>
              {data ? (data.gateOn ? s.gateOn : s.gateOff) : <Tag state="unknown" f={f} />}
            </Kpi>
            <Kpi label={d.verified} icon={<KeyRound size={16} />} hint={d.adminScope}>
              {covered === null ? <Tag state="unknown" f={f} /> : fill(d.of, { n: count(covered), total: count(admins) })}
            </Kpi>
            <Kpi label={d.events} icon={<ScrollText size={16} />}><Count n={trail?.rows.length ?? null} f={f} format={count} /></Kpi>
            <Kpi label={d.critical} icon={<ShieldAlert size={16} />}><Count n={trail?.counts.critical ?? null} f={f} format={count} /></Kpi>
          </Kpis>
        )}
        <div className="oc-dashboard-grid oc-health-grid">
          <section className="oc-card oc-audit-card">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><ScrollText size={17} aria-hidden />{s.eventsTitle}</h2>
              {auditLink}
            </div>
            {trail ? (
              <>
                <p className="oc-note">{fill(d.sample, { limit: count(SECURITY_EVENT_LIMIT) })}</p>
                {present && <p className="oc-note">{d.presentNote}</p>}
                <OwnerSecurityEvents key={String(present)} rows={trail.rows} present={present} />
              </>
            ) : !enabled || events?.state === "unsupported" ? (
              <p className="oc-note" role="status">{enabled ? s.unsupported : d.off}</p>
            ) : (
              <ErrorState compact message={s.eventsFailed} />
            )}
          </section>
          <div className="oc-stack">
            <section className="oc-card oc-audit-card">
              <div className="oc-chart-head">
                <h2 className="oc-h2"><ShieldCheck size={17} aria-hidden />{d.session}</h2>
                {securityLink}
              </div>
              {supabase && (
                <>
                  <dl className="oc-health-alerts">
                    <div><dt>{d.sessionCheck}</dt><dd>{session ?? <Tag state="unknown" f={f} />}</dd></div>
                    <div>
                      <dt>{d.hasFactor}</dt>
                      <dd>{typeof data?.caller.hasVerifiedFactor === "boolean"
                        ? data.caller.hasVerifiedFactor ? d.factorReady : d.factorMissing
                        : <Tag state="unknown" f={f} />}</dd>
                    </div>
                  </dl>
                  {trail?.rows.length ? <p className="oc-note">{d.latest} {when(trail.rows[0].at ?? "invalid", f)}</p> : null}
                </>
              )}
            </section>
            {trail && trail.rows.length > 0 && (
              <OwnerReadout layout="ring" title={d.severityMix} f={f} format={count}
                items={SECURITY_SEVERITIES.map((severity) => ({ label: s.severity[severity], count: trail.counts[severity], tone: tones[severity] }))}
              />
            )}
          </div>
        </div>
        {security && (
          <OwnerSecurityPanel state={security.state} security={data && present ? { ...data, admins: [] } : data} hideAdminList={present} />
        )}
      </div>
    </OwnerPage>
  );
}
