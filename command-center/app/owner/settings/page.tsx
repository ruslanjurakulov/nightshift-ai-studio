import { ScrollText, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { OwnerPage } from "@/components/owner-console/OwnerPage";
import { OwnerSecurityPanel } from "@/components/security/OwnerSecurityPanel";
import { getDictionary } from "@/lib/i18n/server";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { readOwnerSecurity, readOwnerSecurityEvents } from "@/lib/server/owner-reads";
import { ownerRpcOn } from "@/lib/server/owner-rpc";
import { createClient } from "@/lib/supabase/server";
import "../../(app)/app-pages-g5.css";

export const dynamic = "force-dynamic";

export default async function OwnerConsoleSettings() {
  await requireOwnerConsole();
  const { t } = await getDictionary();
  const c = t.ownerConsole;
  const supabase = ownerRpcOn() ? await createClient() : null;
  const [security, events] = supabase
    ? await Promise.all([readOwnerSecurity(supabase), readOwnerSecurityEvents(supabase, 30)])
    : [null, null];

  return (
    <OwnerPage {...c.sections.settings}>
      <div className="oc-stack">
        <div className="oc-dashboard-grid">
          <Link className="oc-card oc-surface-link" href="/security">
            <span className="oc-kpi-ic"><ShieldCheck size={20} aria-hidden /></span>
            <strong>{c.tools.security}</strong>
            <span aria-hidden>↗</span>
          </Link>
          <Link className="oc-card oc-surface-link" href="/audit">
            <span className="oc-kpi-ic"><ScrollText size={20} aria-hidden /></span>
            <strong>{c.tools.audit}</strong>
            <span aria-hidden>↗</span>
          </Link>
        </div>
        {security && events && (
          <OwnerSecurityPanel
            state={security.state}
            security={security.state === "ok" ? security.value : null}
            events={events.state === "ok" ? events.value : null}
            eventsState={events.state}
          />
        )}
      </div>
    </OwnerPage>
  );
}
